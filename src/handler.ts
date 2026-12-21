import type { Context, Env, Hono } from "hono";
import type {
  BlankEnv,
  BlankInput,
  BlankSchema,
  Input,
  MiddlewareHandler,
  RouterRoute,
  Schema,
} from "hono/types";
import { findTargetHandler } from "hono/utils/handler";
import type { OpenAPIV3_1 } from "openapi-types";
import {
  componentRefs,
  decodeName,
  encodeName,
  renameSchemaRefs,
  SCHEMA_REF,
  schemaPolarities,
  schemaRefs,
  withoutAddedClosures,
} from "./references";
import type {
  ContentWithResolver,
  DescribeRouteOptions,
  GenerateSpecOptions,
  HandlerUniqueProperty,
  HeadersWithResolver,
  OpenAPIDocument,
  OpenAPIOperation,
  OpenAPIPathItem,
  OpenAPIPaths,
  OperationWithResolver,
  ResolverReturnType,
  ResponsesWithResolver,
  SchemaDirection,
  SpecContext,
  ValidatorOptions,
  WebhooksWithResolver,
} from "./types";
import {
  ALLOWED_METHODS,
  type AllowedMethods,
  canonical,
  createSpecsContext,
  DEFAULT_RESPONSES,
  documentedComponents,
  expandOptionalParameters,
  overrideParameters,
  registerSchemaPath,
  removeExcludedPaths,
  setSpecComponents,
  uniqueOperationIds,
  uniqueSymbol,
  VALIDATION_ERROR_RESPONSE,
  VALIDATION_MARKER,
  withOmittedParameters,
} from "./utils";
import { resolveOpenAPIVersion } from "./version";

const DEFAULT_OPTIONS: Partial<GenerateSpecOptions> = {
  documentation: {},
  excludeStaticFile: true,
  exclude: [],
  excludeMethods: ["OPTIONS"],
  excludeTags: [],
  defaultValidationErrorResponse: true,
};

/**
 * Default 400 response matching `@hono/standard-validator`'s error output:
 * `{ success: false, error: <issues>, data: <input> }`
 */
const DEFAULT_VALIDATION_ERROR: OpenAPIV3_1.ResponseObject = {
  description: "Validation Error",
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: {
          success: { type: "boolean", enum: [false] },
          error: {
            type: "array",
            items: {},
          },
          data: {},
        },
        required: ["success", "error", "data"],
      },
    },
  },
};

/**
 * Route handler for OpenAPI specs
 * @param hono Instance of Hono
 * @param options Options for generating OpenAPI specs
 * @returns Middleware handler for OpenAPI specs
 */
export function openAPIRouteHandler<
  E extends Env = BlankEnv,
  P extends string = string,
  I extends Input = BlankInput,
  S extends Schema = BlankSchema,
>(
  hono: Hono<E, S, P>,
  options?: Partial<GenerateSpecOptions>,
): MiddlewareHandler<E, P, I> {
  // The promise is kept rather than the document, so requests that arrive
  // while it's generated wait for it instead of generating their own.
  let specs: Promise<OpenAPIDocument> | undefined;

  return async (c) => {
    // A `hide` function decides per request, so its document can't be reused
    // for another one. Routes can be added after this handler is, so they're
    // only looked at once a request comes in.
    if (!specs && hidesPerRequest(hono.routes, options)) {
      return c.json(await generateSpecs(hono, options, c));
    }

    specs ??= generateSpecs(hono, options, c).catch((error) => {
      // A failed generation is tried again by the next request.
      specs = undefined;
      throw error;
    });

    return c.json(await specs);
  };
}

/**
 * Whether a route or `defaultOptions` hides operations with a function, which
 * `generateSpecs` calls with the request's context. With `includeHiddenRoutes`,
 * nothing is hidden, so no such function is called.
 */
const hidesPerRequest = (
  routes: RouterRoute[],
  options?: Partial<GenerateSpecOptions>,
) =>
  !options?.includeHiddenRoutes &&
  [
    ...routes.map((route) => {
      const middlewareHandler = findTargetHandler(route.handler)[
        uniqueSymbol
      ] as HandlerUniqueProperty | undefined;

      return middlewareHandler && "spec" in middlewareHandler
        ? middlewareHandler.spec
        : undefined;
    }),
    ...Object.values(options?.defaultOptions ?? {}),
  ].some((spec) => typeof spec?.hide === "function");

/**
 * Generate OpenAPI specs for the given Hono instance
 * @param hono Instance of Hono
 * @param options Options for generating OpenAPI specs
 * @param config Configuration for OpenAPI route handler
 * @param Context Route context for hiding routes
 * @returns OpenAPI specs
 */
export async function generateSpecs<
  E extends Env = BlankEnv,
  P extends string = string,
  I extends Input = BlankInput,
  S extends Schema = BlankSchema,
>(hono: Hono<E, S, P>, options = DEFAULT_OPTIONS, c?: Context<E, P, I>) {
  const ctx: SpecContext = {
    components: {},
    // @ts-expect-error
    options: {
      ...DEFAULT_OPTIONS,
      ...options,
    },
    validationErrorResponse: DEFAULT_VALIDATION_ERROR,
  };

  const _documentation = ctx.options.documentation ?? {};
  const documentation = {
    ..._documentation,
    components: _documentation.components && { ..._documentation.components },
  };
  const paths = await generatePaths(hono, ctx);

  // Hide routes, unless the document should include them. Either way `hide`
  // only tells this generator what to leave out, so it isn't part of the
  // operation the document describes.
  for (const path in paths) {
    for (const method in paths[path]) {
      const operation = paths[path][method];
      if (!operation) {
        continue;
      }

      const isHidden =
        !ctx.options.includeHiddenRoutes &&
        getHiddenValue({ valueOrFunc: operation.hide, method, path, c });

      if (isHidden) {
        paths[path][method] = undefined;
      } else {
        // Removed in place: later steps keep track of an operation by the
        // object itself, such as the operation IDs generated for it.
        delete operation.hide;
      }
    }
  }

  // Resolve any resolver() objects inside documentation.components.responses.
  const resolvedDocumentation = documentation.components?.responses
    ? await resolveResponseSchemas(
        documentation.components.responses,
        "output",
        true,
      )
    : undefined;
  if (resolvedDocumentation && documentation.components) {
    documentation.components.responses = resolvedDocumentation.responses;
  }

  // Resolve any resolver() objects inside the operations of documentation.webhooks.
  const resolvedWebhooks = documentation.webhooks
    ? await resolveWebhookSchemas(documentation.webhooks)
    : undefined;
  if (resolvedWebhooks) {
    documentation.webhooks = resolvedWebhooks.webhooks;
  }

  const documentedPaths = removeExcludedPaths(paths, ctx);
  uniqueOperationIds({ ...documentedPaths, ...documentation.paths });

  // Components are collected from every route, including the ones hidden or
  // excluded above, so only keep those the rest of the document uses.
  const {
    components,
    paths: outputPaths,
    webhooks,
  } = splitOutputComponents(
    // What `documentation` declares replaces what's generated under the same
    // name, as its paths replace the generated ones.
    mergeComponentsObjects(
      resolvedDocumentation?.components,
      resolvedWebhooks?.components,
      documentedComponents(
        ctx.components,
        documentedPaths,
        withOutputRefs(
          [
            documentation,
            resolvedDocumentation?.components,
            resolvedWebhooks?.components,
          ],
          ctx,
        ),
      ),
      documentation.components as OpenAPIV3_1.ComponentsObject,
    ),
    documentedPaths,
    documentation.webhooks as OpenAPIDocument["webhooks"],
    [
      documentation,
      resolvedDocumentation?.components,
      resolvedWebhooks?.components,
    ],
    Object.keys(
      (documentation.components as OpenAPIV3_1.ComponentsObject | undefined)
        ?.schemas ?? {},
    ),
    ctx.options.ignoreClosedOutputs,
    ctx.options.composeOutputComponents,
  );

  const document = {
    openapi: "3.1.0",
    ...documentation,
    tags: documentation.tags?.filter(
      (tag) => !ctx.options.excludeTags?.includes(tag?.name),
    ),
    info: {
      title: "Hono Documentation",
      description: "Development documentation",
      version: "0.0.0",
      ...documentation.info,
    },
    paths: {
      ...outputPaths,
      ...documentation.paths,
    },
    ...(webhooks && { webhooks }),
    components,
  } satisfies OpenAPIDocument;

  document.openapi = resolveOpenAPIVersion(document, documentation.openapi);
  return document;
}

async function generatePaths<
  E extends Env = BlankEnv,
  P extends string = string,
  S extends Schema = BlankSchema,
>(hono: Hono<E, S, P>, ctx: SpecContext): Promise<OpenAPIPaths> {
  const paths: OpenAPIPaths = {};
  // Conversion awaits vendor adapters, so concurrent generations must not
  // share middleware metadata while traversing their routes.
  const pathContext = createSpecsContext();
  // Each middleware of a route documents the same operation, and a later one's
  // spec is merged over the earlier ones'. The defaults go in once, under the
  // first, so they can't override what an earlier `describeRoute` set.
  const defaulted = new Set<string>();

  for (const route of hono.routes) {
    const middlewareHandler = findTargetHandler(route.handler)[uniqueSymbol] as
      | HandlerUniqueProperty
      | undefined;

    // Finding routes with uniqueSymbol
    if (!middlewareHandler) {
      // Include empty paths, if enabled
      if (ctx.options.includeEmptyPaths) {
        expandOptionalParameters(route).forEach((expanded) =>
          registerSchemaPath(
            {
              route: expanded.route,
              paths,
            },
            pathContext,
          ),
        );
      }

      continue;
    }

    const routeMethod = route.method as AllowedMethods | "ALL";

    // All method acts like a middleware, so we can skip it
    if (routeMethod !== "ALL") {
      // Exclude methods
      if (ctx.options.excludeMethods?.includes(routeMethod)) {
        continue;
      }

      // Include only allowed methods
      if (!ALLOWED_METHODS.includes(routeMethod)) {
        continue;
      }
    }

    const operation = `${routeMethod} ${route.path}`;
    const defaultOptionsForThisMethod = !defaulted.has(operation) &&
      ctx.options.defaultOptions?.[routeMethod] && {
        ...ctx.options.defaultOptions[routeMethod],
      };
    defaulted.add(operation);

    const {
      schema: routeSpecs,
      components = {},
      unreferencedComponents,
    } = await getSpec(middlewareHandler, defaultOptionsForThisMethod, ctx);

    ctx.components = mergeComponentsObjects(
      ctx.components,
      components,
      unreferencedComponents,
    );
    setSpecComponents(routeSpecs, [components]);

    expandOptionalParameters(route).forEach((expanded) =>
      registerSchemaPath(
        {
          route: expanded.route,
          specs: withOmittedParameters(routeSpecs, expanded.omitted),
          paths,
        },
        pathContext,
      ),
    );
  }

  return paths;
}

function getHiddenValue(options: {
  valueOrFunc: DescribeRouteOptions["hide"];
  c?: Context;
  method: string;
  path: string;
}) {
  const { valueOrFunc, c, method, path } = options;

  if (valueOrFunc != null) {
    if (typeof valueOrFunc === "boolean") {
      return valueOrFunc;
    }

    if (typeof valueOrFunc === "function") {
      return valueOrFunc({ c, method, path });
    }
  }

  return false;
}

/**
 * Keywords that can make an object schema reject `{}` in ways the schema's own
 * `required` list doesn't show.
 */
const COMBINING_KEYWORDS = ["allOf", "anyOf", "oneOf", "not", "if"] as const;

/**
 * Whether a body validator needs a request body, read from the schema it
 * documents. Hono's validator validates `{}` when no body is sent, so an object
 * schema without required properties lets a route answer a request without one.
 * The validator itself is never run: the document is generated without calling
 * application code, so anything the schema can't show, such as a combination of
 * schemas, is taken to need a body. A refinement doesn't show in the schema at
 * all, so a route whose refinement rejects `{}` describes its body as `required`
 * with `describeRoute`.
 */
const needsBody = (
  schema: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject,
  components?: OpenAPIV3_1.ComponentsObject,
) => {
  const resolved =
    "$ref" in schema
      ? referencedSchema(schema.$ref, components?.schemas)
      : schema;

  if (!resolved || "$ref" in resolved) {
    return true;
  }

  const types = [resolved.type].flat();
  return (
    !types.includes("object") ||
    COMBINING_KEYWORDS.some((keyword) => keyword in resolved) ||
    (resolved.required?.length ?? 0) > 0 ||
    (resolved.minProperties ?? 0) > 0
  );
};

async function getSpec(
  middlewareHandler: HandlerUniqueProperty,
  defaultOptions: Partial<DescribeRouteOptions> | undefined,
  ctx: SpecContext,
) {
  // If the middleware handler has a spec, that is decribeRoute middleware
  if ("spec" in middlewareHandler) {
    const tmp = {
      ...defaultOptions,
      ...middlewareHandler.spec,
      responses: {
        ...defaultOptions?.responses,
        ...middlewareHandler.spec.responses,
      },
      [DEFAULT_RESPONSES]: Object.keys(defaultOptions?.responses ?? {}).filter(
        (status) =>
          !Object.hasOwn(middlewareHandler.spec.responses ?? {}, status),
      ),
    };

    const shorthands = await documentShorthands({
      options: tmp,
      hasOwnParameters: middlewareHandler.spec.parameters !== undefined,
      ctx,
    });
    const resolved = await resolveSpecSchemas(shorthands.spec);

    return {
      schema: resolved.schema,
      components: mergeComponentsObjects(
        shorthands.components,
        resolved.components,
      ),
      unreferencedComponents: shorthands.unreferencedComponents,
    };
  }

  const result = await middlewareHandler.toOpenAPISchema();
  liftSchemaDefs(result);
  let unreferencedComponents: OpenAPIV3_1.ComponentsObject | undefined;
  const docs: DescribeRouteOptions & Record<string, unknown> = {
    ...defaultOptions,
    [DEFAULT_RESPONSES]: Object.keys(defaultOptions?.responses ?? {}),
    // Mark this operation as validator-derived so a default 400 validation
    // error response can be auto-injected later (see removeExcludedPaths).
    [VALIDATION_MARKER]: true,
  };

  if (
    middlewareHandler.target === "form" ||
    middlewareHandler.target === "json"
  ) {
    // Hono's `form` validator accepts both form encodings.
    const mediaTypes = middlewareHandler.options?.media
      ? [middlewareHandler.options.media]
      : middlewareHandler.target === "json"
        ? ["application/json"]
        : ["application/x-www-form-urlencoded", "multipart/form-data"];
    const content = Object.fromEntries(
      mediaTypes.map((media) => [media, { schema: result.schema }]),
    );
    if (
      !docs.requestBody ||
      !("content" in docs.requestBody) ||
      !docs.requestBody.content
    ) {
      docs.requestBody = {
        ...(needsBody(result.schema, result.components)
          ? { required: true }
          : {}),
        content,
      };
    } else {
      docs.requestBody = {
        ...docs.requestBody,
        content: { ...docs.requestBody.content, ...content },
      };
    }
  } else {
    const converted = toParameters({
      target: middlewareHandler.target,
      result,
      parameterComponents: ctx.components.parameters,
    });
    docs.parameters = converted.parameters;
    unreferencedComponents = converted.unreferencedComponents;
  }

  const resolved = await resolveSpecSchemas(docs);
  const errorResponse = await resolveValidationErrorResponse(
    middlewareHandler.validationErrorResponse,
  );

  return {
    schema: {
      ...resolved.schema,
      ...(errorResponse
        ? { [VALIDATION_ERROR_RESPONSE]: { response: errorResponse.response } }
        : undefined),
    },
    components: mergeComponentsObjects(
      result.components,
      resolved.components,
      errorResponse?.components,
    ),
    unreferencedComponents,
  };
}

/**
 * Turns the `json` and `query` shorthands into the request body and parameters they stand for.
 * They document a route the way `validator()` would, for routes that validate some other way.
 *
 * - They validate nothing, so they add no 400 response.
 * - A parameter the route lists itself wins over a `query` field with the same name.
 *   One from `defaultOptions` doesn't.
 * - `json` replaces the JSON schema of the route's `requestBody` and keeps the rest.
 *   A `requestBody` that is a `$ref` is replaced whole.
 * - A `json` or `query` that isn't a `resolver()` is left as it is.
 */
async function documentShorthands({
  options,
  hasOwnParameters,
  ctx,
}: {
  options: DescribeRouteOptions;
  hasOwnParameters: boolean;
  ctx: SpecContext;
}) {
  const spec = { ...options };
  let components: OpenAPIV3_1.ComponentsObject = {};
  let unreferencedComponents: OpenAPIV3_1.ComponentsObject | undefined;

  if (isResolver(spec.json)) {
    const result = await spec.json.toOpenAPISchema();
    delete spec.json;
    liftSchemaDefs(result);
    const requestBody =
      spec.requestBody && "content" in spec.requestBody
        ? spec.requestBody
        : undefined;

    spec.requestBody = {
      ...(needsBody(result.schema, result.components)
        ? { required: true }
        : {}),
      ...requestBody,
      content: {
        ...requestBody?.content,
        "application/json": {
          ...requestBody?.content["application/json"],
          schema: result.schema,
        },
      },
    };
    components = result.components ?? {};
  }

  if (isResolver(spec.query)) {
    const result = await spec.query.toOpenAPISchema();
    delete spec.query;
    liftSchemaDefs(result);
    const converted = toParameters({
      target: "query",
      result,
      parameterComponents: ctx.components.parameters,
    });

    // Merging makes a copy, so it has to wait until `toParameters` has changed the components.
    const knownComponents = mergeComponentsObjects(
      ctx.components,
      result.components,
    );
    const [base, overrides] = hasOwnParameters
      ? [converted.parameters, spec.parameters]
      : [spec.parameters, converted.parameters];
    spec.parameters = overrideParameters({
      base,
      overrides,
      ctx: { ...ctx, components: knownComponents },
    });

    // The route may have overridden the generated component, and then nothing should publish it.
    // Listed as unreferenced, it's published only if a `$ref` in the document leads to it.
    const { parameters: generatedComponents, ...otherComponents } =
      result.components ?? {};
    components = mergeComponentsObjects(components, otherComponents);
    unreferencedComponents = mergeComponentsObjects(
      converted.unreferencedComponents,
      { parameters: generatedComponents },
    );
  }

  return { spec, components, unreferencedComponents };
}

/**
 * Tells a `resolver()` from anything else.
 * JavaScript callers can pass any value, and one bad value shouldn't fail the whole document.
 */
const isResolver = (value: unknown): value is ResolverReturnType =>
  typeof (value as ResolverReturnType | null | undefined)?.toOpenAPISchema ===
  "function";

/**
 * Turns a schema into parameters, one per field.
 * Shared so `validator()` and the `query` shorthand document the same schema the same way.
 *
 * - A named schema with one field becomes a parameter component, and the route refers to it.
 *   If a different parameter already has that name, the field is listed inline instead.
 * - A named schema with more fields is always listed inline: a reference names only one parameter.
 *
 * This changes `result.components`, so merge them only after calling it.
 */
function toParameters({
  target,
  result,
  parameterComponents,
}: {
  target: string;
  result: {
    schema: SchemaOrReference;
    components?: OpenAPIV3_1.ComponentsObject;
  };
  parameterComponents?: OpenAPIV3_1.ComponentsObject["parameters"];
}) {
  let parameters: (
    | OpenAPIV3_1.ParameterObject
    | OpenAPIV3_1.ReferenceObject
  )[] = [];
  let unreferencedComponents: OpenAPIV3_1.ComponentsObject | undefined;

  if ("$ref" in result.schema) {
    const pos = referencedSchemaName(result.schema.$ref as string);

    if (pos && result.components?.schemas?.[pos]) {
      const schema = result.components.schemas[pos];

      const generatedParameters = generateParameters(
        target,
        schema,
        result.components.schemas,
      );

      const singleParameter =
        generatedParameters.length === 1 ? generatedParameters[0] : undefined;
      const existingParameter = parameterComponents?.[pos];
      if (
        singleParameter &&
        (!existingParameter ||
          ("in" in existingParameter &&
            existingParameter.in === singleParameter.in &&
            existingParameter.name === singleParameter.name))
      ) {
        result.components.parameters ??= {};
        result.components.parameters[pos] = singleParameter;

        // Preserve parameter references for existing single-field schemas.
        parameters.push({
          $ref: `#/components/parameters/${encodeName(pos)}`,
        });
        delete result.components.schemas[pos];
      } else {
        // A reference cannot name multiple parameters or different locations.
        // Inline conflicting parameters without overwriting an earlier ref.
        parameters = generatedParameters;

        // The schema is still published when something else refers to it,
        // but this operation doesn't, so it doesn't count as brought in by it.
        unreferencedComponents = { schemas: { [pos]: schema } };
        delete result.components.schemas[pos];
      }
    }
  } else {
    parameters = generateParameters(
      target,
      result.schema,
      result.components?.schemas,
    );
  }

  return { parameters, unreferencedComponents };
}

/**
 * Resolve the 400 a validator documents for its hook, converting its
 * `resolver()` schemas as a response's. `false` is kept, as the hook sends no
 * 400 at all.
 */
const resolveValidationErrorResponse = async (
  response: ValidatorOptions["validationErrorResponse"],
) => {
  if (response === undefined) {
    return undefined;
  }

  if (response === false) {
    return { response };
  }

  const resolved = await resolveResponseSchemas({ 400: response });

  return { components: resolved.components, response: resolved.responses[400] };
};

/** Resolve described and default schemas regardless of which middleware supplied them. */
async function resolveSpecSchemas(spec: DescribeRouteOptions) {
  const schema = { ...spec };
  let components: OpenAPIV3_1.ComponentsObject = {};
  if (schema.responses) {
    const resolved = await resolveResponseSchemas(schema.responses);
    schema.responses = resolved.responses;
    components = resolved.components;
  }

  if (schema.requestBody && "content" in schema.requestBody) {
    const resolved = await resolveContentSchemas(schema.requestBody.content);
    schema.requestBody = { ...schema.requestBody, content: resolved.content };
    components = mergeComponentsObjects(components, resolved.components);
  }

  return { schema, components };
}

function generateParameters(
  target: string,
  schema: OpenAPIV3_1.SchemaObject,
  schemas?: OpenAPIV3_1.ComponentsObject["schemas"],
) {
  const parameters: OpenAPIV3_1.ParameterObject[] = [];

  for (const [key, property] of collectParameterProperties(schema, schemas)) {
    const def: OpenAPIV3_1.ParameterObject = {
      in: target === "param" ? "path" : target,
      name: key,
      // @ts-expect-error ParameterObject uses the OpenAPI 3.0 schema type.
      schema: property.schema,
    };

    if (property.required) {
      def.required = true;
    }

    if (def.schema && "description" in def.schema && def.schema.description) {
      def.description = def.schema.description;
      def.schema = { ...def.schema, description: undefined };
    }

    if (def.schema && "deprecated" in def.schema && def.schema.deprecated) {
      def.deprecated = true;
      def.schema = { ...def.schema, deprecated: undefined };
    }

    // A field that refers to a named schema carries that schema's annotations
    // only on the component, which other fields and bodies share, so they are
    // read from it without being moved off it.
    const referenced =
      def.schema && "$ref" in def.schema
        ? referencedSchema(def.schema.$ref, schemas)
        : undefined;
    if (referenced?.description && !def.description) {
      def.description = referenced.description;
    }
    if (referenced?.deprecated) {
      def.deprecated = true;
    }

    parameters.push(def);
  }

  return parameters;
}

/** The name of the component a local `#/components/schemas/…` reference points at. */
const referencedSchemaName = ($ref: string) =>
  $ref.startsWith(SCHEMA_REF)
    ? decodeName($ref.slice(SCHEMA_REF.length))
    : undefined;

/** The component a local `#/components/schemas/…` reference points at. */
const referencedSchema = (
  $ref: string,
  schemas?: OpenAPIV3_1.ComponentsObject["schemas"],
) => {
  const name = referencedSchemaName($ref);

  return name === undefined ? undefined : schemas?.[name];
};

type SchemaOrReference = OpenAPIV3_1.ReferenceObject | OpenAPIV3_1.SchemaObject;
type ParameterProperty = { required: boolean; schema: SchemaOrReference };
type ParameterProperties = Map<string, ParameterProperty>;

// An intersection needs every description of a field it combines, so a field
// described more than once gets an `allOf`, required when any part requires it.
const intersect = (
  entries: [string, ParameterProperty][],
): ParameterProperties => {
  const properties: ParameterProperties = new Map();
  for (const [key, property] of entries) {
    const existing = properties.get(key);

    properties.set(
      key,
      existing
        ? {
            required: existing.required || property.required,
            schema: { allOf: [existing.schema, property.schema] },
          }
        : property,
    );
  }
  return properties;
};

// A union accepts the properties of any of its variants, so it documents
// each of them, required only when every variant requires it.
const unite = (variants: ParameterProperties[]): ParameterProperties => {
  const keys = new Set(variants.flatMap((variant) => [...variant.keys()]));

  return new Map(
    [...keys].map((key) => {
      const found = variants.map((variant) => variant.get(key));
      const [first, ...others] = new Map(
        found
          .filter((property) => property !== undefined)
          .map(({ schema }) => [JSON.stringify(schema), schema]),
      ).values();

      return [
        key,
        {
          required: found.every((property) => property?.required),
          schema: others.length ? { anyOf: [first, ...others] } : first,
        },
      ];
    }),
  );
};

const collectParameterProperties = (
  schema: OpenAPIV3_1.SchemaObject,
  schemas?: OpenAPIV3_1.ComponentsObject["schemas"],
): ParameterProperties => {
  // `resolving` holds the components being expanded, so a schema that refers
  // back to itself stops instead of recursing forever.
  const collectMember = (
    member: SchemaOrReference,
    resolving: ReadonlySet<string>,
  ): ParameterProperties => {
    if (!("$ref" in member)) return collect(member, resolving);

    const prefix = "#/components/schemas/";
    if (!member.$ref.startsWith(prefix)) return new Map();

    const name = member.$ref
      .slice(prefix.length)
      .replaceAll("~1", "/")
      .replaceAll("~0", "~");
    const referencedSchema = schemas?.[name];
    if (!referencedSchema || resolving.has(name)) return new Map();

    return collect(referencedSchema, new Set(resolving).add(name));
  };

  const collect = (
    current: OpenAPIV3_1.SchemaObject,
    resolving: ReadonlySet<string>,
  ): ParameterProperties =>
    intersect([
      ...Object.entries(current.properties ?? {}).map(
        ([key, value]): [string, ParameterProperty] => [
          key,
          { required: Boolean(current.required?.includes(key)), schema: value },
        ],
      ),
      ...(current.allOf ?? []).flatMap((member) => [
        ...collectMember(member, resolving),
      ]),
      ...[current.anyOf, current.oneOf]
        .filter((variants) => variants?.length)
        .flatMap((variants = []) => [
          ...unite(
            variants.map((variant) => collectMember(variant, resolving)),
          ),
        ]),
    ]);

  return collect(schema, new Set());
};

/**
 * The headers with their resolver() schemas converted in `direction`, and the
 * components the conversions produced.
 */
const resolveHeaders = async (
  headers: HeadersWithResolver,
  direction?: SchemaDirection,
) => {
  const resolved = await Promise.all(
    Object.entries(headers).map(async ([name, header]) => {
      // A boolean schema (`true`, `false`) is valid JSON Schema and can't hold a
      // resolver, so only an object is looked into.
      if (
        "$ref" in header ||
        typeof header.schema !== "object" ||
        header.schema === null ||
        !("toOpenAPISchema" in header.schema)
      ) {
        return { components: undefined, entry: [name, header] };
      }

      const result = await header.schema.toOpenAPISchema(undefined, direction);
      liftSchemaDefs(result);
      return {
        components: result.components,
        entry: [name, { ...header, schema: result.schema }],
      };
    }),
  );

  return {
    components: mergeComponentsObjects(
      {},
      ...resolved.map(({ components }) => components),
    ),
    headers: Object.fromEntries(resolved.map(({ entry }) => entry)) as Record<
      string,
      OpenAPIV3_1.ReferenceObject | OpenAPIV3_1.HeaderObject
    >,
  };
};

/**
 * A media type's encoding with the resolver() schemas in its headers converted
 * in `direction`, the direction of the body it describes, and the components
 * the conversions produced.
 */
const resolveEncoding = async (
  encoding: NonNullable<ContentWithResolver[string]["encoding"]>,
  direction?: SchemaDirection,
) => {
  const resolved = await Promise.all(
    Object.entries(encoding).map(async ([property, entry]) => {
      if (!entry.headers) {
        return { components: undefined, entry: [property, entry] };
      }

      const { components, headers } = await resolveHeaders(
        entry.headers,
        direction,
      );
      return { components, entry: [property, { ...entry, headers }] };
    }),
  );

  return {
    components: mergeComponentsObjects(
      {},
      ...resolved.map(({ components }) => components),
    ),
    encoding: Object.fromEntries(
      resolved.map(({ entry }) => entry),
    ) as OpenAPIV3_1.MediaTypeObject["encoding"],
  };
};

/**
 * Resolve any resolver() objects in a responses map, returning the
 * cleaned responses and any components produced during resolution.
 */
async function resolveContentSchemas(
  content: ContentWithResolver,
  direction?: SchemaDirection,
) {
  let components: OpenAPIV3_1.ComponentsObject = {};
  const resolvedContent: Record<string, OpenAPIV3_1.MediaTypeObject> = {};

  for (const [contentKey, raw] of Object.entries(content)) {
    if (!raw) continue;

    const encoding = raw.encoding
      ? await resolveEncoding(raw.encoding, direction)
      : undefined;
    const media = encoding ? { ...raw, encoding: encoding.encoding } : raw;
    if (encoding) {
      components = mergeComponentsObjects(components, encoding.components);
    }

    if (
      media.schema != null &&
      typeof media.schema === "object" &&
      "toOpenAPISchema" in media.schema
    ) {
      const result = await media.schema.toOpenAPISchema(undefined, direction);
      liftSchemaDefs(result);
      resolvedContent[contentKey] = {
        ...media,
        schema: result.schema,
      } as OpenAPIV3_1.MediaTypeObject;
      if (result.components) {
        components = mergeComponentsObjects(components, result.components);
      }
    } else {
      resolvedContent[contentKey] = media as OpenAPIV3_1.MediaTypeObject;
    }
  }

  return { content: resolvedContent, components };
}

/**
 * Resolve any resolver() objects in a responses map. A route's responses are
 * what it sends, so they're converted as output and their components marked
 * as such; a webhook's are what the receiver answers with, so they're
 * converted as input.
 */
async function resolveResponseSchemas(
  responses: ResponsesWithResolver,
  direction: SchemaDirection = "output",
  componentNames = false,
) {
  let components: OpenAPIV3_1.ComponentsObject = {};
  const resolvedResponses: OpenAPIV3_1.ResponsesObject = {};

  for (const [key, response] of Object.entries(responses)) {
    if (
      (!componentNames && key.startsWith("x-")) ||
      !response ||
      "$ref" in response ||
      (!response.content && !response.headers)
    ) {
      resolvedResponses[key] = response as
        | OpenAPIV3_1.ReferenceObject
        | OpenAPIV3_1.ResponseObject;
      continue;
    }

    // A response's headers come with the response, so they're converted the
    // same way as its content.
    const content = response.content
      ? await resolveContentSchemas(response.content, direction)
      : undefined;
    const headers = response.headers
      ? await resolveHeaders(response.headers, direction)
      : undefined;
    resolvedResponses[key] = {
      ...response,
      ...(content && { content: content.content }),
      ...(headers && { headers: headers.headers }),
    } as OpenAPIV3_1.ResponseObject;
    components = mergeComponentsObjects(
      components,
      content?.components,
      headers?.components,
    );
  }

  if (direction === "input") {
    return { responses: resolvedResponses, components };
  }
  const marked = markAsOutput(
    resolvedResponses,
    components,
    componentNames ? true : "responses",
  );
  return { responses: marked.value, components: marked.components };
}

/**
 * Resolve any resolver() objects in the operations of webhooks. A webhook's
 * request body is what the API sends, so it's converted as output and its
 * components are marked as a response's are; its responses are what the
 * receiver answers with, so they're converted as input, as a request body is.
 */
async function resolveWebhookSchemas(webhooks: WebhooksWithResolver) {
  let components: OpenAPIV3_1.ComponentsObject = {};
  const resolvedWebhooks: NonNullable<OpenAPIDocument["webhooks"]> = {};

  for (const [name, pathItem] of Object.entries(webhooks)) {
    if ("$ref" in pathItem) {
      resolvedWebhooks[name] = pathItem as OpenAPIV3_1.ReferenceObject;
      continue;
    }

    const operations: [string, OpenAPIOperation][] = [];
    for (const method of ALLOWED_METHODS) {
      const key = method.toLowerCase() as Lowercase<AllowedMethods>;
      const operation = pathItem[key];
      if (operation) {
        const resolved = await resolveWebhookOperation(operation);
        operations.push([key, resolved.operation]);
        components = mergeComponentsObjects(components, resolved.components);
      }
    }
    resolvedWebhooks[name] = {
      ...pathItem,
      ...Object.fromEntries(operations),
    } as OpenAPIPathItem;
  }

  return { webhooks: resolvedWebhooks, components };
}

async function resolveWebhookOperation({
  requestBody,
  responses,
  ...operation
}: OperationWithResolver) {
  const body =
    requestBody && "content" in requestBody
      ? await resolveContentSchemas(requestBody.content, "output")
      : undefined;
  const markedBody =
    body &&
    markAsOutput({ ...requestBody, content: body.content }, body.components);
  const resolvedResponses = responses
    ? await resolveResponseSchemas(responses, "input")
    : undefined;

  return {
    operation: {
      ...operation,
      ...(requestBody && { requestBody: markedBody?.value ?? requestBody }),
      ...(resolvedResponses && { responses: resolvedResponses.responses }),
    } as OpenAPIOperation,
    components: mergeComponentsObjects(
      markedBody?.components ?? {},
      resolvedResponses?.components,
    ),
  };
}

/**
 * Some vendors (e.g. Effect Schema) emit a top-level `$defs` map on the
 * generated schema even after their inner `$ref`s have been rewritten to
 * `#/components/schemas/*`. Left as-is, the definitions end up duplicated
 * inline under the response/request schema while `components.schemas` stays
 * empty (see #227). This lifts any leftover `$defs` into `components.schemas`
 * and strips them from the schema, mutating the result in place.
 *
 * Existing `components.schemas` take precedence over the lifted `$defs`: when
 * schemas are `ref`/`$id`-annotated, the vendor already registers the real
 * definition under `components.schemas` and leaves only a self-referential
 * `{ $ref }` stub inside `$defs`, so the real definition must win.
 */
function liftSchemaDefs(result: {
  schema: OpenAPIV3_1.SchemaObject;
  components?: OpenAPIV3_1.ComponentsObject;
}) {
  const defs = (result.schema as { $defs?: Record<string, unknown> }).$defs;

  if (!defs || typeof defs !== "object") return;

  result.components ??= {};
  result.components.schemas = {
    ...defs,
    ...result.components.schemas,
  } as OpenAPIV3_1.ComponentsObject["schemas"];

  delete (result.schema as { $defs?: unknown }).$defs;
}

/**
 * `components` merged into one components object, a later one's entries
 * replacing an earlier one's of the same type and name. Types without entries
 * are left out, so the document gets no empty maps. A specification extension
 * (`x-*`) holds a value of its own rather than named components, so it's kept
 * as it is, a later one replacing an earlier one.
 */
const mergeComponentsObjects = (
  ...components: (OpenAPIV3_1.ComponentsObject | undefined)[]
): OpenAPIV3_1.ComponentsObject => {
  const merged = new Map<string, unknown>();
  for (const [key, value] of components.flatMap((component) =>
    Object.entries(component ?? {}),
  )) {
    if (key.startsWith("x-")) {
      merged.set(key, value);
    } else if (value && Object.keys(value).length > 0) {
      merged.set(key, {
        ...(merged.get(key) as Record<string, unknown> | undefined),
        ...value,
      });
    }
  }

  return Object.fromEntries(merged);
};

/**
 * Responses describe what a route sends, which can differ from what the same
 * named schema accepts in a request body: a `.default()` makes a field
 * optional in one and always present in the other. Components produced for a
 * response are kept apart under this marked name until
 * `splitOutputComponents` knows whether a request uses the same name with
 * another shape, so neither replaces the other while routes are collected.
 */
const OUTPUT_MARK = "\u0000output";

const isOutput = (name: string) => name.endsWith(OUTPUT_MARK);

const inputName = (output: string) => output.slice(0, -OUTPUT_MARK.length);

const markAsOutput = <T>(
  value: T,
  components: OpenAPIV3_1.ComponentsObject,
  isMap: boolean | "responses" = false,
) => {
  const schemas = components.schemas ?? {};
  const mark = (name: string) =>
    Object.hasOwn(schemas, name) ? `${name}${OUTPUT_MARK}` : undefined;

  return {
    value: renameSchemaRefs(value, mark, isMap),
    components: {
      ...components,
      ...(components.schemas && {
        schemas: Object.fromEntries(
          Object.entries(schemas).map(([name, schema]) => [
            `${name}${OUTPUT_MARK}`,
            renameSchemaRefs(schema, mark),
          ]),
        ),
      }),
    },
  };
};

/**
 * `documentation` plus a reference to the marked name of every schema it
 * refers to that only a response produced. Documentation names components by
 * their own name, which they only get back in `splitOutputComponents`, so
 * without this they'd be dropped as unused before then.
 */
const withOutputRefs = (documentation: unknown, ctx: SpecContext) => [
  documentation,
  componentRefs(documentation)
    .filter((ref) => ref.startsWith("schemas/"))
    .map((ref) => decodeName(ref.slice("schemas/".length)))
    .filter(
      (name) =>
        !Object.hasOwn(ctx.components.schemas ?? {}, name) &&
        Object.hasOwn(ctx.components.schemas ?? {}, `${name}${OUTPUT_MARK}`),
    )
    .map((name) => ({
      $ref: `${SCHEMA_REF}${encodeName(`${name}${OUTPUT_MARK}`)}`,
    })),
];

/**
 * The first of `name`, `name2`, `name3` and so on that isn't in `used`.
 */
const freeName = (name: string, used: ReadonlySet<string>): string => {
  let candidate = name;
  for (let suffix = 2; used.has(candidate); suffix++) {
    candidate = `${name}${suffix}`;
  }
  return candidate;
};

/**
 * `<name>Output` for each split response component, in order, each one free
 * of the names taken so far.
 */
const assignOutputNames = (
  outputs: string[],
  taken: Iterable<string>,
): Map<string, string> => {
  const used = new Set(taken);
  const names = new Map<string, string>();
  for (const output of outputs) {
    const name = freeName(`${inputName(output)}Output`, used);
    used.add(name);
    names.set(output, name);
  }
  return names;
};

const isSchemaObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether two schemas say the same, whatever the order of their keys. */
const sameSchema = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/**
 * What a response's output form adds to the input form it was split from,
 * when it can be laid over that input form in an `allOf`: fields that are
 * always present, properties that only point at other output forms, and
 * `additionalProperties: false`. `output` refers to the other components by
 * their final names, and `inputForm` is the output form with its references
 * pointed back at the input forms.
 *
 * Anything else has no patch, and the output form stays whole:
 *
 * - A union differs in its variants, and an `allOf` keeps the input form's
 *   variants and discriminator next to any it adds.
 * - A property whose schema differs in another way, such as through a
 *   transform, may not hold a value the input form's property accepts, and
 *   then the `allOf` holds none.
 * - A reference to an output form outside `properties` would be lost, as the
 *   patch only lays properties over the input form.
 *
 * The output forms a patch points at must hold only values their input forms
 * accept too, which `splitOutputComponents` checks.
 *
 * `additionalProperties: false` only sees the properties and patterns of its
 * own subschema, so a patch that sets it lists them all, every pattern and
 * unchanged property as `{}`.
 */
const outputPatch = (
  input: unknown,
  output: unknown,
  inputForm: unknown,
): Record<string, unknown> | undefined => {
  if (
    !isSchemaObject(input) ||
    !isSchemaObject(output) ||
    !isSchemaObject(inputForm)
  ) {
    return undefined;
  }

  const changed = [
    ...new Set([...Object.keys(input), ...Object.keys(output)]),
  ].filter((key) => !sameSchema(input[key], output[key]));
  const closes =
    output.additionalProperties === false &&
    input.additionalProperties === undefined;
  if (
    changed.some(
      (key) =>
        key !== "required" &&
        !(key === "additionalProperties" && closes) &&
        !(
          key === "properties" &&
          sameSchema(input.properties, inputForm.properties)
        ),
    )
  ) {
    return undefined;
  }

  const before = Array.isArray(input.required) ? input.required : [];
  const after = Array.isArray(output.required) ? output.required : [];
  if (before.some((field) => !after.includes(field))) {
    return undefined;
  }

  const properties = isSchemaObject(output.properties) ? output.properties : {};
  const inputProperties = isSchemaObject(input.properties)
    ? input.properties
    : {};
  const pointing = Object.entries(properties).filter(
    ([property, schema]) => !sameSchema(schema, inputProperties[property]),
  );
  const required = after.filter((field) => !before.includes(field));
  const patch = {
    ...(closes
      ? {
          additionalProperties: false,
          ...(isSchemaObject(output.patternProperties) && {
            patternProperties: Object.fromEntries(
              Object.keys(output.patternProperties).map((pattern) => [
                pattern,
                {},
              ]),
            ),
          }),
          properties: Object.fromEntries(
            Object.entries(properties).map(([property, schema]) => [
              property,
              pointing.some(([name]) => name === property) ? schema : {},
            ]),
          ),
        }
      : pointing.length > 0 && { properties: Object.fromEntries(pointing) }),
    ...(required.length > 0 && { required }),
  };

  return Object.keys(patch).length > 0 ? patch : undefined;
};

/**
 * The input schemas a request uses: the ones `values` refer to, directly or
 * through other input schemas, plus the `declared` ones. Response components
 * are only reached through their marked names, so they never count.
 */
const usedInputs = (
  schemas: Record<string, unknown>,
  values: unknown[],
  declared: Iterable<string>,
) => {
  const schemaNames = (value: unknown) =>
    componentRefs(value)
      .filter((ref) => ref.startsWith("schemas/"))
      .map((ref) => decodeName(ref.slice("schemas/".length)))
      .filter((name) => !isOutput(name) && Object.hasOwn(schemas, name));

  const used = new Set(declared);
  const pending = values.flatMap(schemaNames);
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (!used.has(name)) {
      used.add(name);
      pending.push(...schemaNames(schemas[name]));
    }
  }
  return used;
};

/**
 * Gives every response component its final name, once the documented routes
 * are known:
 *
 * - When no request body uses its name, it takes the name as is. A request
 *   only uses a component it refers to: converting one can also bring in a
 *   component nothing refers to, such as the schema `.strict()` was called on,
 *   and that one gives way to the response's instead.
 * - When one does with the same shape, both share one component.
 * - When the shapes differ, the response gets its own `<name>Output`, the
 *   suffix `zod-openapi` uses for the same case, so the request body and the
 *   response each describe what they accept and send. A response component
 *   that refers to a split one is split too, since the request's copy refers
 *   to the request's shape. With `compose`, and where `outputPatch` allows,
 *   it's written as `allOf: [input form, patch]`, so the two don't repeat
 *   what they share, such as an enum.
 *
 * Deciding this after hidden and excluded routes are removed keeps a hidden
 * route from splitting a component for the routes that remain, and deciding it
 * once for all routes keeps the result independent of their order.
 */
const splitOutputComponents = (
  components: OpenAPIV3_1.ComponentsObject,
  paths: OpenAPIPaths,
  webhooks: OpenAPIDocument["webhooks"],
  documentation: unknown,
  declared: Iterable<string>,
  ignoreClosedOutputs = false,
  compose = false,
): {
  components: NonNullable<OpenAPIDocument["components"]>;
  paths: OpenAPIPaths;
  webhooks: OpenAPIDocument["webhooks"];
} => {
  const { schemas = {}, ...otherComponents } = components;
  const outputs = Object.keys(schemas).filter(isOutput);

  if (outputs.length === 0) {
    return { components, paths, webhooks };
  }

  const asInput = (name: string) =>
    isOutput(name) ? inputName(name) : undefined;
  const used = usedInputs(
    schemas,
    [paths, otherComponents, documentation],
    declared,
  );
  const shared = new Set(
    outputs.filter((output) => used.has(inputName(output))),
  );
  const outputRefs = new Map(
    [...shared].map(
      (output) =>
        [
          output,
          componentRefs(schemas[output])
            .filter((ref) => ref.startsWith("schemas/"))
            .map((ref) => decodeName(ref.slice("schemas/".length))),
        ] as const,
    ),
  );
  const refersTo = (output: string, split: ReadonlySet<string>) =>
    outputRefs.get(output)?.some((name) => split.has(name));
  // Leaving out an `additionalProperties: false` a response adds only widens
  // what it's documented to accept where widening that schema widens the
  // response, so only there can the response share the request's component.
  // A webhook's request body is sent as a response is, so where it refers to
  // a component counts as well.
  const polarities =
    ignoreClosedOutputs &&
    schemaPolarities(schemas, [{ paths, webhooks }, otherComponents]);
  const comparable = (output: string) => {
    const schema = renameSchemaRefs(schemas[output], asInput);
    if (!polarities) {
      return canonical(schema);
    }

    const used = [...(polarities.get(output) ?? [1])];
    return canonical(
      withoutAddedClosures(
        schema,
        schemas[inputName(output)],
        used.length === 1 ? used[0] : 0,
      ),
    );
  };
  const changed = new Set(
    [...shared].filter(
      (output) => comparable(output) !== canonical(schemas[inputName(output)]),
    ),
  );
  const split = new Set(changed);
  let previousSize: number;
  do {
    previousSize = split.size;
    for (const output of shared) {
      if (!split.has(output) && refersTo(output, split)) {
        split.add(output);
      }
    }
  } while (split.size !== previousSize);

  // Names already taken: request components, and response components no
  // request shares, which keep their own name.
  const taken = [
    ...Object.keys(schemas).filter((name) => !isOutput(name)),
    ...outputs.filter((output) => !shared.has(output)).map(inputName),
  ];
  const outputNames = assignOutputNames([...split].toSorted(), taken);

  const rename = (name: string) =>
    isOutput(name) ? (outputNames.get(name) ?? inputName(name)) : undefined;

  const patches = new Map(
    compose
      ? [...split].flatMap((output) => {
          const patch = outputPatch(
            schemas[inputName(output)],
            renameSchemaRefs(schemas[output], rename),
            renameSchemaRefs(schemas[output], asInput),
          );
          return patch ? [[output, patch] as const] : [];
        })
      : [],
  );
  // An `allOf` over the input form only holds what an output form sends when
  // no output form it refers to sends what its own input form rejects, such
  // as the number a transform further down makes of a string. One with a
  // patch or one split only for referring to others qualifies, as long as
  // every output form it refers to does too. Dropping the others until none
  // is left, rather than adding, keeps one that refers to itself.
  //
  // A narrower output form only narrows the schema referring to it where
  // narrowing a subschema can't widen the schema around it. Under `not`,
  // `oneOf`, an `if` or a capped `contains`, it can, so an output form with
  // such a reference to another one stays whole.
  const subsets = new Set(
    [...split].filter(
      (output) =>
        (patches.has(output) || !changed.has(output)) &&
        schemaRefs(schemas[output], 1).every(
          ([name, polarity]) => polarity === 1 || !split.has(name),
        ),
    ),
  );
  do {
    previousSize = subsets.size;
    for (const output of subsets) {
      if (
        outputRefs
          .get(output)
          ?.some((name) => split.has(name) && !subsets.has(name))
      ) {
        subsets.delete(output);
      }
    }
  } while (subsets.size !== previousSize);

  return {
    components: {
      ...renameSchemaRefs(otherComponents, rename),
      schemas: Object.fromEntries(
        Object.entries(schemas).flatMap(([name, schema]) => {
          const renamed = renameSchemaRefs(schema, rename);
          if (!isOutput(name)) {
            // An input form no request uses gives way to the response's.
            return Object.hasOwn(schemas, `${name}${OUTPUT_MARK}`) &&
              !used.has(name)
              ? []
              : [[name, renamed]];
          }

          const output = outputNames.get(name);
          if (output) {
            const patch = subsets.has(name) && patches.get(name);
            return [
              [
                output,
                patch
                  ? {
                      allOf: [
                        { $ref: `${SCHEMA_REF}${encodeName(inputName(name))}` },
                        patch,
                      ],
                    }
                  : renamed,
              ],
            ];
          }

          // The same shape as the request's, or no request uses the name.
          return shared.has(name) ? [] : [[inputName(name), renamed]];
        }),
      ),
    } as OpenAPIV3_1.ComponentsObject,
    paths: renameSchemaRefs(paths, rename, true),
    webhooks: renameSchemaRefs(webhooks, rename, true),
  };
};

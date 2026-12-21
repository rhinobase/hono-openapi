import { type Hook, sValidator } from "@hono/standard-validator";
import {
  loadVendor as loadVendorJson,
  toJsonSchema,
} from "@standard-community/standard-json";
import {
  loadVendor as loadVendorOpenAPI,
  toOpenAPISchema,
} from "@standard-community/standard-openapi";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type {
  Context,
  Env,
  Input,
  MiddlewareHandler,
  Next,
  ValidationTargets,
} from "hono";
import type { TypedResponse } from "hono/types";
import type { StatusCode } from "hono/utils/http-status";
import type { JSONParsed } from "hono/utils/types";
import type { InferInput } from "hono/validator";
import type { JSONSchema7 } from "json-schema";
import type { OpenAPIV3_1 } from "openapi-types";
import type {
  DescribeRouteOptions,
  PromiseOr,
  SchemaDirection,
  ValidatorOptions,
} from "./types";
import { uniqueSymbol } from "./utils";

export function loadVendor(
  vendor: string,
  fn: {
    toJSONSchema?: Parameters<typeof loadVendorJson>[1];
    toOpenAPISchema?: Parameters<typeof loadVendorOpenAPI>[1];
  },
) {
  if (fn.toJSONSchema) {
    loadVendorJson(vendor, fn.toJSONSchema);
  }

  if (fn.toOpenAPISchema) {
    loadVendorOpenAPI(vendor, fn.toOpenAPISchema);
  }
}

/**
 * Default fallback for ArkType morph schemas — returns the input ("base")
 * schema so that morphs like `string.numeric.parse` produce valid JSON Schema
 * instead of throwing a `ToJsonSchemaError`.
 */
const arktypeMorphFallback = (ctx: { base: unknown }) => ctx.base;

/**
 * Default override for Zod v4 schemas — converts `z.date()` to
 * `{ type: "string", format: "date-time" }` since Date cannot be
 * represented in JSON Schema and Zod v4's `toJSONSchema` throws by default.
 *
 * Must be used together with `unrepresentable: "any"` so that `z.date()`
 * doesn't throw during processing (it produces `{}` instead), then this
 * override fills in the correct type and format during the emit phase.
 */
const zodV4DateOverride = (ctx: {
  zodSchema: { _zod: { def: { type: string } } };
  jsonSchema: Record<string, unknown>;
}) => {
  if (ctx.zodSchema._zod.def.type === "date") {
    ctx.jsonSchema.type = "string";
    ctx.jsonSchema.format = "date-time";
  }
};

/**
 * Generate a resolver for a validation schema
 * @param schema Validation schema
 * @returns Resolver result
 */
export function resolver<Schema extends StandardSchemaV1>(
  schema: Schema,
  userDefinedOptions?: Record<string, unknown>,
) {
  const vendor = schema["~standard"].vendor;

  return {
    vendor,
    validate: schema["~standard"].validate,
    toJSONSchema: (customOptions?: Record<string, unknown>) => {
      const options = { ...userDefinedOptions, ...customOptions };
      // Keep this helper's legacy Zod defaults while honoring caller options.
      if (vendor === "zod") {
        if ("_zod" in schema) options.io ??= "output";
        else if (options.io !== "input" && options.io !== "output") {
          options.pipeStrategy ??= "all";
        }
      }
      return toJsonSchema(schema, options) as
        | JSONSchema7
        | Promise<JSONSchema7>;
    },
    toOpenAPISchema: (
      customOptions?: Record<string, unknown>,
      direction?: SchemaDirection,
    ) => {
      const context: Record<string, unknown> = {
        ...userDefinedOptions,
        ...customOptions,
        ...(vendor === "arktype"
          ? injectArktypeFallback(userDefinedOptions, customOptions)
          : undefined),
        ...(vendor === "zod"
          ? injectZodV4DateOverride(schema, userDefinedOptions, customOptions)
          : undefined),
      };

      // A top-level `io` from the caller wins over this default
      const directionOptions =
        direction === "output" && context.io === undefined
          ? outputOptions(schema)
          : undefined;

      if (!directionOptions) {
        return toOpenAPISchema(schema, context);
      }

      const callerOptions = context.options as
        | Record<string, unknown>
        | undefined;
      // Options the caller passed win over this default
      const options = { ...directionOptions, ...callerOptions };
      const callerChoseForm = Object.keys(directionOptions).some((key) =>
        Object.hasOwn(callerOptions ?? {}, key),
      );

      // `zod-openapi` can't tell what a Zod v3 `.transform()` without a type
      // produces, so it can't convert the output form of a schema that holds
      // one. Unless the caller chose the form, such a transformation is
      // documented as its input, and the rest of the schema as its output.
      if (callerChoseForm || "_zod" in schema || vendor !== "zod") {
        return toOpenAPISchema(schema, { ...context, options });
      }

      const components = callerOptions?.components as
        | Record<string, unknown>
        | undefined;
      const asInput = untypedZod3TransformsAsInput([
        schema,
        ...Object.values(components ?? {}),
      ]);

      return toOpenAPISchema(asInput(schema) as Schema, {
        ...context,
        options: {
          ...options,
          // `zod-openapi` finds a component by its schema, so it gets the
          // copy the converted schema holds
          ...(components && {
            components: Object.fromEntries(
              Object.entries(components).map(([name, component]) => [
                name,
                asInput(component),
              ]),
            ),
          }),
        },
      });
    },
  };
}

/** The parts of a Zod v3 schema that `zod-openapi` reads. */
type Zod3Schema = {
  _def: Record<string, unknown> & {
    effect?: { type: string };
    typeName: string;
    zodOpenApi?: Record<PropertyKey, unknown> & {
      openapi?: Record<string, unknown>;
    };
  };
  constructor: new (def: Record<string, unknown>) => Zod3Schema;
};

const isZod3Schema = (value: unknown): value is Zod3Schema =>
  typeof value === "object" &&
  value !== null &&
  "_def" in value &&
  typeof (value._def as { typeName?: unknown } | undefined)?.typeName ===
    "string";

/**
 * A `.transform()` that `zod-openapi` can't convert as output, as nothing
 * says what it produces: it has neither a `type` nor an `effectType`.
 */
const isUntypedZod3Transform = (schema: Zod3Schema) =>
  schema._def.typeName === "ZodEffects" &&
  schema._def.effect?.type === "transform" &&
  schema._def.zodOpenApi?.openapi?.type === undefined &&
  schema._def.zodOpenApi?.openapi?.effectType === undefined;

/**
 * The schemas a Zod v3 schema holds: the ones in its definition, the shape of
 * an object, what a `z.lazy()` returns, and the schemas `zod-openapi`'s
 * `.openapi()` and `.extend()` link it to. An object's shape and a `z.lazy()`
 * are functions, which `read` calls.
 */
const zod3SchemasIn = (
  schema: Zod3Schema,
  read: (getter: () => unknown) => unknown,
) => {
  const { zodOpenApi, ...def } = schema._def;

  return [
    ...Object.entries(def).flatMap(([key, value]) => {
      if (key === "shape" && typeof value === "function") {
        return Object.values(
          read(value as () => unknown) as Record<string, unknown>,
        );
      }

      if (key === "getter" && typeof value === "function") {
        return [read(value as () => unknown)];
      }

      if (Array.isArray(value)) {
        return value;
      }

      if (value instanceof Map) {
        return [...value.values()];
      }

      return [value];
    }),
    ...Object.getOwnPropertySymbols(zodOpenApi ?? {}).map(
      (key) => zodOpenApi?.[key],
    ),
  ].filter(isZod3Schema);
};

/**
 * Copies Zod v3 schemas so that each `.transform()` without a type is
 * documented as its input, with `effectType: "input"`, and everything else
 * keeps the form `zod-openapi` gives it.
 *
 * Only those transformations and the schemas that lead to them are copied,
 * so the caller's schemas are left as they are. A schema is copied once,
 * however often it appears, so a named or recursive schema stays one schema.
 */
const untypedZod3TransformsAsInput = (roots: unknown[]) => {
  const parents = new Map<Zod3Schema, Zod3Schema[]>();
  // An object's shape, as with `z.late.object()`, and a `z.lazy()` can build
  // new schemas each time they're read, so each is read once, and its copy
  // returns the copies of the schemas checked here
  const results = new Map<Zod3Schema, unknown>();
  const seen = new Set(roots.filter(isZod3Schema));
  const queue = [...seen];

  for (const schema of queue) {
    const read = (getter: () => unknown) => {
      const result = getter();
      results.set(schema, result);
      return result;
    };

    for (const child of zod3SchemasIn(schema, read)) {
      const childParents = parents.get(child) ?? [];
      childParents.push(schema);
      parents.set(child, childParents);

      if (!seen.has(child)) {
        seen.add(child);
        queue.push(child);
      }
    }
  }

  const affected = new Set(queue.filter(isUntypedZod3Transform));
  const pending = [...affected];

  for (const schema of pending) {
    for (const parent of parents.get(schema) ?? []) {
      if (!affected.has(parent)) {
        affected.add(parent);
        pending.push(parent);
      }
    }
  }

  const copies = new Map<Zod3Schema, Zod3Schema>();

  const copyOf = (value: unknown): unknown => {
    if (!isZod3Schema(value) || !affected.has(value)) {
      return value;
    }

    const existing = copies.get(value);
    if (existing) {
      return existing;
    }

    const { zodOpenApi, ...def } = value._def;
    const copy = new value.constructor(
      Object.fromEntries(
        Object.entries(def).map(([key, field]) => {
          // A shape and a `z.lazy()` are only read when needed, so a
          // recursive schema isn't copied over and over
          if (key === "shape" && typeof field === "function") {
            return [
              key,
              () =>
                Object.fromEntries(
                  Object.entries(
                    results.get(value) as Record<string, unknown>,
                  ).map(([name, property]) => [name, copyOf(property)]),
                ),
            ];
          }

          if (key === "getter" && typeof field === "function") {
            return [key, () => copyOf(results.get(value))];
          }

          if (Array.isArray(field)) {
            return [key, field.map(copyOf)];
          }

          if (field instanceof Map) {
            return [
              key,
              new Map(
                [...field].map(([name, option]) => [name, copyOf(option)]),
              ),
            ];
          }

          return [key, copyOf(field)];
        }),
      ),
    );
    copies.set(value, copy);

    if (!zodOpenApi && !isUntypedZod3Transform(value)) {
      return copy;
    }

    // `.openapi()` links a schema to itself and to the schema it came from,
    // so the copy links to their copies, as `.openapi()` does
    copy._def.zodOpenApi = {
      ...zodOpenApi,
      ...Object.fromEntries(
        Object.getOwnPropertySymbols(zodOpenApi ?? {}).map((key) => [
          key,
          copyOf(zodOpenApi?.[key]),
        ]),
      ),
      openapi: isUntypedZod3Transform(value)
        ? { ...zodOpenApi?.openapi, effectType: "input" }
        : zodOpenApi?.openapi,
    };

    return copy;
  };

  return copyOf;
};

/**
 * The vendor options that convert a schema as what it produces, for the
 * vendors whose converters support it. `@standard-community/standard-openapi`
 * converts Zod schemas as input by default.
 */
const outputOptions = (
  schema: StandardSchemaV1,
): Record<string, unknown> | undefined => {
  switch (schema["~standard"].vendor) {
    case "arktype":
      return { io: "output" };
    case "zod":
      // Zod v4 converts through `z.toJSONSchema()`, Zod v3 through `zod-openapi`
      return "_zod" in schema ? { io: "output" } : { schemaType: "output" };
    case "valibot":
      return { typeMode: "output" };
    default:
      return undefined;
  }
};

/**
 * Build the `options` override for an ArkType schema's `toOpenAPISchema`
 * context. The default handler in `@standard-community/standard-openapi`
 * passes `context.options` to ArkType's `toJsonSchema()`, so the `fallback`
 * must live inside that nested `options` object.
 *
 * If the caller already supplied a `fallback` (at either nesting level),
 * it is preserved.
 */
function injectArktypeFallback(
  userDefined?: Record<string, unknown>,
  custom?: Record<string, unknown>,
): { options: Record<string, unknown> } | undefined {
  const userNested = userDefined?.options as
    | Record<string, unknown>
    | undefined;
  const customNested = custom?.options as Record<string, unknown> | undefined;

  // User already provided a fallback — don't override
  if (
    userDefined?.fallback ||
    userNested?.fallback ||
    custom?.fallback ||
    customNested?.fallback
  ) {
    return undefined;
  }

  return {
    options: {
      fallback: arktypeMorphFallback,
      ...userNested,
      ...customNested,
    },
  };
}

/**
 * Inject a default `override` and `unrepresentable: "any"` into Zod v4
 * schemas' `toOpenAPISchema` context so that `z.date()` is converted to
 * `{ type: "string", format: "date-time" }` instead of throwing
 * "Date cannot be represented in JSON Schema".
 *
 * Two options work together:
 * - `unrepresentable: "any"` prevents the throw during processing (Date
 *   produces `{}` instead of throwing)
 * - `override` fills in `{ type: "string", format: "date-time" }` during
 *   the emit phase
 *
 * Only applies to Zod v4 schemas (detected by the `_zod` property).
 * If the caller already supplied an `override`, it is preserved.
 */
function injectZodV4DateOverride(
  schema: StandardSchemaV1,
  userDefined?: Record<string, unknown>,
  custom?: Record<string, unknown>,
): { options: Record<string, unknown> } | undefined {
  // Only apply to Zod v4 schemas (Zod v3 doesn't have `_zod`)
  if (!("_zod" in schema)) return undefined;

  const userNested = userDefined?.options as
    | Record<string, unknown>
    | undefined;
  const customNested = custom?.options as Record<string, unknown> | undefined;

  // User already provided an override — don't replace it
  if (
    userDefined?.override ||
    userNested?.override ||
    custom?.override ||
    customNested?.override
  ) {
    return undefined;
  }

  return {
    options: {
      unrepresentable: "any",
      override: zodV4DateOverride,
      ...userNested,
      ...customNested,
    },
  };
}

type HasUndefined<T> = undefined extends T ? true : false;

/**
 * Create a validator middleware
 * @param target Target for validation
 * @param schema Validation schema
 * @param hook Hook for validation
 * @param options Options for converting the schema and documenting the route
 * @returns Middleware handler
 */
export function validator<
  Schema extends StandardSchemaV1,
  Target extends keyof ValidationTargets,
  E extends Env,
  P extends string,
  In = StandardSchemaV1.InferInput<Schema>,
  Out = StandardSchemaV1.InferOutput<Schema>,
  I extends Input = {
    in: HasUndefined<In> extends true
      ? {
          [K in Target]?: [In] extends [ValidationTargets[K]]
            ? In
            : InferInput<In, K>;
        }
      : {
          [K in Target]: [In] extends [ValidationTargets[K]]
            ? In
            : InferInput<In, K>;
        };
    out: { [K in Target]: Out };
  },
  V extends I = I,
>(
  target: Target,
  schema: Schema,
  hook?: Hook<StandardSchemaV1.InferOutput<Schema>, E, P, Target>,
  options?: ValidatorOptions,
): MiddlewareHandler<E, P, V> {
  const middleware = sValidator(target, schema, hook);

  Object.defineProperty(middleware, "name", {
    value: "validator",
    configurable: true,
  });

  // Only the conversion options go to the resolver: the response documents
  // the route.
  const { validationErrorResponse, ...resolverOptions } = options ?? {};

  // @ts-expect-error not typed well
  return Object.assign(middleware, {
    [uniqueSymbol]: {
      target,
      ...resolver(schema, resolverOptions),
      options: resolverOptions,
      validationErrorResponse,
    },
  });
}

/**
 * Describe a route with OpenAPI specs.
 * @param spec Options for describing a route
 * @returns Middleware handler
 */
export function describeRoute(spec: DescribeRouteOptions): MiddlewareHandler {
  const middleware: MiddlewareHandler = async (_c, next) => {
    await next();
  };

  Object.defineProperty(middleware, "name", {
    value: "describeRoute",
    configurable: true,
  });

  return Object.assign(middleware, {
    [uniqueSymbol]: {
      spec,
    },
  });
}

type ResponseObject<T extends Partial<Record<StatusCode, StandardSchemaV1>>> = {
  [K in keyof T]:
    | OpenAPIV3_1.ReferenceObject
    | (OpenAPIV3_1.ResponseObject & {
        content?: {
          [media: string]: OpenAPIV3_1.MediaTypeObject & {
            vSchema?: T[K];
          };
        };
      });
};

type Num<T> = T extends `${infer N extends number}` ? N : T;

type HandlerResponse<
  T extends Partial<Record<StatusCode, StandardSchemaV1>> = Partial<
    Record<StatusCode, StandardSchemaV1>
  >,
> = PromiseOr<
  {
    [K in keyof T]: T[K] extends StandardSchemaV1
      ? TypedResponse<
          JSONParsed<StandardSchemaV1.InferOutput<T[K]>>,
          Num<K> extends StatusCode ? Num<K> : never
        >
      : never;
  }[keyof T]
>;

export type Handler<
  E extends Env,
  P extends string,
  I extends Input,
  T extends Partial<Record<StatusCode, StandardSchemaV1>> = Partial<
    Record<StatusCode, StandardSchemaV1>
  >,
> = (c: Context<E, P, I>, next: Next) => HandlerResponse<T>;

export function describeResponse<
  E extends Env,
  P extends string,
  I extends Input,
  T extends Partial<Record<StatusCode, StandardSchemaV1>> = Partial<
    Record<StatusCode, StandardSchemaV1>
  >,
>(
  handler: Handler<E, P, I, T>,
  responses: ResponseObject<T>,
  options?: Record<string, unknown>,
): Handler<E, P, I, T> {
  const _responses = Object.entries(responses).reduce(
    (acc, [statusCode, response]) => {
      if (response.content) {
        const content = Object.entries(response.content).reduce(
          (contentAcc, [mediaType, media]: [string, any]) => {
            if (media.vSchema) {
              const { vSchema, ...rest } = media;
              contentAcc[mediaType] = {
                ...rest,
                schema: resolver(vSchema, options),
              };
            } else {
              contentAcc[mediaType] = media;
            }
            return contentAcc;
          },
          {},
        );
        acc[statusCode] = { ...response, content };
      } else {
        acc[statusCode] = response;
      }

      return acc;
    },
    {} as NonNullable<DescribeRouteOptions["responses"]>,
  );

  return Object.assign(handler, {
    [uniqueSymbol]: {
      spec: { responses: _responses },
    },
  });
}

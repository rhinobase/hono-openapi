import type { ToOpenAPISchemaContext } from "@standard-community/standard-openapi";
import type { Context } from "hono";
import type { RouterRoute, ValidationTargets } from "hono/types";
import type { OpenAPIV3_1 } from "openapi-types";
import type { resolver } from "./middlewares.js";
import type { AllowedMethods } from "./utils.js";

export type PromiseOr<T> = T | Promise<T>;

// Extend the 3.1 types only where QUERY adds an operation slot in 3.2.
type OpenAPICallback = Record<
  string,
  OpenAPIPathItem | OpenAPIV3_1.ReferenceObject
>;

export type OpenAPIOperation = Omit<
  OpenAPIV3_1.OperationObject,
  "callbacks"
> & {
  callbacks?: Record<string, OpenAPICallback | OpenAPIV3_1.ReferenceObject>;
  /**
   * Specification extensions, such as `x-internal`, written to the operation as
   * they are given.
   */
  [extension: `x-${string}`]: unknown;
};

export type OpenAPIPathItem = OpenAPIV3_1.PathItemObject & {
  [method in Lowercase<AllowedMethods>]?: OpenAPIOperation;
};

export type OpenAPIPaths = Record<string, OpenAPIPathItem | undefined>;

type OpenAPIComponents = Omit<
  OpenAPIV3_1.ComponentsObject,
  "callbacks" | "pathItems"
> & {
  callbacks?: Record<string, OpenAPICallback | OpenAPIV3_1.ReferenceObject>;
  pathItems?: Record<string, OpenAPIPathItem | OpenAPIV3_1.ReferenceObject>;
};

export type OpenAPIDocument = Omit<
  OpenAPIV3_1.Document,
  "paths" | "webhooks" | "components"
> & {
  paths: OpenAPIPaths;
  webhooks?: Record<string, OpenAPIPathItem | OpenAPIV3_1.ReferenceObject>;
  components?: OpenAPIComponents;
};

/**
 * Whether a schema describes what a route accepts (`input`) or what it
 * sends (`output`). They differ for schemas with defaults or transforms.
 */
export type SchemaDirection = "input" | "output";

export type ResolverReturnType = ReturnType<typeof resolver> & {
  options?: {
    /**
     * Override the media type of the request body, if not specified, it will be `application/json` for `json` target and `multipart/form-data` for `form` target.
     */
    media?: string;
  } & Partial<ToOpenAPISchemaContext>;
};

/**
 * Options of `validator()`: how its schema is converted, plus what it
 * documents for the route.
 */
export type ValidatorOptions = NonNullable<ResolverReturnType["options"]> & {
  /**
   * The 400 response this validator's hook sends when validation fails,
   * documented instead of `defaultValidationErrorResponse` on the route. Its
   * schemas accept `resolver()`, as in `describeRoute`. Set to `false` when
   * the hook sends no 400. A 400 the route documents with `describeRoute`
   * still wins, and when several validators of a route set one, the last
   * one's is documented.
   */
  validationErrorResponse?: false | ResponseObjectWithResolver;
};

export type HandlerUniqueProperty =
  | (ResolverReturnType & {
      target: keyof ValidationTargets;
      validationErrorResponse?: ValidatorOptions["validationErrorResponse"];
    })
  | {
      spec: DescribeRouteOptions;
    };

/**
 * A header object that accepts resolver() output in its schema.
 */
type HeaderObjectWithResolver = Omit<OpenAPIV3_1.HeaderObject, "schema"> & {
  schema?:
    | OpenAPIV3_1.ReferenceObject
    | OpenAPIV3_1.SchemaObject
    | ResolverReturnType;
};

/**
 * A headers map that accepts resolver() output in its headers' schemas.
 */
export type HeadersWithResolver = {
  [header: string]: HeaderObjectWithResolver | OpenAPIV3_1.ReferenceObject;
};

/**
 * An encoding object whose headers accept resolver() output in their schemas.
 */
type EncodingObjectWithResolver = Omit<
  OpenAPIV3_1.EncodingObject,
  "headers"
> & {
  headers?: HeadersWithResolver;
};

/**
 * A media type object that accepts resolver() output in addition to standard schema types,
 * in its schema and in its encoding's headers.
 */
type MediaTypeObjectWithResolver = Omit<
  OpenAPIV3_1.MediaTypeObject,
  "encoding" | "schema"
> & {
  encoding?: { [property: string]: EncodingObjectWithResolver };
  schema?:
    | OpenAPIV3_1.ReferenceObject
    | OpenAPIV3_1.SchemaObject
    | ResolverReturnType;
};

export type ContentWithResolver = {
  [media: string]: MediaTypeObjectWithResolver;
};

/**
 * A response object that accepts resolver() output in schema positions.
 */
type ResponseObjectWithResolver =
  | (Omit<OpenAPIV3_1.ResponseObject, "content" | "headers"> & {
      content?: ContentWithResolver;
      headers?: HeadersWithResolver;
    })
  | OpenAPIV3_1.ReferenceObject;

type RequestBodyObjectWithResolver =
  | (Omit<OpenAPIV3_1.RequestBodyObject, "content"> & {
      content: ContentWithResolver;
    })
  | OpenAPIV3_1.ReferenceObject;

/**
 * A responses map that accepts resolver() output in schema positions.
 */
export type ResponsesWithResolver = {
  [key: string]: ResponseObjectWithResolver;
};

/**
 * An operation that accepts resolver() output in its request body and responses.
 */
export type OperationWithResolver = Omit<
  OpenAPIOperation,
  "requestBody" | "responses"
> & {
  requestBody?: RequestBodyObjectWithResolver;
  responses?: ResponsesWithResolver;
};

/**
 * Webhooks whose operations accept resolver() output, as a route's do.
 */
export type WebhooksWithResolver = Record<
  string,
  | (Omit<OpenAPIPathItem, Lowercase<AllowedMethods>> & {
      [method in Lowercase<AllowedMethods>]?: OperationWithResolver;
    })
  | OpenAPIV3_1.ReferenceObject
>;

/**
 * Extended document type that allows resolver() in documentation.components.responses
 * and in the operations of documentation.webhooks
 */
type DocumentWithResolver = Omit<
  Partial<OpenAPIDocument>,
  | "x-express-openapi-additional-middleware"
  | "x-express-openapi-validation-strict"
  | "components"
  | "webhooks"
> & {
  components?: Omit<OpenAPIComponents, "responses"> & {
    responses?: ResponsesWithResolver;
  };
  webhooks?: WebhooksWithResolver;
};

export type GenerateSpecOptions = {
  /**
   * Customize the OpenAPI document. The version defaults to 3.1.0, or 3.2.0
   * when the final document contains QUERY operations. An explicit `openapi`
   * version is preserved; versions below 3.2 are rejected when QUERY remains.
   */
  documentation: DocumentWithResolver;

  /**
   * Include paths which don't have the handlers.
   * This is useful when you want to document the
   * API without implementing it or index all the paths.
   */
  includeEmptyPaths: boolean;

  /**
   * Document routes hidden with `hide` as if they weren't hidden, components
   * included. This is useful for a second, internal document next to the
   * public one, without changing any route's `hide`.
   *
   * @default false
   */
  includeHiddenRoutes: boolean;

  /**
   * Determine if Swagger should exclude static files (by checking if the last path segment contains a period).
   *
   * @default true
   */
  excludeStaticFile: boolean;

  /**
   * Paths to exclude from OpenAPI endpoint
   *
   * @default []
   */
  exclude: string | RegExp | Array<string | RegExp>;

  /**
   * Exclude methods from the specs
   */
  excludeMethods: AllowedMethods[];

  /**
   * Exclude tags from OpenAPI
   */
  excludeTags: string[];

  /**
   * Default options for `describeRoute` method.
   * They can't include `json` or `query`, which describe a single route.
   */
  defaultOptions: Partial<
    Record<AllowedMethods | "ALL", Omit<DescribeRouteOptions, "json" | "query">>
  >;

  /**
   * Let a response share a request's component when its form only adds
   * `additionalProperties: false`, as `zod` 4 writes for the output of an
   * object that strips unknown keys, instead of giving it its own
   * `<name>Output`. The shared form still describes what the response sends,
   * but no longer says it has no other properties. A closure whose removal
   * wouldn't only widen what the response accepts, such as one under a `not`,
   * in an `if` or in a `oneOf`, still gets its own `<name>Output`.
   *
   * @default false
   */
  ignoreClosedOutputs: boolean;

  /**
   * Automatically include a 400 validation error response for routes
   * that use `validator()`. Set to `false` to disable, `true` to use
   * the built-in schema, or provide a custom `ResponseObject`.
   *
   * @default true
   */
  defaultValidationErrorResponse: boolean | OpenAPIV3_1.ResponseObject;

  /**
   * Write a response's `<name>Output` component as
   * `allOf: [<name>, patch]` when it only adds required fields, points at
   * other output components or disallows additional properties, so the input
   * and output forms don't repeat what they share. A union of output
   * components, a property whose schema differs otherwise, or a reference to
   * an output component that changes more than that, however deep, keeps the
   * whole component.
   *
   * @default false
   */
  composeOutputComponents: boolean;

  /**
   * Sort the parameters of each operation generated from a route, so their
   * order doesn't depend on how a validator's schema was put together or on
   * the order of the middleware that describe them. Path parameters come
   * first, in the order the path names them, then query, header and cookie
   * parameters, each by name. Operations in `documentation` keep their order.
   *
   * @default false
   */
  sortParameters?: boolean;
};

type OperationId = string | ((route: RouterRoute) => string);

export type DescribeRouteOptions = Omit<
  OpenAPIOperation,
  "requestBody" | "responses" | "operationId"
> & {
  operationId?: OperationId;
  /**
   * Request body metadata. `resolver()` values are converted to OpenAPI
   * schemas while generating the document.
   */
  requestBody?: RequestBodyObjectWithResolver;
  /**
   * Pass `true` to hide route from OpenAPI/swagger document
   */
  hide?:
    | boolean
    | ((props: { c?: Context; method: string; path: string }) => boolean);
  /**
   * Documents the JSON request body from a `resolver()`, the way `validator("json", schema)` would.
   * Use it when the route validates its body some other way.
   * It validates nothing, so it adds no 400 response.
   */
  json?: ResolverReturnType;
  /**
   * Documents the query parameters from a `resolver()`, the way `validator("query", schema)` would.
   * Use it when the route validates its query some other way.
   * It validates nothing, so it adds no 400 response.
   */
  query?: ResolverReturnType;
  /**
   * Responses of the request
   */
  responses?: ResponsesWithResolver;
};

export type RegisterSchemaPathOptions = {
  route: RouterRoute;
  specs?: DescribeRouteOptions & {
    operationId?: OperationId;
  };
  paths: OpenAPIPaths;
};

type HaveDefaultValues =
  | "documentation"
  | "excludeStaticFile"
  | "exclude"
  | "excludeMethods"
  | "excludeTags"
  | "defaultValidationErrorResponse";

type SanitizedGenerateSpecOptions = Pick<
  GenerateSpecOptions,
  HaveDefaultValues
> &
  Omit<Partial<GenerateSpecOptions>, HaveDefaultValues>;

export type SpecContext = {
  components: OpenAPIV3_1.ComponentsObject;
  options: SanitizedGenerateSpecOptions;
  validationErrorResponse?: OpenAPIV3_1.ResponseObject;
};

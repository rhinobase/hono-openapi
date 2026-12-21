import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import z3 from "zod";
import "zod-openapi/extend";
import z from "zod/v4";
import { generateSpecs } from "../handler.js";
import { describeRoute, resolver } from "../middlewares.js";
import { componentRefs, decodeName } from "../references.js";
import type { DescribeRouteOptions, OpenAPIDocument } from "../types.js";

const unnamedSearch = z.object({ search: z.string() });
// Zod v4 refuses to register an `id` twice, so the tests share these.
const namedSearch = unnamedSearch.meta({ id: "NamedSearch" });
const slashNamedSearch = unnamedSearch.meta({ id: "pets/NamedSearch" });
const manualSearch = {
  in: "query",
  name: "search",
  description: "My override",
  schema: { type: "string" },
} as const;

const specsFor = (spec: DescribeRouteOptions) =>
  generateSpecs(
    new Hono().get("/pets", describeRoute(spec), (c) => c.json([])),
  );

/** Returns the `$ref`s that point at a component the document doesn't have, as `type/name`. */
const getDanglingRefs = (specs: OpenAPIDocument) =>
  componentRefs(specs).filter((ref) => {
    const [type, ...name] = ref.split("/");
    const components = specs.components as
      | Record<string, Record<string, unknown> | undefined>
      | undefined;

    return !components?.[type]?.[decodeName(name.join("/"))];
  });

describe("describeRoute's shorthands", () => {
  it("document a `json` body as `validator('json')` does, without a 400", async () => {
    const specs = await specsFor({
      json: resolver(z.object({ name: z.string() })),
    });

    const operation = specs.paths["/pets"]?.get;
    const expectedOperation = {
      operationId: "getPets",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: { name: { type: "string" } },
              required: ["name"],
            },
          },
        },
      },
      responses: { 200: { description: "Successful response" } },
    };
    expect(operation).toEqual(expectedOperation);
  });

  it("leave a `json` body optional when its schema accepts `{}`", async () => {
    const specs = await specsFor({
      json: resolver(z.object({ name: z.string().optional() })),
    });

    const requestBody = specs.paths["/pets"]?.get?.requestBody;
    expect(requestBody).not.toHaveProperty("required");
  });

  it("publish the named schema a `json` body refers to", async () => {
    const specs = await specsFor({
      json: resolver(z.object({ name: z.string() }).meta({ id: "pets/New" })),
    });

    const requestBody = specs.paths["/pets"]?.get?.requestBody;
    const expectedSchema = { $ref: "#/components/schemas/pets~1New" };
    expect(requestBody).toHaveProperty(
      ["content", "application/json", "schema"],
      expectedSchema,
    );
    expect(getDanglingRefs(specs)).toEqual([]);
  });

  it("keep what the route's `requestBody` describes besides the JSON schema", async () => {
    const specs = await specsFor({
      requestBody: {
        description: "The new pet",
        required: false,
        content: {
          "text/plain": { schema: { type: "string" } },
          "application/json": { example: { name: "Rex" } },
        },
      },
      json: resolver(z.object({ name: z.string() })),
    });

    const requestBody = specs.paths["/pets"]?.get?.requestBody;
    const expectedRequestBody = {
      description: "The new pet",
      required: false,
      content: {
        "text/plain": { schema: { type: "string" } },
        "application/json": {
          example: { name: "Rex" },
          schema: {
            type: "object",
            properties: { name: { type: "string" } },
            required: ["name"],
          },
        },
      },
    };
    expect(requestBody).toEqual(expectedRequestBody);
  });

  it("replace a `$ref` request body with the `json` one", async () => {
    const specs = await specsFor({
      requestBody: { $ref: "#/components/requestBodies/NewPet" },
      json: resolver(z.object({ name: z.string() })),
    });

    const requestBody = specs.paths["/pets"]?.get?.requestBody;
    const expectedRequestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: { name: { type: "string" } },
            required: ["name"],
          },
        },
      },
    };
    expect(requestBody).toEqual(expectedRequestBody);
  });

  it("list each field of a `query` schema as a query parameter, without a 400", async () => {
    const specs = await specsFor({
      query: resolver(
        z.object({ search: z.string(), limit: z.number().optional() }),
      ),
    });

    const operation = specs.paths["/pets"]?.get;
    const expectedOperation = {
      operationId: "getPets",
      parameters: [
        {
          in: "query",
          name: "search",
          required: true,
          schema: { type: "string" },
        },
        { in: "query", name: "limit", schema: { type: "number" } },
      ],
      responses: { 200: { description: "Successful response" } },
    };
    expect(operation).toEqual(expectedOperation);
  });

  it.each([
    ["a plain name", "Search", "Search"],
    ["`/`", "pets/Search", "pets~1Search"],
    ["`~`", "Pet~Search", "Pet~0Search"],
    ["a literal `~1`", "Pet~1Search", "Pet~01Search"],
  ])(
    "refer to a named one-field `query` schema as a parameter component, with %s",
    async (_, name, token) => {
      const specs = await specsFor({
        query: resolver(z.object({ search: z.string() }).meta({ id: name })),
      });

      const parameters = specs.paths["/pets"]?.get?.parameters;
      const expectedParameters = [{ $ref: `#/components/parameters/${token}` }];
      expect(parameters).toEqual(expectedParameters);
      expect(getDanglingRefs(specs)).toEqual([]);
    },
  );

  it("list every field of a named `query` schema with more than one, without referring to it", async () => {
    const Filter = z3
      .object({ search: z3.string(), limit: z3.number() })
      .openapi({ ref: "pets/Filter" });

    const specs = await specsFor({ query: resolver(Filter) });

    const parameters = specs.paths["/pets"]?.get?.parameters;
    const expectedParameters = [
      {
        in: "query",
        name: "search",
        required: true,
        schema: { type: "string" },
      },
      {
        in: "query",
        name: "limit",
        required: true,
        schema: { type: "number" },
      },
    ];
    expect(parameters).toEqual(expectedParameters);
    expect(getDanglingRefs(specs)).toEqual([]);
    expect(specs.components).toEqual({});
  });

  it.each([
    ["an unnamed schema", unnamedSearch],
    ["a named Zod v4 schema", namedSearch],
    [
      "a named Zod v3 schema",
      z3.object({ search: z3.string() }).openapi({ ref: "Search" }),
    ],
    ["a name with `/`", slashNamedSearch],
  ])(
    "keep only the route's own parameter over the same `query` field, with %s",
    async (_, schema) => {
      const specs = await specsFor({
        parameters: [manualSearch],
        query: resolver(schema),
      });

      const parameters = specs.paths["/pets"]?.get?.parameters;
      const expectedParameters = [
        {
          in: "query",
          name: "search",
          description: "My override",
          schema: { type: "string" },
        },
      ];
      expect(parameters).toEqual(expectedParameters);
      expect(specs.components).toEqual({});
    },
  );

  it("keep the other fields of a named `query` schema when the route overrides one", async () => {
    const specs = await specsFor({
      parameters: [manualSearch],
      query: resolver(
        z
          .object({ search: z.string(), limit: z.number() })
          .meta({ id: "Filter" }),
      ),
    });

    const parameters = specs.paths["/pets"]?.get?.parameters;
    const expectedParameters = [
      {
        in: "query",
        name: "search",
        description: "My override",
        schema: { type: "string" },
      },
      {
        in: "query",
        name: "limit",
        required: true,
        schema: { type: "number" },
      },
    ];
    expect(parameters).toEqual(expectedParameters);
  });

  it.each([
    [
      "name",
      { ...manualSearch, name: "sort" },
      {
        in: "query",
        name: "sort",
        description: "My override",
        schema: { type: "string" },
      },
    ],
    [
      "location",
      { ...manualSearch, in: "header" },
      {
        in: "header",
        name: "search",
        description: "My override",
        schema: { type: "string" },
      },
    ],
  ])(
    "keep a named `query` schema's parameter next to one with another %s",
    async (_, otherParameter, expectedOtherParameter) => {
      const specs = await specsFor({
        parameters: [otherParameter],
        query: resolver(namedSearch),
      });

      const parameters = specs.paths["/pets"]?.get?.parameters;
      const expectedParameters = [
        { $ref: "#/components/parameters/NamedSearch" },
        expectedOtherParameter,
      ];
      expect(parameters).toEqual(expectedParameters);
      expect(getDanglingRefs(specs)).toEqual([]);
    },
  );

  it("keep the route's own `$ref` over the `query` field it leads to", async () => {
    const app = new Hono().get(
      "/pets",
      describeRoute({
        parameters: [{ $ref: "#/components/parameters/SharedSearch" }],
        query: resolver(unnamedSearch),
      }),
      (c) => c.json([]),
    );

    const specs = await generateSpecs(app, {
      documentation: {
        components: { parameters: { SharedSearch: manualSearch } },
      },
    });

    const parameters = specs.paths["/pets"]?.get?.parameters;
    const expectedParameters = [
      { $ref: "#/components/parameters/SharedSearch" },
    ];
    expect(parameters).toEqual(expectedParameters);
  });

  it("refer to a named `query` schema once when the route refers to it too", async () => {
    const specs = await specsFor({
      parameters: [{ $ref: "#/components/parameters/NamedSearch" }],
      query: resolver(namedSearch),
    });

    const parameters = specs.paths["/pets"]?.get?.parameters;
    const expectedParameters = [
      { $ref: "#/components/parameters/NamedSearch" },
    ];
    expect(parameters).toEqual(expectedParameters);
    expect(getDanglingRefs(specs)).toEqual([]);
  });

  it("still publish an overridden parameter that another route refers to", async () => {
    const app = new Hono()
      .get(
        "/pets",
        describeRoute({
          parameters: [manualSearch],
          query: resolver(namedSearch),
        }),
        (c) => c.json([]),
      )
      .get(
        "/toys",
        describeRoute({
          parameters: [{ $ref: "#/components/parameters/NamedSearch" }],
        }),
        (c) => c.json([]),
      );

    const specs = await generateSpecs(app);

    expect(specs.components?.parameters).toHaveProperty("NamedSearch");
    expect(getDanglingRefs(specs)).toEqual([]);
  });

  it.each([
    ["an object", { page: 1 }],
    ["a string", "page"],
    ["`false`", false],
  ])(
    "leave a `json` or `query` that isn't a `resolver()` as it was, with %s",
    async (_, value) => {
      const options: Record<string, unknown> = { json: value, query: value };

      const specs = await specsFor(options);

      const operation = specs.paths["/pets"]?.get;
      const expectedOperation = {
        operationId: "getPets",
        json: value,
        query: value,
        responses: { 200: { description: "Successful response" } },
      };
      expect(operation).toEqual(expectedOperation);
    },
  );

  it("win over the parameters in `defaultOptions`, and keep the others", async () => {
    const app = new Hono().get(
      "/pets",
      describeRoute({ query: resolver(unnamedSearch) }),
      (c) => c.json([]),
    );

    const specs = await generateSpecs(app, {
      defaultOptions: {
        GET: {
          parameters: [
            manualSearch,
            { in: "header", name: "x-trace", schema: { type: "string" } },
          ],
        },
      },
    });

    const parameters = specs.paths["/pets"]?.get?.parameters;
    const expectedParameters = [
      {
        in: "query",
        name: "search",
        required: true,
        schema: { type: "string" },
      },
      { in: "header", name: "x-trace", schema: { type: "string" } },
    ];
    expect(parameters).toEqual(expectedParameters);
  });

  it("publish the components of both a named `json` and a named `query`", async () => {
    const specs = await specsFor({
      json: resolver(z.object({ name: z.string() }).meta({ id: "BothBody" })),
      query: resolver(namedSearch),
    });

    expect(specs.components?.schemas).toHaveProperty("BothBody");
    expect(specs.components?.parameters).toHaveProperty("NamedSearch");
    expect(getDanglingRefs(specs)).toEqual([]);
  });

  it("list a `query` field inline when its schema's name is taken by another parameter", async () => {
    const fakeTaken = z3
      .object({ search: z3.string() })
      .openapi({ ref: "Taken" });
    const fakeClashing = z3
      .object({ limit: z3.number() })
      .openapi({ ref: "Taken" });
    const app = new Hono()
      .get("/pets", describeRoute({ query: resolver(fakeTaken) }), (c) =>
        c.json([]),
      )
      .get("/toys", describeRoute({ query: resolver(fakeClashing) }), (c) =>
        c.json([]),
      );

    const specs = await generateSpecs(app);

    const parameters = specs.paths["/toys"]?.get?.parameters;
    const expectedParameters = [
      {
        in: "query",
        name: "limit",
        required: true,
        schema: { type: "number" },
      },
    ];
    expect(parameters).toEqual(expectedParameters);
    expect(specs.components?.parameters?.Taken).toHaveProperty(
      "name",
      "search",
    );
  });
});

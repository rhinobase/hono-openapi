import { type } from "arktype";
import { Hono } from "hono";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import z3 from "zod";
import "zod-openapi/extend";
import z from "zod/v4";
import { generateSpecs } from "../handler.js";
import { describeRoute, resolver, validator } from "../middlewares.js";

type Schema = {
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
  type?: string;
};

const operationOf = async (app: Hono, path: string, method: "get" | "post") => {
  const specs = await generateSpecs(app);
  const operation = specs.paths[path]?.[method] as {
    requestBody?: { content: Record<string, { schema: Schema }> };
    responses: Record<string, { content: Record<string, { schema: Schema }> }>;
  };

  return {
    request: operation.requestBody?.content["application/json"]?.schema,
    response: operation.responses["200"]?.content["application/json"]?.schema,
  };
};

const json = (schema: Parameters<typeof resolver>[0], options?: object) => ({
  200: {
    description: "OK",
    content: { "application/json": { schema: resolver(schema, options) } },
  },
});

describe("response schemas", () => {
  it("require a Zod v4 field with a default, which a request body may leave out", async () => {
    const Note = z.object({
      pinned: z.boolean().default(false),
      title: z.string(),
    });
    const app = new Hono().post(
      "/notes",
      describeRoute({ responses: json(Note) }),
      validator("json", Note),
      (c) => c.json(c.req.valid("json")),
    );

    const response = await app.request("/notes", {
      body: JSON.stringify({ title: "Groceries" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    expect(await response.json()).toEqual({
      pinned: false,
      title: "Groceries",
    });

    const { request, response: responseSchema } = await operationOf(
      app,
      "/notes",
      "post",
    );
    expect(request?.required).toEqual(["title"]);
    expect(responseSchema?.required).toEqual(["pinned", "title"]);
  });

  it("require a Zod v3 field with a default", async () => {
    const Note = z3.object({
      pinned: z3.boolean().default(false),
      title: z3.string(),
    });
    const app = new Hono().get(
      "/notes",
      describeRoute({ responses: json(Note) }),
      (c) => c.json(Note.parse({ title: "Groceries" })),
    );

    const { response } = await operationOf(app, "/notes", "get");
    expect(response?.required).toEqual(["pinned", "title"]);
  });

  it("describe what a Valibot transformation produces", async () => {
    const Count = v.object({
      count: v.pipe(
        v.string(),
        v.minLength(1),
        v.transform(Number),
        v.number(),
      ),
    });
    const app = new Hono().get(
      "/count",
      describeRoute({ responses: json(Count) }),
      (c) => c.json(v.parse(Count, { count: "3" })),
    );

    const { response } = await operationOf(app, "/count", "get");
    expect(response?.properties?.count).toEqual({ type: "number" });
  });

  it("require an ArkType field with a default, which a request body may leave out", async () => {
    const Note = type({ pinned: "boolean = false", title: "string" });
    const app = new Hono().post(
      "/notes",
      describeRoute({ responses: json(Note) }),
      validator("json", Note),
      (c) => c.json(c.req.valid("json")),
    );

    const response = await app.request("/notes", {
      body: JSON.stringify({ title: "Groceries" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    expect(await response.json()).toEqual({
      pinned: false,
      title: "Groceries",
    });

    const { request, response: responseSchema } = await operationOf(
      app,
      "/notes",
      "post",
    );
    expect(request?.required).toEqual(["title"]);
    expect(responseSchema?.required).toEqual(["pinned", "title"]);
  });

  it("describe what an ArkType morph produces", async () => {
    const Count = type({ count: "string.numeric.parse" });
    const app = new Hono().get(
      "/count",
      describeRoute({ responses: json(Count) }),
      (c) => c.json(Count.assert({ count: "3" })),
    );

    const { response } = await operationOf(app, "/count", "get");
    expect(response?.properties?.count).toEqual({ type: "number" });
  });

  it("keep converting as input when the resolver asks for it", async () => {
    const Note = z.object({
      pinned: z.boolean().default(false),
      title: z.string(),
    });
    const app = new Hono().get(
      "/notes",
      describeRoute({ responses: json(Note, { options: { io: "input" } }) }),
      (c) => c.json(Note.parse({ title: "Groceries" })),
    );

    const { response } = await operationOf(app, "/notes", "get");
    expect(response?.required).toEqual(["title"]);
  });

  it("keep converting an ArkType schema as input when the resolver asks for it", async () => {
    const Note = type({ pinned: "boolean = false", title: "string" });
    const app = new Hono().get(
      "/notes",
      describeRoute({ responses: json(Note, { options: { io: "input" } }) }),
      (c) => c.json(Note.assert({ title: "Groceries" })),
    );

    const { response } = await operationOf(app, "/notes", "get");
    expect(response?.required).toEqual(["title"]);
  });

  it("keep converting an ArkType schema as input for a top-level `io` option", async () => {
    const Note = type({ pinned: "boolean = false", title: "string" });
    const app = new Hono().get(
      "/notes",
      describeRoute({ responses: json(Note, { io: "input" }) }),
      (c) => c.json(Note.assert({ title: "Groceries" })),
    );

    const { response } = await operationOf(app, "/notes", "get");
    expect(response?.required).toEqual(["title"]);
  });

  it("keep converting an ArkType schema as output for another vendor's input option", async () => {
    const Note = type({ pinned: "boolean = false", title: "string" });
    const app = new Hono().get(
      "/notes",
      describeRoute({
        responses: json(Note, { options: { typeMode: "input" } }),
      }),
      (c) => c.json(Note.assert({ title: "Groceries" })),
    );

    const { response } = await operationOf(app, "/notes", "get");
    expect(response?.required).toEqual(["pinned", "title"]);
  });
});

describe("a named schema used for both a request body and a response", () => {
  const Note = z
    .object({ pinned: z.boolean().default(false), title: z.string() })
    .meta({ ref: "Note" });

  // The validator and `describeRoute` can come in either order; the request
  // body must keep describing what the validator accepts in both.
  const orders = {
    "validator first": (app: Hono) =>
      app.post(
        "/notes",
        validator("json", Note),
        describeRoute({ responses: json(Note) }),
        (c) => c.json(c.req.valid("json")),
      ),
    "describeRoute first": (app: Hono) =>
      app.post(
        "/notes",
        describeRoute({ responses: json(Note) }),
        validator("json", Note),
        (c) => c.json(c.req.valid("json")),
      ),
  };

  it.each(Object.entries(orders))(
    "keeps the request body on its input shape with the %s",
    async (_, register) => {
      const specs = await generateSpecs(register(new Hono()));
      const operation = specs.paths["/notes"]?.post as {
        requestBody: { content: Record<string, { schema: { $ref: string } }> };
        responses: Record<
          string,
          { content: Record<string, { schema: { $ref: string } }> }
        >;
      };
      const component = ($ref: string) =>
        specs.components?.schemas?.[$ref.split("/").at(-1) ?? ""] as Schema & {
          additionalProperties?: boolean;
        };

      const request = component(
        operation.requestBody.content["application/json"].schema.$ref,
      );
      const response = component(
        operation.responses["200"].content["application/json"].schema.$ref,
      );

      expect(request.required).toEqual(["title"]);
      expect(request.additionalProperties).toBeUndefined();
      expect(response.required).toEqual(["pinned", "title"]);
    },
  );
});

describe("a Zod v3 transformation without an output type", () => {
  // `zod-openapi` can't tell what a bare `.transform()` produces, so it can't
  // convert the schema as output.
  const Pet = z3.object({
    age: z3.string().transform(Number),
    name: z3.string(),
  });

  it("documents a response as what it accepts", async () => {
    const app = new Hono().get(
      "/pets",
      describeRoute({ responses: json(Pet) }),
      (c) => c.json(Pet.parse({ age: "3", name: "Rex" })),
    );

    const { response } = await operationOf(app, "/pets", "get");
    expect(response).toEqual({
      properties: { age: { type: "string" }, name: { type: "string" } },
      required: ["age", "name"],
      type: "object",
    });
  });

  it("documents a response header as what it accepts", async () => {
    const app = new Hono().get(
      "/pets",
      describeRoute({
        responses: {
          200: {
            description: "OK",
            headers: {
              "X-Total-Count": {
                schema: resolver(z3.string().transform(Number)),
              },
            },
          },
        },
      }),
      (c) => c.json([]),
    );

    const specs = await generateSpecs(app);
    expect(specs.paths["/pets"]?.get?.responses?.["200"]).toEqual({
      description: "OK",
      headers: { "X-Total-Count": { schema: { type: "string" } } },
    });
  });

  it("documents a webhook's request body as what it accepts", async () => {
    const specs = await generateSpecs(new Hono(), {
      documentation: {
        webhooks: {
          "pet.adopted": {
            post: {
              requestBody: {
                content: { "application/json": { schema: resolver(Pet) } },
              },
            },
          },
        },
      },
    });

    expect(specs.webhooks?.["pet.adopted"]).toEqual({
      post: {
        requestBody: {
          content: {
            "application/json": {
              schema: {
                properties: {
                  age: { type: "string" },
                  name: { type: "string" },
                },
                required: ["age", "name"],
                type: "object",
              },
            },
          },
        },
      },
    });
  });

  it("keeps what every other field produces", async () => {
    const Pet = z3.object({
      age: z3.string().pipe(z3.coerce.number()),
      name: z3.string().transform((value) => value.trim()),
      pinned: z3.boolean().default(false),
    });
    const app = new Hono().get(
      "/pets",
      describeRoute({ responses: json(Pet) }),
      (c) => c.json(Pet.parse({ age: "3", name: " Rex " })),
    );

    const response = await app.request("/pets");
    expect(await response.json()).toEqual({
      age: 3,
      name: "Rex",
      pinned: false,
    });

    const { response: responseSchema } = await operationOf(app, "/pets", "get");
    expect(responseSchema).toEqual({
      properties: {
        age: { type: "number" },
        name: { type: "string" },
        pinned: { default: false, type: "boolean" },
      },
      required: ["age", "name", "pinned"],
      type: "object",
    });
  });

  const trimmed = () => z3.string().transform((value) => value.trim());

  const placements = {
    "a discriminated union": {
      field: z3.discriminatedUnion("kind", [
        z3.object({ kind: z3.literal("cat"), name: trimmed() }),
        z3.object({ kind: z3.literal("dog"), name: z3.string() }),
      ]),
      property: {
        oneOf: [
          {
            properties: {
              kind: { const: "cat", type: "string" },
              name: { type: "string" },
            },
            required: ["kind", "name"],
            type: "object",
          },
          {
            properties: {
              kind: { const: "dog", type: "string" },
              name: { type: "string" },
            },
            required: ["kind", "name"],
            type: "object",
          },
        ],
      },
    },
    "a nested object": {
      field: z3.object({ name: trimmed() }),
      property: {
        properties: { name: { type: "string" } },
        required: ["name"],
        type: "object",
      },
    },
    "a nullable field": {
      field: trimmed().nullable(),
      property: { type: ["string", "null"] },
    },
    "a pipeline": {
      field: z3.string().pipe(trimmed()),
      property: { type: "string" },
    },
    "a record": {
      field: z3.record(trimmed()),
      property: { additionalProperties: { type: "string" }, type: "object" },
    },
    "a union": {
      field: z3.union([trimmed(), z3.number()]),
      property: { anyOf: [{ type: "string" }, { type: "number" }] },
    },
    "an array": {
      field: z3.array(trimmed()),
      property: { items: { type: "string" }, type: "array" },
    },
    "an optional field": {
      field: trimmed().optional(),
      property: { type: "string" },
      required: ["pinned"],
    },
  };

  it.each(Object.entries(placements))(
    "keeps what the other fields produce when it sits in %s",
    async (_, { field, property, required = ["pinned", "value"] }) => {
      const Pet = z3.object({
        pinned: z3.boolean().default(false),
        value: field,
      });
      const app = new Hono().get(
        "/pets",
        describeRoute({ responses: json(Pet) }),
        (c) => c.json({}),
      );

      const { response } = await operationOf(app, "/pets", "get");
      expect(response).toEqual({
        properties: {
          pinned: { default: false, type: "boolean" },
          value: property,
        },
        required,
        type: "object",
      });
    },
  );

  it("documents the root transformation as the schema it transforms", async () => {
    const Pet = z3
      .object({ name: z3.string(), pinned: z3.boolean().default(false) })
      .transform(({ name, pinned }) => ({ name: name.trim(), pinned }));
    const app = new Hono().get(
      "/pets",
      describeRoute({ responses: json(Pet) }),
      (c) => c.json(Pet.parse({ name: " Rex " })),
    );

    const { response } = await operationOf(app, "/pets", "get");
    expect(response).toEqual({
      properties: {
        name: { type: "string" },
        pinned: { default: false, type: "boolean" },
      },
      required: ["name", "pinned"],
      type: "object",
    });
  });

  it("keeps what the other fields of a named schema produce", async () => {
    const Owner = z3
      .object({ name: trimmed(), pinned: z3.boolean().default(false) })
      .openapi({ ref: "Owner" });
    const Pet = Owner.extend({ age: z3.number() });
    const app = new Hono().get(
      "/pets",
      describeRoute({ responses: json(z3.object({ owner: Owner, pet: Pet })) }),
      (c) => c.json({}),
    );

    const specs = await generateSpecs(app);
    const operation = specs.paths["/pets"]?.get as {
      responses: Record<
        string,
        { content: Record<string, { schema: Schema }> }
      >;
    };
    expect(operation.responses["200"]?.content["application/json"]).toEqual({
      schema: {
        properties: {
          owner: { $ref: "#/components/schemas/Owner" },
          pet: {
            allOf: [{ $ref: "#/components/schemas/Owner" }],
            properties: { age: { type: "number" } },
            required: ["age"],
          },
        },
        required: ["owner", "pet"],
        type: "object",
      },
    });
    expect(specs.components?.schemas?.Owner).toEqual({
      properties: {
        name: { type: "string" },
        pinned: { default: false, type: "boolean" },
      },
      required: ["name", "pinned"],
      type: "object",
    });
  });

  it("keeps what the other fields of a component the resolver passes produce", async () => {
    const Owner = z3.object({
      name: trimmed(),
      pinned: z3.boolean().default(false),
    });
    const app = new Hono().get(
      "/pets",
      describeRoute({
        responses: json(z3.object({ owner: Owner }), {
          options: { components: { Owner } },
        }),
      }),
      (c) => c.json({}),
    );

    const specs = await generateSpecs(app);
    const { response } = await operationOf(app, "/pets", "get");
    expect(response).toEqual({
      properties: { owner: { $ref: "#/components/schemas/Owner" } },
      required: ["owner"],
      type: "object",
    });
    expect(specs.components?.schemas?.Owner).toEqual({
      properties: {
        name: { type: "string" },
        pinned: { default: false, type: "boolean" },
      },
      required: ["name", "pinned"],
      type: "object",
    });
  });

  it("keeps what the other fields of a recursive schema produce", async () => {
    const Category: z3.ZodType = z3
      .object({
        name: trimmed(),
        pinned: z3.boolean().default(false),
        subcategories: z3.array(z3.lazy(() => Category)),
      })
      .openapi({ ref: "Category" });
    const app = new Hono().get(
      "/categories",
      describeRoute({ responses: json(Category) }),
      (c) => c.json({}),
    );

    const specs = await generateSpecs(app);
    expect(specs.components?.schemas?.Category).toEqual({
      properties: {
        name: { type: "string" },
        pinned: { default: false, type: "boolean" },
        subcategories: {
          items: { $ref: "#/components/schemas/Category" },
          type: "array",
        },
      },
      required: ["name", "pinned", "subcategories"],
      type: "object",
    });
  });

  it("keeps what the other fields of a schema built in a `z.lazy()` produce", async () => {
    const Item = z3
      .lazy(() =>
        z3.object({ name: trimmed(), pinned: z3.boolean().default(false) }),
      )
      .openapi({ ref: "Item" });
    const app = new Hono().get(
      "/items",
      describeRoute({ responses: json(Item) }),
      (c) => c.json({}),
    );

    const specs = await generateSpecs(app);
    expect(specs.components?.schemas?.Item).toEqual({
      properties: {
        name: { type: "string" },
        pinned: { default: false, type: "boolean" },
      },
      required: ["name", "pinned"],
      type: "object",
    });
  });

  it("keeps what the other fields of a recursive schema built in a `z.lazy()` produce", async () => {
    const Item: z3.ZodType = z3
      .lazy(() =>
        z3.object({
          children: z3.array(Item),
          name: trimmed(),
          pinned: z3.boolean().default(false),
        }),
      )
      .openapi({ ref: "Item" });
    const app = new Hono().get(
      "/items",
      describeRoute({ responses: json(Item) }),
      (c) => c.json({}),
    );

    const specs = await generateSpecs(app);
    expect(specs.components?.schemas?.Item).toEqual({
      properties: {
        children: {
          items: { $ref: "#/components/schemas/Item" },
          type: "array",
        },
        name: { type: "string" },
        pinned: { default: false, type: "boolean" },
      },
      required: ["children", "name", "pinned"],
      type: "object",
    });
  });

  it("keeps what the other fields of a `z.late.object()` produce", async () => {
    const Item = z3.late
      .object(() => ({ name: trimmed(), pinned: z3.boolean().default(false) }))
      .openapi({ ref: "Item" });
    const app = new Hono().get(
      "/items",
      describeRoute({ responses: json(Item) }),
      (c) => c.json({}),
    );

    const specs = await generateSpecs(app);
    expect(specs.components?.schemas?.Item).toEqual({
      properties: {
        name: { type: "string" },
        pinned: { default: false, type: "boolean" },
      },
      required: ["name", "pinned"],
      type: "object",
    });
  });

  it("keeps what the other fields of a recursive `z.late.object()` produce", async () => {
    const Item: z3.ZodType = z3.late
      .object(() => ({
        children: z3.array(Item),
        name: trimmed(),
        pinned: z3.boolean().default(false),
      }))
      .openapi({ ref: "Item" });
    const app = new Hono().get(
      "/items",
      describeRoute({ responses: json(Item) }),
      (c) => c.json({}),
    );

    const specs = await generateSpecs(app);
    expect(specs.components?.schemas?.Item).toEqual({
      properties: {
        children: {
          items: { $ref: "#/components/schemas/Item" },
          type: "array",
        },
        name: { type: "string" },
        pinned: { default: false, type: "boolean" },
      },
      required: ["children", "name", "pinned"],
      type: "object",
    });
  });

  it("keeps the input form when the resolver asks for it", async () => {
    const Pet = z3.object({
      name: trimmed(),
      pinned: z3.boolean().default(false),
    });
    const app = new Hono().get(
      "/pets",
      describeRoute({
        responses: json(Pet, { options: { schemaType: "input" } }),
      }),
      (c) => c.json(Pet.parse({ name: " Rex " })),
    );

    const { response } = await operationOf(app, "/pets", "get");
    expect(response?.required).toEqual(["name"]);
  });

  it("still fails when the resolver asks for the output form", async () => {
    const app = new Hono().get(
      "/pets",
      describeRoute({ responses: json(Pet) }),
      (c) => c.json(Pet.parse({ age: "3", name: "Rex" })),
    );
    await generateSpecs(app);

    // Documenting `Pet` above must leave the schema as it was, so asking for
    // its output form still fails.
    const outputApp = new Hono().get(
      "/pets",
      describeRoute({
        responses: json(Pet, { options: { schemaType: "output" } }),
      }),
      (c) => c.json(Pet.parse({ age: "3", name: "Rex" })),
    );

    await expect(generateSpecs(outputApp)).rejects.toThrow(
      "Failed to determine a type for ZodEffects - transform",
    );
  });
});

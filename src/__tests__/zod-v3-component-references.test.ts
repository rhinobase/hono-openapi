import { Hono } from "hono";
import { expect, it } from "vitest";
import z from "zod";
import "zod-openapi/extend";
import { generateSpecs } from "../handler.js";
import { describeRoute, resolver, validator } from "../middlewares.js";

it("keeps every query parameter when a Zod 3 name contains a literal ~1", async () => {
  const Filter = z
    .object({ search: z.string(), limit: z.number() })
    .openapi({ ref: "filters/~1Query" });
  const app = new Hono().get("/pets", validator("query", Filter), (c) =>
    c.json([]),
  );
  const doc = await generateSpecs(app);
  expect(doc.paths["/pets"]?.get?.parameters).toEqual([
    { in: "query", name: "search", required: true, schema: { type: "string" } },
    { in: "query", name: "limit", required: true, schema: { type: "number" } },
  ]);
});

it("keeps an escaped named Zod 3 body optional when it accepts no body", async () => {
  const Body = z
    .object({ name: z.string().optional() })
    .openapi({ ref: "bodies/~1Body" });
  const app = new Hono().post("/pets", validator("json", Body), (c) =>
    c.json(c.req.valid("json")),
  );
  const response = await app.request("/pets", { method: "POST" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({});
  const doc = await generateSpecs(app);
  expect(doc.paths["/pets"]?.post?.requestBody).toMatchObject({
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/bodies~1~01Body" },
      },
    },
  });
  expect(doc.paths["/pets"]?.post?.requestBody).not.toHaveProperty("required");
  expect(doc.components?.schemas?.["bodies/~1Body"]).toBeDefined();
});

it("keeps escaped Zod 3 input and transformed output references distinct", async () => {
  const Pet = z
    .object({
      name: z.string().transform((value) => value.trim()),
      pinned: z.boolean().default(false),
    })
    .openapi({ ref: "pets/~1Pet" });
  const app = new Hono().post(
    "/pets",
    validator("json", Pet),
    describeRoute({
      responses: {
        200: {
          description: "OK",
          content: { "application/json": { schema: resolver(Pet) } },
        },
      },
    }),
    (c) => c.json(c.req.valid("json")),
  );
  const response = await app.request("/pets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: " Milo " }),
  });
  expect(await response.json()).toEqual({ name: "Milo", pinned: false });
  const doc = await generateSpecs(app);
  expect(doc.paths["/pets"]?.post?.requestBody).toHaveProperty(
    ["content", "application/json", "schema", "$ref"],
    "#/components/schemas/pets~1~01Pet",
  );
  expect(doc.paths["/pets"]?.post?.responses?.[200]).toHaveProperty(
    ["content", "application/json", "schema", "$ref"],
    "#/components/schemas/pets~1~01PetOutput",
  );
  expect(doc.components?.schemas?.["pets/~1PetOutput"]).toHaveProperty(
    "required",
    ["name", "pinned"],
  );
});

import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import z from "zod/v4";
import { generateSpecs } from "../handler.js";
import { describeRoute, resolver, validator } from "../middlewares.js";
import type { ResponsesWithResolver } from "../types.js";

// openapi-types' string index does not model Responses Object extensions.
const responses = (
  extensions: Record<string, unknown>,
): ResponsesWithResolver =>
  ({ 200: { description: "OK" }, ...extensions }) as ResponsesWithResolver;

describe("Responses Object extensions", () => {
  it.each(["owner", true, false, 0, null, ["a", "b"]])(
    "preserves %j as extension data",
    async (value) => {
      const app = new Hono().get(
        "/pets",
        describeRoute({ responses: responses({ "x-data": value }) }),
        (c) => c.json([]),
      );
      const doc = await generateSpecs(app);
      expect(doc.paths["/pets"]?.get?.responses?.["x-data"]).toEqual(value);
    },
  );

  it("replaces an extension instead of merging its response-like payload", async () => {
    const before = {
      description: "Before",
      content: { "application/json": { schema: { type: "number" } } },
    };
    const after = {
      description: "After",
      content: { "application/json": { schema: { type: "string" } } },
    };
    const app = new Hono().get(
      "/pets",
      describeRoute({ responses: responses({ "x-data": before }) }),
      describeRoute({ responses: responses({ "x-data": after }) }),
      (c) => c.json([]),
    );
    const doc = await generateSpecs(app);
    expect(doc.paths["/pets"]?.get?.responses?.["x-data"]).toEqual(after);
    expect(before.description).toBe("Before");
  });

  it("keeps the normal response when only extensions are described", async () => {
    const app = new Hono().get(
      "/pets",
      describeRoute({
        responses: { "x-owner": "pets" } as unknown as ResponsesWithResolver,
      }),
      (c) => c.json([]),
    );
    const doc = await generateSpecs(app);
    expect(doc.paths["/pets"]?.get?.responses).toEqual({
      200: { description: "Successful response" },
      "x-owner": "pets",
    });
  });

  it("resolves response components whose names start with x-", async () => {
    const app = new Hono().get(
      "/pets",
      describeRoute({
        responses: { 200: { $ref: "#/components/responses/x-pets" } },
      }),
      (c) => c.json([]),
    );
    const doc = await generateSpecs(app, {
      documentation: {
        components: {
          responses: {
            "x-pets": {
              description: "Pets",
              content: { "application/json": { schema: resolver(z.string()) } },
            },
          },
        },
      },
    });
    expect(doc.components?.responses?.["x-pets"]).toEqual({
      description: "Pets",
      content: { "application/json": { schema: { type: "string" } } },
    });
  });

  it("preserves webhook response extensions alongside converted responses", async () => {
    const doc = await generateSpecs(new Hono(), {
      documentation: {
        webhooks: {
          event: { post: { responses: responses({ "x-owner": "receiver" }) } },
        },
      },
    });
    expect(doc.webhooks?.event).toHaveProperty(
      ["post", "responses", "x-owner"],
      "receiver",
    );
  });
});

it("keeps literal extension references when request and response components split", async () => {
  const Pet = z
    .object({ name: z.string(), pinned: z.boolean().default(false) })
    .meta({ id: "Pet" });
  const literal = { schema: { $ref: "#/components/schemas/Pet" } };
  const app = new Hono().post(
    "/pets",
    validator("json", Pet),
    describeRoute({
      responses: {
        200: {
          description: "OK",
          content: { "application/json": { schema: resolver(Pet) } },
        },
        "x-literal": literal,
      },
    } as unknown as Parameters<typeof describeRoute>[0]),
    (c) => c.json({}),
  );
  const doc = await generateSpecs(app);
  expect(doc.paths["/pets"]?.post?.responses?.["x-literal"]).toEqual(literal);
  expect(doc.paths["/pets"]?.post?.responses?.[200]).toHaveProperty(
    ["content", "application/json", "schema", "$ref"],
    "#/components/schemas/PetOutput",
  );
});

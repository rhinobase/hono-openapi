import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import z from "zod/v4";
import { generateSpecs } from "../handler.js";
import { describeRoute, resolver } from "../middlewares.js";

const OwnerMissing = z
  .object({ code: z.literal("owner_missing") })
  .meta({ id: "OwnerMissing" });
const InvalidPet = z
  .object({ errors: z.array(z.string()) })
  .meta({ id: "InvalidPet" });
const Conflict = z
  .object({ code: z.literal("conflict") })
  .meta({ id: "Conflict" });

const json = (description: string, schema: z.ZodType) => ({
  content: { "application/json": { schema: resolver(schema) } },
  description,
});

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const requireOwner = describeRoute({
  responses: {
    400: json("No owner given", OwnerMissing),
    401: { description: "Unauthorized" },
  },
});

const responsesOf = async (app: Hono, path = "/pets") => {
  const { paths } = await generateSpecs(app);

  return paths[path]?.post?.responses;
};

describe("responses two specs describe for the same status", () => {
  it("documents both bodies when a route describes a middleware's status", async () => {
    const app = new Hono().post(
      "/pets",
      requireOwner,
      describeRoute({ responses: { 400: json("Invalid pet", InvalidPet) } }),
      (c) => c.json({}, 201),
    );

    expect(await responsesOf(app)).toEqual({
      400: {
        content: {
          "application/json": {
            schema: { anyOf: [ref("OwnerMissing"), ref("InvalidPet")] },
          },
        },
        description: "No owner given\n\nInvalid pet",
      },
      401: { description: "Unauthorized" },
    });
  });

  it("documents both bodies when the middleware is used for a path", async () => {
    const app = new Hono();
    app.use("/pets/*", requireOwner);
    app.post(
      "/pets",
      describeRoute({ responses: { 400: json("Invalid pet", InvalidPet) } }),
      (c) => c.json({}, 201),
    );

    expect((await responsesOf(app))?.[400]).toEqual({
      content: {
        "application/json": {
          schema: { anyOf: [ref("OwnerMissing"), ref("InvalidPet")] },
        },
      },
      description: "No owner given\n\nInvalid pet",
    });
  });

  it("lists every body once, without nesting, when more specs describe the status", async () => {
    const preventConflicts = describeRoute({
      responses: { 400: json("Conflict", Conflict) },
    });
    const app = new Hono().post(
      "/pets",
      requireOwner,
      preventConflicts,
      requireOwner,
      describeRoute({ responses: { 400: json("Invalid pet", InvalidPet) } }),
      (c) => c.json({}, 201),
    );

    expect((await responsesOf(app))?.[400]).toEqual({
      content: {
        "application/json": {
          schema: {
            anyOf: [ref("OwnerMissing"), ref("Conflict"), ref("InvalidPet")],
          },
        },
      },
      description: "No owner given\n\nConflict\n\nInvalid pet",
    });
  });

  it("keeps a body both describe once", async () => {
    const app = new Hono().post(
      "/pets",
      requireOwner,
      describeRoute({
        responses: { 400: json("No owner given", OwnerMissing) },
      }),
      (c) => c.json({}, 201),
    );

    expect((await responsesOf(app))?.[400]).toEqual({
      content: { "application/json": { schema: ref("OwnerMissing") } },
      description: "No owner given",
    });
  });

  it("keeps each media type and header either describes", async () => {
    const app = new Hono().post(
      "/pets",
      describeRoute({
        responses: {
          400: {
            content: { "text/plain": { schema: { type: "string" } } },
            description: "Bad request",
            headers: { "X-Request-Id": { schema: { type: "string" } } },
          },
        },
      }),
      describeRoute({
        responses: {
          400: {
            ...json("Bad request", InvalidPet),
            headers: { "Retry-After": { schema: { type: "integer" } } },
          },
        },
      }),
      (c) => c.json({}, 201),
    );

    expect((await responsesOf(app))?.[400]).toEqual({
      content: {
        "application/json": { schema: ref("InvalidPet") },
        "text/plain": { schema: { type: "string" } },
      },
      description: "Bad request",
      headers: {
        "Retry-After": { schema: { type: "integer" } },
        "X-Request-Id": { schema: { type: "string" } },
      },
    });
  });

  it("lets a referenced response replace an earlier one, as it can't be combined", async () => {
    const app = new Hono().post(
      "/pets",
      requireOwner,
      describeRoute({
        responses: { 400: { $ref: "#/components/responses/BadRequest" } },
      }),
      (c) => c.json({}, 201),
    );

    expect((await responsesOf(app))?.[400]).toEqual({
      $ref: "#/components/responses/BadRequest",
    });
  });
});

describe("responses `defaultOptions` describes", () => {
  const jsonResponse = (schema: z.ZodType) => ({
    content: { "application/json": { schema: resolver(schema) } },
    description: "OK",
  });

  const defaultOptions = {
    GET: { responses: { 200: jsonResponse(z.object({})) } },
  };

  const responseOf = async (app: Hono) => {
    const { paths } = await generateSpecs(app, { defaultOptions });

    return paths["/health"]?.get?.responses?.[200];
  };

  it("lets a route's response replace a default one", async () => {
    const app = new Hono().get(
      "/health",
      describeRoute({ responses: { 200: jsonResponse(z.string()) } }),
      (c) => c.json("ok"),
    );

    expect(await responseOf(app)).toEqual({
      content: { "application/json": { schema: { type: "string" } } },
      description: "OK",
    });
  });

  it("lets a route's response replace a default one behind a middleware that describes no responses", async () => {
    const app = new Hono().get(
      "/health",
      describeRoute({ tags: ["health"] }),
      describeRoute({ responses: { 200: jsonResponse(z.string()) } }),
      (c) => c.json("ok"),
    );

    expect(await responseOf(app)).toEqual({
      content: { "application/json": { schema: { type: "string" } } },
      description: "OK",
    });
  });

  it("keeps a default response for a status nothing else describes", async () => {
    const app = new Hono().get(
      "/health",
      describeRoute({ tags: ["health"] }),
      (c) => c.json({}),
    );

    expect(await responseOf(app)).toEqual({
      content: {
        "application/json": {
          schema: {
            additionalProperties: false,
            properties: {},
            type: "object",
          },
        },
      },
      description: "OK",
    });
  });

  it("still combines a middleware's and a route's response over a default one", async () => {
    const app = new Hono().get(
      "/health",
      describeRoute({ responses: { 200: jsonResponse(z.number()) } }),
      describeRoute({ responses: { 200: jsonResponse(z.string()) } }),
      (c) => c.json("ok"),
    );

    expect(await responseOf(app)).toEqual({
      content: {
        "application/json": {
          schema: { anyOf: [{ type: "number" }, { type: "string" }] },
        },
      },
      description: "OK",
    });
  });
});

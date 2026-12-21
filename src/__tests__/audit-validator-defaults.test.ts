import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import z from "zod/v4";
import { generateSpecs } from "../handler.js";
import { describeRoute, resolver, validator } from "../middlewares.js";

const defaultOptions = {
  POST: {
    responses: {
      400: { description: "Fallback" },
      503: { description: "Unavailable" },
    },
  },
};
const schema = z.object({ name: z.string() });
const Problem = z.object({ message: z.string() }).meta({ id: "Problem" });

describe("validator errors over default response fallbacks", () => {
  it.each([false, true])(
    "documents the hook response with tags-first=%s",
    async (tagsFirst) => {
      const error = {
        description: "Custom hook",
        content: {
          "application/problem+json": {
            schema: resolver(Problem),
          },
        },
      };
      const check = validator(
        "json",
        schema,
        (result, c) => {
          if (!result.success)
            return c.json({ message: "Invalid" }, 400, {
              "Content-Type": "application/problem+json",
            });
        },
        { validationErrorResponse: error },
      );
      const tags = describeRoute({ tags: ["pets"] });
      const app = new Hono().post(
        "/pets",
        ...(tagsFirst ? [tags, check] : [check, tags]),
        (c) => c.json({}),
      );
      const response = await app.request("/pets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message: "Invalid" });
      const doc = await generateSpecs(app, { defaultOptions });
      expect(doc.paths["/pets"]?.post?.responses?.[400]).toMatchObject({
        description: "Custom hook",
        content: {
          "application/problem+json": {
            schema: { $ref: "#/components/schemas/Problem" },
          },
        },
      });
      expect(doc.components?.schemas?.Problem).toBeDefined();
      expect(doc.paths["/pets"]?.post?.responses?.[503]).toEqual({
        description: "Unavailable",
      });
    },
  );

  it("suppresses a default 400 when the hook returns another status", async () => {
    const app = new Hono().post(
      "/pets",
      validator(
        "json",
        schema,
        (result, c) => {
          if (!result.success) return c.text("Invalid", 422);
        },
        { validationErrorResponse: false },
      ),
      (c) => c.json({}),
    );
    const doc = await generateSpecs(app, { defaultOptions });
    expect(doc.paths["/pets"]?.post?.responses?.[400]).toBeUndefined();
    expect(doc.paths["/pets"]?.post?.responses?.[503]).toBeDefined();
  });

  it.each([false, true])(
    "preserves an explicitly described 400 with description-first=%s",
    async (first) => {
      const described = describeRoute({
        responses: { 400: { description: "Explicit" } },
      });
      const check = validator("json", schema, undefined, {
        validationErrorResponse: false,
      });
      const app = new Hono().post(
        "/pets",
        ...(first ? [described, check] : [check, described]),
        (c) => c.json({}),
      );
      const doc = await generateSpecs(app, { defaultOptions });
      expect(doc.paths["/pets"]?.post?.responses?.[400]).toEqual({
        description: "Explicit",
      });
    },
  );

  it("keeps a default 400 when the validator supplies no override", async () => {
    const app = new Hono().post("/pets", validator("json", schema), (c) =>
      c.json({}),
    );
    const doc = await generateSpecs(app, { defaultOptions });
    expect(doc.paths["/pets"]?.post?.responses?.[400]).toEqual({
      description: "Fallback",
    });
    expect(defaultOptions.POST.responses[400]).toEqual({
      description: "Fallback",
    });
  });
});

it("keeps a valid response map when suppressing its only default response", async () => {
  const app = new Hono().post(
    "/pets",
    validator("json", schema, undefined, { validationErrorResponse: false }),
    (c) => c.json({}),
  );
  const doc = await generateSpecs(app, {
    defaultOptions: {
      POST: { responses: { 400: { description: "Fallback" } } },
    },
  });
  expect(doc.paths["/pets"]?.post?.responses).toEqual({
    200: { description: "Successful response" },
  });
});

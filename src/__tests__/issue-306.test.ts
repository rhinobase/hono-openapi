import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import z from "zod";
import "zod-openapi/extend";
import { generateSpecs } from "../handler.js";
import { describeRoute, resolver, validator } from "../middlewares.js";

const note = () => z.object({ title: z.string() }).openapi({ ref: "Note" });
const draft = z.object({ body: z.string() }).openapi({ ref: "Note" });

const routes = () =>
  new Hono()
    .post("/notes", validator("json", note()), (c) => c.json({}))
    .post("/drafts", validator("json", draft), (c) => c.json({}));

describe("schemas with the same component name", () => {
  it("reports conflicting request schemas instead of silently replacing one", async () => {
    await expect(generateSpecs(routes())).rejects.toThrow(/conflicting.*Note/i);
  });

  it("reports the public name for conflicting response schemas", async () => {
    const response = (schema: z.ZodType) =>
      describeRoute({
        responses: {
          200: {
            description: "OK",
            content: { "application/json": { schema: resolver(schema) } },
          },
        },
      });
    const app = new Hono()
      .get("/notes", response(note()), (c) => c.json({}))
      .get("/drafts", response(draft), (c) => c.json({}));

    await expect(generateSpecs(app)).rejects.toThrow(
      'Conflicting definitions for schema "Note"',
    );
  });

  it("shares equivalent schemas from separate routes", async () => {
    const app = new Hono()
      .post("/notes", validator("json", note()), (c) => c.json({}))
      .post("/copies", validator("json", note()), (c) => c.json({}));

    expect((await generateSpecs(app)).components?.schemas?.Note).toMatchObject({
      required: ["title"],
    });
  });

  it("keeps the visible schema when a hidden route reuses its name", async () => {
    const app = new Hono()
      .post("/notes", validator("json", note()), (c) => c.json({}))
      .post(
        "/drafts",
        describeRoute({ hide: true }),
        validator("json", draft),
        (c) => c.json({}),
      );

    expect((await generateSpecs(app)).components?.schemas?.Note).toMatchObject({
      required: ["title"],
    });
  });

  it("respects an explicit schema override", async () => {
    const specs = await generateSpecs(routes(), {
      documentation: { components: { schemas: { Note: { type: "string" } } } },
    });
    expect(specs.components?.schemas?.Note).toEqual({ type: "string" });
  });
});

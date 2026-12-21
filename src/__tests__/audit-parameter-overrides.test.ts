import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import z from "zod/v4";
import { generateSpecs } from "../handler.js";
import { describeRoute, validator } from "../middlewares.js";

const PathSchema = z.object({ id: z.string().optional() }).meta({ id: "Id" });

describe("published parameter overrides", () => {
  it.each(["Filter", "pets/Filter", "Pet~1Filter"])(
    "sorts the published definition of %s",
    async (name) => {
      const app = new Hono().get(
        "/pets",
        validator("query", z.object({ a: z.string() }).meta({ id: name })),
        describeRoute({
          parameters: [{ in: "query", name: "m", schema: { type: "string" } }],
        }),
        (c) => c.json([]),
      );
      const documentation = {
        components: {
          parameters: {
            [name]: {
              in: "query",
              name: "z",
              schema: { type: "string" },
            } as const,
          },
        },
      };
      const original = structuredClone(documentation);
      const doc = await generateSpecs(app, {
        sortParameters: true,
        documentation,
      });
      expect(
        doc.paths["/pets"]?.get?.parameters?.map((parameter) =>
          "name" in parameter ? parameter.name : "$ref",
        ),
      ).toEqual(["m", "$ref"]);
      expect(doc.components?.parameters?.[name]).toEqual(
        documentation.components.parameters[name],
      );
      expect(documentation).toEqual(original);
    },
  );

  it.each(["/pets/:id", "/pets/:id?"])(
    "adds the path parameter missing after a location override on %s",
    async (path) => {
      const app = new Hono().get(path, validator("param", PathSchema), (c) =>
        c.json({}),
      );
      const documentation = {
        components: {
          parameters: {
            Id: {
              in: "query",
              name: "filter",
              required: false,
              schema: { type: "string" },
            } as const,
          },
        },
      };
      const original = structuredClone(documentation);
      const doc = await generateSpecs(app, { documentation });
      expect(doc.paths["/pets/{id}"]?.get?.parameters).toContainEqual({
        in: "path",
        name: "id",
        required: true,
        schema: { type: "string" },
      });
      expect(doc.components?.parameters?.Id).toEqual(
        documentation.components.parameters.Id,
      );
      expect(documentation).toEqual(original);
    },
  );
});

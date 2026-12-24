import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import z from "zod";
import { generateSpecs } from "../handler.js";
import { describeRoute, resolver, validator } from "../middlewares.js";
import "zod-openapi/extend";

describe("path parameters", () => {
  it("should not leak path parameters from one route to another", async () => {
    // Route WITHOUT path parameters, registered FIRST
    // Route WITH path parameters, registered SECOND
    // The path parameters from the second route should NOT leak to the first
    const app = new Hono()
      .get(
        "/foo",
        describeRoute({
          description: "Route without path params",
          responses: { 200: { description: "OK" } },
        }),
        async (c) => c.json({ ok: true }),
      )
      .get(
        "/bar/:name",
        describeRoute({
          description: "Route with path params",
          responses: { 200: { description: "OK" } },
        }),
        async (c) => c.json({ name: c.req.param("name") }),
      );

    const specs = await generateSpecs(app);

    // /foo should NOT have any path parameters
    const fooParams = specs.paths["/foo"]?.get?.parameters ?? [];
    const fooPathParams = fooParams.filter(
      (p: { in?: string }) => p.in === "path",
    );
    expect(fooPathParams).toEqual([]);

    // /bar/{name} SHOULD have the name path parameter
    const barParams = specs.paths["/bar/{name}"]?.get?.parameters ?? [];
    const barPathParams = barParams.filter(
      (p: { in?: string }) => p.in === "path",
    );
    expect(barPathParams).toHaveLength(1);
    expect(barPathParams[0]).toMatchObject({ in: "path", name: "name" });
  });

  it("should not leak path parameters when using .use() middleware with validator", async () => {
    // This reproduces a bug where path parameters from routes with :name
    // leak to ALL routes when a .use() middleware with validator is present.
    // See: https://github.com/rhinobase/hono-openapi/issues/XXX
    const app = new Hono()
      .use(validator("query", z.object({ q: z.string().optional() })))
      .get(
        "/foo",
        describeRoute({
          description: "Route without path params",
          responses: { 200: { description: "OK" } },
        }),
        async (c) => c.json({ ok: true }),
      )
      .get(
        "/bar/:name",
        describeRoute({
          description: "Route with path params",
          responses: { 200: { description: "OK" } },
        }),
        async (c) => c.json({ name: c.req.param("name") }),
      );

    const specs = await generateSpecs(app);

    // /foo should only have the query parameter, NOT any path parameters
    const fooParams = specs.paths["/foo"]?.get?.parameters ?? [];
    const fooPathParams = fooParams.filter(
      (p: { in?: string }) => p.in === "path",
    );
    expect(fooPathParams).toEqual([]);

    // /bar/{name} SHOULD have the name path parameter
    const barParams = specs.paths["/bar/{name}"]?.get?.parameters ?? [];
    const barPathParams = barParams.filter(
      (p: { in?: string }) => p.in === "path",
    );
    expect(barPathParams).toHaveLength(1);
    expect(barPathParams[0]).toMatchObject({ in: "path", name: "name" });
  });
});

describe("path parameters with a custom regex", () => {
  it("should keep a slash inside the regex as part of the parameter", async () => {
    const app = new Hono()
      .get(
        "/files/:path{.+/.+}",
        describeRoute({ responses: { 200: { description: "OK" } } }),
        async (c) => c.json({ path: c.req.param("path") }),
      )
      .get(
        "/archive/:date{[0-9]+/[0-9]+}?",
        describeRoute({ responses: { 200: { description: "OK" } } }),
        async (c) => c.json({ date: c.req.param("date") }),
      );

    const specs = await generateSpecs(app);

    expect(Object.keys(specs.paths)).toEqual([
      "/files/{path}",
      "/archive",
      "/archive/{date}",
    ]);
    expect(specs.paths["/files/{path}"]?.get).toMatchObject({
      operationId: "getFilesByPath",
      parameters: [
        {
          name: "path",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
    });
    expect(specs.paths["/archive/{date}"]?.get?.parameters).toMatchObject([
      { name: "date", in: "path", required: true },
    ]);
  });
});

describe("path context matching", () => {
  it("should not apply describeRoute context from one router to unrelated routes with same trailing path", async () => {
    // Reproduces https://github.com/rhinobase/hono-openapi/issues/143
    // /players middleware should NOT apply to /collections/players
    const app = new Hono();

    app.route(
      "/players",
      new Hono().use(
        describeRoute({
          tags: ["Players"],
        }),
      ),
    );

    app.route(
      "/collections",
      new Hono()
        .use(
          describeRoute({
            tags: ["Player Collections"],
          }),
        )
        .get(
          "/players",
          describeRoute({
            summary: "Hello",
          }),
          async (c) => {
            return c.body("hello world");
          },
        ),
    );

    const specs = await generateSpecs(app);

    const collectionPlayers = specs.paths["/collections/players"]?.get;
    expect(collectionPlayers).toBeDefined();
    // Should only have "Player Collections" tag, NOT "Players"
    expect(collectionPlayers?.tags).toEqual(["Player Collections"]);
    expect(collectionPlayers?.tags).not.toContain("Players");
  });

  it("should correctly scope context to prefix-matched paths only", async () => {
    // Module-level middleware with describeRoute on /module should not
    // apply to /module2 even though /module2 starts with /module
    const app = new Hono();

    app.route(
      "/module",
      new Hono().use(
        describeRoute({
          tags: ["Module"],
        }),
      ),
    );

    app.route(
      "/module2",
      new Hono().get(
        "/endpoint",
        describeRoute({
          summary: "Module2 endpoint",
        }),
        async (c) => {
          return c.body("hello");
        },
      ),
    );

    const specs = await generateSpecs(app);

    const module2Endpoint = specs.paths["/module2/endpoint"]?.get;
    expect(module2Endpoint).toBeDefined();
    // /module2/endpoint should NOT get the "Module" tag from /module middleware
    expect(module2Endpoint?.tags).toBeUndefined();
  });

  it("should not leak context across sibling routers mounted with use('/') and a basePath", async () => {
    // Reproduces the exact MRE from
    // https://github.com/rhinobase/hono-openapi/issues/143
    // where the context key has no trailing wildcard (from `use("/")`).
    const module = new Hono();
    module.use("/", describeRoute({ tags: ["Module"] }));
    module.get("/1", describeRoute({ summary: "1" }), (c) => c.json({}));

    const module2 = new Hono();
    module2.use("/", describeRoute({ tags: ["Module2"] }));
    module2.get("/2", describeRoute({ summary: "2" }), (c) => c.json({}));

    const api = new Hono().basePath("/api");
    api.route("/module", module);
    api.route("/module2", module2);

    const specs = await generateSpecs(api);

    // /api/module/1 should only carry the "Module" tag
    const moduleOne = specs.paths["/api/module/1"]?.get;
    expect(moduleOne?.tags).toEqual(["Module"]);
    expect(moduleOne?.tags).not.toContain("Module2");

    // /api/module2/2 should only carry the "Module2" tag
    const moduleTwo = specs.paths["/api/module2/2"]?.get;
    expect(moduleTwo?.tags).toEqual(["Module2"]);
    expect(moduleTwo?.tags).not.toContain("Module");
  });

  it("should apply root-level use() context to every route", async () => {
    // A context registered at the app root (key "/*", i.e. empty prefix)
    // must apply to all paths.
    const app = new Hono()
      .use(describeRoute({ tags: ["Global"] }))
      .get("/foo", describeRoute({ summary: "foo" }), (c) => c.body("x"))
      .get("/bar/baz", describeRoute({ summary: "bar" }), (c) => c.body("x"));

    const specs = await generateSpecs(app);

    expect(specs.paths["/foo"]?.get?.tags).toEqual(["Global"]);
    expect(specs.paths["/bar/baz"]?.get?.tags).toEqual(["Global"]);
  });

  it("should apply context to nested sub-paths of the mounted prefix", async () => {
    // Positive case: context on /players must still reach /players and
    // deeper paths like /players/{id}.
    const app = new Hono();

    app.route(
      "/players",
      new Hono()
        .use(describeRoute({ tags: ["Players"] }))
        .get("/", describeRoute({ summary: "list" }), (c) => c.body("x"))
        .get("/:id", describeRoute({ summary: "detail" }), (c) => c.body("x")),
    );

    const specs = await generateSpecs(app);

    expect(specs.paths["/players"]?.get?.tags).toEqual(["Players"]);
    expect(specs.paths["/players/{id}"]?.get?.tags).toEqual(["Players"]);
  });
});

describe("basic", () => {
  it("operationId", async () => {
    const operationId = vi.fn(() => "hello");

    const app = new Hono().get(
      "/",
      validator("json", z.object({ message: z.string() })),
      async (c) => {
        return c.json({ message: "Hello, world!" });
      },
    );

    await generateSpecs(app, {
      defaultOptions: {
        GET: {
          operationId,
        },
      },
    });

    expect(operationId).toBeCalled();
    expect(operationId).toBeCalledTimes(1);
  });

  it("hide with a boolean value", async () => {
    const app = new Hono().get(
      "/",
      describeRoute({
        hide: true,
        description: "This is a test route",
        responses: {
          200: {
            description: "Success",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    message: z.string(),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({ message: "Hello, world!" });
      },
    );

    const specs = await generateSpecs(app);

    expect(specs).toMatchSnapshot();
  });

  it("hide with a function", async () => {
    const app = new Hono().get(
      "/",
      describeRoute({
        hide: () => true,
        description: "This is a test route",
        responses: {
          200: {
            description: "Success",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    message: z.string(),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({ message: "Hello, world!" });
      },
    );

    const specs = await generateSpecs(app);

    expect(specs).toMatchSnapshot();
  });

  it("composed handler", async () => {
    const subApp = new Hono();
    subApp.onError((err, c) => c.json({ message: err.message }, 500));
    subApp.get(
      "/",
      describeRoute({
        description: "This is sub app route",
        responses: {
          200: {
            description: "Success",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    message: z.string(),
                  }),
                ),
              },
            },
          },
          500: {
            description: "Error",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    message: z.string(),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({ message: "Hello, world!" });
      },
    );

    const app = new Hono();
    app.route("/", subApp);

    const specs = await generateSpecs(app);
    expect(specs).toMatchSnapshot();
  });
});

describe("default validation error response", () => {
  it("should include a 400 response when validator is used", async () => {
    const app = new Hono().post(
      "/",
      validator("json", z.object({ message: z.string() })),
      async (c) => {
        return c.json({ message: "Hello, world!" });
      },
    );

    const specs = await generateSpecs(app);

    const postSpec = specs.paths["/"]?.post;
    expect(postSpec?.responses?.["400"]).toBeDefined();
    expect(postSpec?.responses?.["400"]).toMatchObject({
      description: "Validation Error",
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              success: { type: "boolean", enum: [false] },
              error: { type: "array", items: {} },
              data: {},
            },
            required: ["success", "error", "data"],
          },
        },
      },
    });
  });

  it("should not include 400 when defaultValidationErrorResponse is false", async () => {
    const app = new Hono().post(
      "/",
      validator("json", z.object({ message: z.string() })),
      async (c) => {
        return c.json({ message: "Hello, world!" });
      },
    );

    const specs = await generateSpecs(app, {
      defaultValidationErrorResponse: false,
    });

    const postSpec = specs.paths["/"]?.post;
    expect(postSpec?.responses?.["400"]).toBeUndefined();
  });

  it("should allow a custom 400 response via defaultValidationErrorResponse", async () => {
    const app = new Hono().post(
      "/",
      validator("json", z.object({ message: z.string() })),
      async (c) => {
        return c.json({ message: "Hello, world!" });
      },
    );

    const customResponse = {
      description: "Custom Validation Error",
      content: {
        "application/json": {
          schema: {
            type: "object" as const,
            properties: {
              message: { type: "string" as const },
            },
          },
        },
      },
    };

    const specs = await generateSpecs(app, {
      defaultValidationErrorResponse: customResponse,
    });

    const postSpec = specs.paths["/"]?.post;
    expect(postSpec?.responses?.["400"]).toEqual(customResponse);
  });

  it("should not override user-defined 400 response in describeRoute", async () => {
    const app = new Hono().post(
      "/",
      describeRoute({
        responses: {
          200: { description: "OK" },
          400: { description: "My custom 400" },
        },
      }),
      validator("json", z.object({ message: z.string() })),
      async (c) => {
        return c.json({ message: "Hello, world!" });
      },
    );

    const specs = await generateSpecs(app);

    const postSpec = specs.paths["/"]?.post;
    // The user-defined 400 should take precedence
    expect(postSpec?.responses?.["400"]).toMatchObject({
      description: "My custom 400",
    });
  });

  it("should not include 400 for routes without validators", async () => {
    const app = new Hono().get(
      "/",
      describeRoute({
        responses: {
          200: { description: "OK" },
        },
      }),
      async (c) => {
        return c.json({ ok: true });
      },
    );

    const specs = await generateSpecs(app);

    const getSpec = specs.paths["/"]?.get;
    expect(getSpec?.responses?.["400"]).toBeUndefined();
  });

  it("should not include 400 for routes with only path params and no validator", async () => {
    const app = new Hono().get(
      "/users/:id",
      describeRoute({
        responses: {
          200: { description: "OK" },
        },
      }),
      async (c) => {
        return c.json({ id: c.req.param("id") });
      },
    );

    const specs = await generateSpecs(app);

    const getSpec = specs.paths["/users/{id}"]?.get;
    expect(getSpec).toBeDefined();
    // Auto-generated path params should NOT trigger 400
    expect(getSpec?.responses?.["400"]).toBeUndefined();
  });

  it("should not include 400 for manually documented parameters without a validator", async () => {
    const app = new Hono().get(
      "/search",
      describeRoute({
        parameters: [{ in: "query", name: "q", schema: { type: "string" } }],
        responses: { 200: { description: "OK" } },
      }),
      async (c) => c.json({ ok: true }),
    );

    const specs = await generateSpecs(app);

    // Documenting a query parameter is not the same as validating it.
    expect(specs.paths["/search"]?.get?.responses?.["400"]).toBeUndefined();
  });

  it("should not include 400 for a manually documented requestBody without a validator", async () => {
    const app = new Hono().post(
      "/upload",
      describeRoute({
        requestBody: {
          content: { "application/json": { schema: { type: "object" } } },
        },
        responses: { 200: { description: "OK" } },
      }),
      async (c) => c.json({ ok: true }),
    );

    const specs = await generateSpecs(app);

    expect(specs.paths["/upload"]?.post?.responses?.["400"]).toBeUndefined();
  });

  it("should include 400 for a param validator", async () => {
    const app = new Hono().get(
      "/users/:id",
      validator("param", z.object({ id: z.string() })),
      async (c) => c.json({ id: c.req.param("id") }),
    );

    const specs = await generateSpecs(app);

    expect(specs.paths["/users/{id}"]?.get?.responses?.["400"]).toBeDefined();
  });

  it("should not leak the internal validation marker into the emitted spec", async () => {
    const app = new Hono().post(
      "/",
      describeRoute({ responses: { 200: { description: "OK" } } }),
      validator("json", z.object({ message: z.string() })),
      async (c) => c.json({ message: "Hello, world!" }),
    );

    const specs = await generateSpecs(app);

    const op = specs.paths["/"]?.post;
    expect(op?.responses?.["400"]).toBeDefined();
    // The marker must be stripped before emitting the spec.
    expect(JSON.stringify(op)).not.toContain("HonoOpenAPIValidator");
  });

  it("should give each validator route its own 400 object (no shared reference)", async () => {
    const app = new Hono()
      .post("/a", validator("json", z.object({ a: z.string() })), (c) =>
        c.json({ ok: true }),
      )
      .post("/b", validator("json", z.object({ b: z.string() })), (c) =>
        c.json({ ok: true }),
      );

    const specs = await generateSpecs(app);

    const a = specs.paths["/a"]?.post?.responses?.["400"];
    const b = specs.paths["/b"]?.post?.responses?.["400"];
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    // Distinct object identities — mutating one must not affect the other.
    expect(a).not.toBe(b);
  });

  it("should accept a $ref object as the custom validation error response", async () => {
    const app = new Hono().post(
      "/",
      validator("json", z.object({ a: z.string() })),
      (c) => c.json({ ok: true }),
    );

    const ref = { $ref: "#/components/responses/ValidationError" };
    const specs = await generateSpecs(app, {
      // @ts-expect-error a ReferenceObject is a valid ResponseObject slot
      defaultValidationErrorResponse: ref,
    });

    expect(specs.paths["/"]?.post?.responses?.["400"]).toEqual(ref);
  });
});

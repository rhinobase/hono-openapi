import { describe, expectTypeOf, it } from "vitest";
import z from "zod/v4";
import { resolver } from "../middlewares.js";
import type { DescribeRouteOptions, GenerateSpecOptions } from "../types.js";

describe("describeRoute's shorthand types", () => {
  it("take a `resolver()` as `json` and `query`", () => {
    const options: DescribeRouteOptions = {
      json: resolver(z.object({ name: z.string() })),
      query: resolver(z.object({ search: z.string() })),
    };

    expectTypeOf(options).toEqualTypeOf<DescribeRouteOptions>();
  });

  it("reject a plain JSON schema", () => {
    const options: DescribeRouteOptions = {
      // @ts-expect-error `json` takes a `resolver()`, not a plain schema
      json: { type: "object" },
    };

    expectTypeOf(options).toEqualTypeOf<DescribeRouteOptions>();
  });

  it("aren't taken by `defaultOptions`", () => {
    const options: Partial<GenerateSpecOptions> = {
      defaultOptions: {
        GET: {
          // @ts-expect-error `query` describes a single route, so it can't be a default
          query: resolver(z.object({ search: z.string() })),
        },
      },
    };

    expectTypeOf(options).toEqualTypeOf<Partial<GenerateSpecOptions>>();
  });
});

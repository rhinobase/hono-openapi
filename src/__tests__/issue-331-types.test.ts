import { describe, expectTypeOf, it } from "vitest";
import type { GenerateSpecOptions } from "../types.js";

describe("sortParameters types", () => {
  it("keeps a complete options object valid without `sortParameters`", () => {
    const options: GenerateSpecOptions = {
      composeOutputComponents: false,
      defaultOptions: {},
      defaultValidationErrorResponse: true,
      documentation: {},
      exclude: [],
      excludeMethods: ["OPTIONS"],
      excludeStaticFile: true,
      excludeTags: [],
      ignoreClosedOutputs: false,
      includeEmptyPaths: false,
      includeHiddenRoutes: false,
    };

    expectTypeOf(options.sortParameters).toEqualTypeOf<boolean | undefined>();
  });
});

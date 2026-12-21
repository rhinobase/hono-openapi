# Changelog
## 1.7.0

### New Features ✨

- (openapi) Add `sortParameters` for a stable parameter order by @MichaelDeBoey in [#332](https://github.com/rhinobase/hono-openapi/pull/332)
- (validator) Document the 400 a validator's hook sends by @MichaelDeBoey in [#330](https://github.com/rhinobase/hono-openapi/pull/330)

### Bug Fixes 🐛

#### Openapi

- Resolve published parameter overrides by @MathurAditya724 in [#341](https://github.com/rhinobase/hono-openapi/pull/341)
- Preserve response specification extensions by @MathurAditya724 in [#340](https://github.com/rhinobase/hono-openapi/pull/340)
- Document a bare Zod v3 `.transform()` response as input by @MichaelDeBoey in [#326](https://github.com/rhinobase/hono-openapi/pull/326)
- Keep a middleware's response when the route describes the same status by @MichaelDeBoey in [#339](https://github.com/rhinobase/hono-openapi/pull/339)
- Let documented components replace generated ones by @MichaelDeBoey in [#320](https://github.com/rhinobase/hono-openapi/pull/320)
- Convert ArkType response schemas as output by @MichaelDeBoey in [#324](https://github.com/rhinobase/hono-openapi/pull/324)
- Decide a `hide` function for each request by @MichaelDeBoey in [#307](https://github.com/rhinobase/hono-openapi/pull/307)
- Keep the parameters of a schema named with `/` or `~` by @MichaelDeBoey in [#334](https://github.com/rhinobase/hono-openapi/pull/334)

#### Validator

- Prefer hook responses over default fallbacks by @MathurAditya724 in [#342](https://github.com/rhinobase/hono-openapi/pull/342)
- Leave a body optional when its name has `/` or `~` by @MichaelDeBoey in [#322](https://github.com/rhinobase/hono-openapi/pull/322)

#### Other

- (deps) Require Standard OpenAPI 0.2.13 by @MathurAditya724 in [#344](https://github.com/rhinobase/hono-openapi/pull/344)

### Internal Changes 🔧

- Avoid duplicate push and pull request previews by @MathurAditya724 in [#343](https://github.com/rhinobase/hono-openapi/pull/343)

## 1.6.1

### Bug Fixes 🐛

- Support Hono v5, which removed checkOptionalParameter by @keonik in [#335](https://github.com/rhinobase/hono-openapi/pull/335)

## 1.6.0

### New Features ✨

#### Openapi

- Optionally write output components over their input form by @MichaelDeBoey in [#298](https://github.com/rhinobase/hono-openapi/pull/298)
- Add an option to share components with closed output forms by @MichaelDeBoey in [#302](https://github.com/rhinobase/hono-openapi/pull/302)
- Support QUERY with conditional OpenAPI 3.2 by @MathurAditya724 in [#303](https://github.com/rhinobase/hono-openapi/pull/303)
- Add an option to document hidden routes by @MichaelDeBoey in [#300](https://github.com/rhinobase/hono-openapi/pull/300)

#### Other

- (types) Accept specification extensions on an operation by @MichaelDeBoey in [#313](https://github.com/rhinobase/hono-openapi/pull/313)

### Bug Fixes 🐛

#### Openapi

- Convert `resolver()` schemas in `documentation.webhooks` by @MichaelDeBoey in [#315](https://github.com/rhinobase/hono-openapi/pull/315)
- Avoid duplicating inherited security requirements by @MathurAditya724 in [#317](https://github.com/rhinobase/hono-openapi/pull/317)
- Count only the schemas documentation declares itself by @MichaelDeBoey in [#311](https://github.com/rhinobase/hono-openapi/pull/311)
- Give a response its plain name when no request refers to it by @MichaelDeBoey in [#296](https://github.com/rhinobase/hono-openapi/pull/296)

#### Other

- (schema) Preserve JSON defaults with updated converters by @MathurAditya724 in [#327](https://github.com/rhinobase/hono-openapi/pull/327)

### Internal Changes 🔧

- (deps) Update vulnerable development dependencies by @MathurAditya724 in [#318](https://github.com/rhinobase/hono-openapi/pull/318)

## 1.5.0

### Bug Fixes 🐛

- (deps) Require the released Standard schema fixes by @MathurAditya724 in [#293](https://github.com/rhinobase/hono-openapi/pull/293)

## 1.4.0

### New Features ✨

- (openapi) Resolve `resolver()` schemas in headers by @MichaelDeBoey in [#283](https://github.com/rhinobase/hono-openapi/pull/283)

### Bug Fixes 🐛

#### Openapi

- Resolve default schemas for validator routes by @MathurAditya724 in [#290](https://github.com/rhinobase/hono-openapi/pull/290)
- Apply `defaultOptions` once per operation by @MichaelDeBoey in [#289](https://github.com/rhinobase/hono-openapi/pull/289)
- Preserve payloads and simplify schema generation by @MathurAditya724 in [#281](https://github.com/rhinobase/hono-openapi/pull/281)
- Describe the default response of a route that documents none by @MichaelDeBoey in [#280](https://github.com/rhinobase/hono-openapi/pull/280)
- Document each path a route with optional parameters serves by @MichaelDeBoey in [#272](https://github.com/rhinobase/hono-openapi/pull/272)
- Convert response schemas as output by @MichaelDeBoey in [#271](https://github.com/rhinobase/hono-openapi/pull/271)
- Give a response its own component when its shape differs by @MichaelDeBoey in [#278](https://github.com/rhinobase/hono-openapi/pull/278)
- Don't publish a named query schema whose fields are inlined by @MichaelDeBoey in [#277](https://github.com/rhinobase/hono-openapi/pull/277)
- Keep generated operation IDs unique by @MichaelDeBoey in [#276](https://github.com/rhinobase/hono-openapi/pull/276)
- Mark a parameter deprecated when its field is by @MichaelDeBoey in [#275](https://github.com/rhinobase/hono-openapi/pull/275)
- Document both encodings a form validator accepts by @MichaelDeBoey in [#274](https://github.com/rhinobase/hono-openapi/pull/274)
- Document the parameters of a union query schema by @MichaelDeBoey in [#273](https://github.com/rhinobase/hono-openapi/pull/273)
- Keep a `required` the route describes over the validator's by @MichaelDeBoey in [#269](https://github.com/rhinobase/hono-openapi/pull/269)

#### Other

- (routes) Keep optional operation IDs unique by @MathurAditya724 in [#286](https://github.com/rhinobase/hono-openapi/pull/286)
- (schema) Share component reference traversal by @MathurAditya724 in [#287](https://github.com/rhinobase/hono-openapi/pull/287)
- (validator) Mark a request body required only when the route needs it by @MichaelDeBoey in [#261](https://github.com/rhinobase/hono-openapi/pull/261)

### Documentation 📚

- Add Craft pull request guidance by @MathurAditya724 in [#285](https://github.com/rhinobase/hono-openapi/pull/285)

## 1.3.5

### Bug Fixes 🐛

- (openapi) Find routes described by another copy of the package by @MichaelDeBoey in [#257](https://github.com/rhinobase/hono-openapi/pull/257)

## 1.3.4

### Bug Fixes 🐛

- (openapi) Drop components only hidden or excluded routes use by @MichaelDeBoey in [#255](https://github.com/rhinobase/hono-openapi/pull/255)

## 1.3.3

### Bug Fixes 🐛

- Preserve multiple request body media types by @MathurAditya724 in [#250](https://github.com/rhinobase/hono-openapi/pull/250)
- Harden schema generation with adapter behavior tests by @MathurAditya724 in [#249](https://github.com/rhinobase/hono-openapi/pull/249)

### Internal Changes 🔧

- Cover Zod v4 component schemas by @MathurAditya724 in [#251](https://github.com/rhinobase/hono-openapi/pull/251)

## 1.3.2

### New Features ✨

- Auto-include 400 validation error response when validator() is used by @MathurAditya724 in [#226](https://github.com/rhinobase/hono-openapi/pull/226)

### Bug Fixes 🐛

#### Openapi

- Resolve manual request body schemas by @MathurAditya724 in [#246](https://github.com/rhinobase/hono-openapi/pull/246)
- Generate parameters from allOf schemas by @MathurAditya724 in [#245](https://github.com/rhinobase/hono-openapi/pull/245)

#### Other

- (deps) Ship runtime dependencies by @MathurAditya724 in [#244](https://github.com/rhinobase/hono-openapi/pull/244)
- Lift leftover $defs into components.schemas for Effect Schema (#227) by @MathurAditya724 in [#242](https://github.com/rhinobase/hono-openapi/pull/242)
- Path context matching should use prefix comparison instead of regex by @MathurAditya724 in [#225](https://github.com/rhinobase/hono-openapi/pull/225)
- Preserve zod-derived types in validator() RPC inference by @MathurAditya724 in [#236](https://github.com/rhinobase/hono-openapi/pull/236)
- Name generated middleware functions for clearer tracing by @MathurAditya724 in [#235](https://github.com/rhinobase/hono-openapi/pull/235)

### Internal Changes 🔧

- Add craft release system by @MathurAditya724 in [#241](https://github.com/rhinobase/hono-openapi/pull/241)

### Other

- Allow @hono/standard-validator 0.3 as a peer by @smorimoto in [#240](https://github.com/rhinobase/hono-openapi/pull/240)
- released v1.3.1 by @MathurAditya724 in [b4230ca6](https://github.com/rhinobase/hono-openapi/commit/b4230ca621ed17be2fc5b7419f0af2a392680ea5)


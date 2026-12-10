# apps/api conventions

NestJS + ts-rest. `libs/contracts` is the single source of truth: Zod schemas →
`c.router` contract → implemented in `apps/api` via `@ts-rest/nest`, no codegen.

See `libs/contracts/README.md` for the full flow — _How to add a new endpoint_
(extend an existing resource) and _How to add a whole new resource_ (new
contract + NestJS module/controller + e2e). The `health` endpoint is the
reference example for a new resource.

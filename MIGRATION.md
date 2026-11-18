# TypeScript migration

The migration is incremental. Existing behavior and user-facing text must remain unchanged, and the complete test suite must pass against both source and compiled output.

## Setup

- [x] TypeScript configured with strict mode, JavaScript interop, and unchecked-index protection.
- [x] `tsx` development command and compiled `dist/` production command configured.
- [x] ESLint configured with `no-explicit-any` and `no-floating-promises` errors.
- [x] CI runs lint, typecheck, source tests, and compiled-output tests.

## Conversion order

- [x] Shared domain and API types.
- [ ] Safety-critical Doc. Jr core; validate protocol JSON and publication metadata at load time.
- [ ] Publication gate and video catalog/clearance, including SHA-256 validation.
- [ ] Auth, database, rate limiter, logger, HTTP helpers, and config.
- [ ] API routes with runtime request-body validation.
- [ ] Tests converted last without changing assertions.
- [ ] Frontend script extracted to typed modules after server conversion.

## Exceptions

- None recorded. Do not introduce `any`; use `unknown` with narrowing where an external boundary requires it and document why.

## Verification

Each conversion group must keep the full test suite passing from both the source tree and `dist/`. Browser smoke checks must confirm draft guidance remains withheld, emergency escalation is visible, the AI consent notice is present, and delete-my-data remains available.

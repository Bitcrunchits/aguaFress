# Feature: products.adjust_stock (slice 5)

## Objective

Add an internal `products.adjust_stock` TCP action to products-service that decrements stock atomically and all-or-nothing, guarded by `stock >= cantidad`. It is the primitive that orders-service will consume in slice 6 to discount stock when the vendor confirms an order.

## Why

Stock is validated in cart/checkout but never decremented anywhere (GitHub #111 / Jira AG-217). Slices 5-7 implement the stock plan: atomic adjustment primitive, decrement at order confirmation, partial item withdrawal.

## Scope

In scope:
- Contracts DTOs for the action.
- products-service validation DTO, service method, TCP controller action.
- Unit and controller tests.

Out of scope:
- Gateway exposure (action stays internal TCP; no action-registry or OpenAPI changes).
- orders-service decrement at confirmation (slice 6).
- Idempotency-key persistence (slice 6 owns the confirmation job; the request can gain an optional key later without breaking).
- DB migration (`Producto.stock` is already `Int @default(0)`).
- `stockMinimo` / `stockMaximo` fields (#125 / AG-232).

## Authorized scope

- Backend only, branch `feat/products-adjust-stock` from `main` (272c04a).
- No push, PR, merge, GitHub or Jira updates.
- No gateway or orders-service changes.
- Work-unit commit on the feature branch is part of this authorized task.
- One writer for implementation; verification commands run by the writer.

## Decisions

- **Batch contract**: `{ items: [{ productoId, cantidad }] }` instead of a single item. Order confirmation (slice 6) must decrement all items all-or-nothing; repeated single-item calls would be non-atomic across items and force compensation logic.
- **Decrement only**: `cantidad` is a positive integer. Absolute stock updates stay in `products.update`.
- **Duplicates merged** by `productoId` (quantities summed) before applying, defensively.
- **Atomicity**: one Prisma transaction; any failure rolls back every decrement.
- **Ownership**: acting `vendedorId` resolved from the JWT envelope (never from the body). All items must belong to that vendor.
- **Errors**: 404 unknown product, 403 product owned by another vendor, 409 `Conflict` when `stock < cantidad`. Note for slice 6: orders-service `catalogError` currently maps only 400/403/404 and must add 409 handling.
- **Response**: resulting `stock` per item, for logging and slice-6 verification.
- **Internal only**: no gateway action, no OpenAPI doc, no retry-on-timeout behavior (a retried non-idempotent decrement would double-discount).
- **Idempotency deferred** to slice 6; the batch contract allows adding an optional idempotency key later.

## Constraints

- SOLID, typed enums, no string states, no `userId` in body.
- Follow existing `TcpPayloadAdapter` strict whitelist/forbidNonWhitelisted validation.
- DTOs live in `packages/contracts`; products-service classes implement them.
- No `console.log`; follow existing Nest logger usage only if needed.
- Technical artifacts in English.

## Tasks

- [x] T1: Add `AdjustStockItem`, `AdjustStockRequest`, `AdjustStockResponse` to `packages/contracts/src/dto/products.dto.ts` and ensure export via the package index.
- [x] T2: Add `AdjustStockItemDto` / `AdjustStockDto` with class-validator rules (`IsUUID`, `IsInt`, `Min(1)`, `ArrayMinSize(1)`, `ArrayMaxSize(100)`, `ValidateNested` + `Type`).
- [x] T3: Add `adjustStock(vendedorId, dto)` to `ProductsService`: merge duplicates, single `$transaction`, guarded `updateMany` (`stock >= cantidad`), distinguish 404/403/409, return resulting stock per item.
- [x] T4: Add `@MessagePattern('products.adjust_stock')` handler in `products-tcp.controller.ts`: `requireRole(VENDEDOR)`, validated body, resolve active vendedor from JWT, delegate.
- [x] T5: Extend `products.service.spec.ts` and `products-tcp.controller.spec.ts` covering success, duplicates merge, insufficient stock, unknown product, foreign ownership, rollback (no partial decrement), role rejection.
- [x] T6: Build contracts and run the focused products test suites; report exact commands and results.
- [ ] T7: Work-unit commit on `feat/products-adjust-stock` with Conventional Commit message; record the commit hash here.

## Route declaration

- Exploration: delegated (`explore`, mapping trigger: 4+ files) -> task `ses_d98d3fffdffe6ZZmjCZSfu5gR4`.
- Implementation: delegated writer (writer trigger: 2+ non-trivial files).
- TDD: off (no project/session TDD configuration); ordinary Jest tests required.
- Delivery strategy: `ask-on-risk`; forecast well under 400 authored lines, so no chain split expected.

## Verification

- `pnpm run build:contracts` (or local tsc fallback if pnpm engine blocks).
- `pnpm --filter @agua/products-service test` (fallback `cd MicroServices/products-service && ./node_modules/.bin/jest --runInBand`).
- Focused: `./node_modules/.bin/jest --runInBand src/products/products.service.spec.ts src/tcp/products-tcp.controller.spec.ts`.

## Correction round (GGA pre-commit)

The first commit attempt was refused by the GGA pre-commit review with three blocking findings against AGENTS.md. Correction work unit:

- [x] C1 (SRP): extract stock adjustment out of `ProductsService` into a dedicated `ProductStockService` (`src/products/product-stock.service.ts`), register/export it in `ProductsModule`, move its tests to a dedicated spec.
- [x] C2 (roles via guard): add `VendedorTcpGuard` (`src/tcp/vendedor-tcp.guard.ts`) that enforces `UserRole.VENDEDOR` through `TcpPayloadAdapter.requireRole`; apply `@UseGuards(VendedorTcpGuard)` to `products.adjust_stock` and remove the inline role check from that handler.
- [x] C3 (endpoint integration test): add a transport-level integration test that boots a Nest TCP microservice on loopback and sends `products.adjust_stock` through a real `ClientProxy` (success + forbidden role).
- [ ] C4: re-run contracts build, tsc, focused suites, full products suite, and re-commit only after GGA passes.

## Progress / Evidence

- T1-T6 implemented on `feat/products-adjust-stock` (from `main` 272c04a).
- `pnpm run build:contracts` -> exit 0.
- Focused Jest (`products.service.spec.ts`, `products-tcp.controller.spec.ts`) -> 2/2 suites, 62/62 tests.
- Full products Jest suite -> 10/10 suites, 103/103 tests.
- `tsc --noEmit -p MicroServices/products-service/tsconfig.json` -> exit 0.
- Independent read-only verifier: PASS_WITH_NOTES, no blockers; confirmed batch contract, single transaction, guarded atomic update, 404/403/409 discrimination, JWT-only ownership, strict body validation, and meaningful tests.
- Review mode: clone-local RDD off; assessment over the candidate (with declared untracked files) = medium risk, `slice_budget_reached`. Ordinary checks run; no native review started.

### Correction round evidence (GGA findings)

- GGA pre-commit refused the first attempt with 3 findings: inline role check instead of guard, SRP absorption in `ProductsService`, missing endpoint integration test.
- C1: `ProductStockService` extracted (85 lines) with the same transactional behavior; `ProductsService` reduced to catalog CRUD; tests moved to `product-stock.service.spec.ts`.
- C2: `VendedorTcpGuard` added and applied with `@UseGuards` on `products.adjust_stock`; guard spec covers vendedor/cliente/super_admin/missing user.
- C3: `products-tcp.integration.spec.ts` boots a real Nest TCP microservice on a free loopback port, sends the message through a real `ClientProxy`, asserts the round-trip result and a 403 rejection for CLIENTE without stock mutation.
- Verification after correction: contracts build exit 0; `tsc --noEmit` exit 0; 5 focused suites / 66 tests passed; full products suite 13 suites / 107 tests passed.
- Non-blocking follow-ups:
  - Regression tests for invalid UUID, non-integer/zero cantidad, 100+ items, and nested extra properties are not in the repo suite (behavior probed manually and rejected).
  - Rollback test uses a mocked transactional harness; there is no real-DB integration test in this slice (consistent with issue #126's known gap).
  - Slice 6 must map products-service 409 in `orders-service` `catalogError`; today it would surface as 503.
  - `ProductsService` remains a pre-existing god object (~430 lines); no refactor in scope.

## Second GGA round (new findings after C1-C3)

- [x] C5 (SRP boundary): move `products.adjust_stock` out of `ProductsTcpController` into a dedicated `StockTcpController` (`src/tcp/stock-tcp.controller.ts`), register it in `TcpModule`, move its controller tests to `stock-tcp.controller.spec.ts`, and point the transport integration test at the new controller.
- [x] C6 (DIP): type `ProductStockService.adjustStock` with the `AdjustStockRequest` contract from `@agua/contracts` instead of the concrete `AdjustStockDto`; DTO validation stays at the TCP boundary.
- [ ] C4: re-run contracts build, tsc, focused suites, full products suite, and re-commit only after GGA passes.

### Second correction evidence

- GGA found: `ProductsTcpController` should not own stock adjustment (SRP); `ProductStockService` imported concrete DTO (DIP).
- C5: Created `StockTcpController` with the `adjust_stock` handler; removed from `ProductsTcpController` (17 lines); registered in `TcpModule`; tests moved to `stock-tcp.controller.spec.ts`; integration test updated to exercise `StockTcpController` with minimal providers.
- C5 verification: focused suites 5/5 (48 tests), full suite 14/14 (107 tests) — all pass.
- C6: `ProductStockService.adjustStock` now typed with `AdjustStockRequest` from `@agua/contracts`; DTO import removed; behavior unchanged.

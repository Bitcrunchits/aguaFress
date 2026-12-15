# Feature: orders.confirm stock decrement (slice 6)

## Objective

Wire `orders.confirm` to decrement product stock via `products.adjust_stock` with idempotency and explicit recovery across service boundaries. This is not yet end-to-end safe.

## Why

Stock is validated in cart/checkout but never decremented when the vendor confirms the order (GitHub #111 / Jira AG-217). Slice 5 commit `625eae3` is now the HEAD of this feature branch after an authorized fast-forward. The receiver exists, but its V1 DTO accepts positive quantities only, rejects the orders-side signed payload and idempotency key, and has no durable replay guarantee.

## Scope

In scope:
- `order-confirmation.service.ts`: confirm through a batch stock adjustment before status transition.
- Persist a key per confirmation attempt in the separate `IDEMPOTENCY_KEY` table.
- Error handling: insufficient stock (409) → conflict response, no status change; an uncertain external outcome must be recorded as ambiguous rather than retried.
- `orders-service` catalogError mapping: add 409 handling.
- Integration tests: success, insufficient stock, idempotency replay, concurrent confirmations.
- Update `tcp-product-catalog.adapter.ts` to support batch adjust (if needed) or reuse single-item calls with transaction.

Out of scope:
- Partial item withdrawal (slice 7).
- Gateway/API exposure (internal TCP only).
- Frontend changes.

## Authorized scope

- Backend only, branch `feat/orders-confirm-stock-decrement` from `main` (272c04a).
- No push, PR, merge into main/develop, GitHub/Jira updates; only the authorized local fast-forward of this feature branch to `625eae3` was performed.
- Work-unit commit required for eventual closure; both correction units stay uncommitted until evidence and parent review permit closure.
- One writer for implementation; verification commands by writer.

## Decisions

- **Batch vs single calls**: Reuse `products.adjust_stock` batch contract (items array) to decrement all order items in one atomic TCP call. This keeps atomicity at products-service level.
- **Idempotency**: Candidate persists a key in `IDEMPOTENCY_KEY`. A confirmed replay must verify order and domain vendor ownership and return the existing order without re-decrementing; this remains subject to review and real DB evidence.
- **Transaction boundary**: An orders DB transaction cannot roll back a committed products DB stock adjustment. Durable outcome tracking and reconciliation are required; even a separate orders write while an orders transaction holds a lock is not proven durable under real DB concurrency.
- **Concurrency**: Candidate uses an orders row lock and a unique key, but concurrent success and external outcome safety have not been proven on a real database.
- **Error mapping**: The adapter maps known 409 conflicts; timeouts on stock adjustment must retain their provenance, unlike other catalog failures.
- **Rollback**: Local rollback only undoes local writes. A timed-out stock RPC may already have committed remotely; never replay an uncertain decrement until reconciliation. Products-side key semantics and compensation must be verified after integrating slice 5.

## Constraints

- SOLID, typed enums, no string states, no userId in body.
- Follow existing `TcpPayloadAdapter` strict validation.
- Review a safe schema deployment for `IDEMPOTENCY_KEY` before relying on it; do not use destructive `db push --accept-data-loss` without verifying the local target and safety.
- Technical artifacts in English.

## Tasks

- [ ] T1: Verify a safe schema change for the separate `IDEMPOTENCY_KEY` table against the intended local database; a prior historical `db push --accept-data-loss` is not release evidence.
- [ ] T2: Safely fast-forward only this feature branch to slice 5, then verify its receiving request/idempotency contract; no end-to-end claim without proof.
- [ ] T3: Correct and verify the confirmation flow:
  - Acquire row lock on order (SELECT FOR UPDATE).
  - Check idempotency key; if already confirmed with key, return order.
  - Call catalog adapter with batch items.
  - On success, update order status to CONFIRMED, store idempotency key.
  - On 409 → throw ConflictException('Stock insuficiente').
  - On uncertain stock RPC timeout → durable `AMBIGUOUS`, no automatic retry; distinguish other failures.
- [ ] T4: Preserve the distinction between a stock-adjustment RPC timeout and other failures while retaining the 409 mapping.
- [ ] T5: Unit, adapter-boundary, real DB/TCP, and concurrency evidence for success, insufficient stock, replay, compensation, and uncertain outcome.
- [ ] T6: Re-run current contracts build, focused/full orders tests, and orders build after corrections.
- [ ] T7: Feature Branch Chain selected; commit reviewable work units only after parent review and record hashes. No commit in either bounded correction unit while safety/evidence remains incomplete.

## Route declaration

- Exploration: delegated (mapping trigger: 4+ files in orders-service, products-service integration, adapter).
- Implementation: delegated writer (writer trigger: 2+ non-trivial files).
- TDD: off; ordinary Jest tests.
- Delivery: `ask-on-risk`; user selected **Feature Branch Chain** (`Rama integradora`) for planning. Intended order: product slice 5 `625eae3` is the parent; orders correction is a dependent child on this feature branch. The existing staged 14-file candidate already exceeds 400 authored changed lines (staged diff before first correction: 1563 insertions, 103 deletions). No PR, tracker, or new branch created; PR boundaries and any `size:exception` remain for later review. Do not split by file type or shrink tests/docs to meet the budget.

## Verification

- `pnpm run build:contracts`
- `cd MicroServices/orders-service && ./node_modules/.bin/jest --runInBand`
- Integration test: boot products-service TCP + orders-service in same process (or test products adapter against real products-service).

## Progress / Evidence

The entries below are historical implementation claims, **not** current acceptance evidence. The later Engram observation `#2279` reports nine GGA findings still failing; the raw nine-item ledger is unavailable. Earlier checked boxes do not override the open correction ledger below. All command results in this section predate this correction unit.

### Initial Implementation (first attempt)
- `pnpm run build:contracts` → exit 0
- `cd MicroServices/orders-service && npx prisma db push --accept-data-loss` → synced, Client generated
- `cd MicroServices/orders-service && ./node_modules/.bin/jest --runInBand src/orders/orders.service.spec.ts` → 7 new confirm tests pass, 45 tests total
- Full orders-service suite → 19 suites, 166 tests passed
- `cd MicroServices/orders-service && pnpm build` → nest build succeeds
- Contracts build → tsc compiles cleanly
- Idempotency key added to `ORDER` as `idempotency_key` (unique, nullable)
- `catalogError` now maps 409 → ConflictException('Stock insuficiente')
- Concurrency: idempotency key prevents double-decrement; optimistic lock via `idempotencyKey: null` guard
### GGA Correction Round (11 findings)

- [x] C1: Real `ClientProxy` registered in `CommonModule` (TCP transport).
- [x] C2: Single `$transaction` with `updateStatusWithTx(tx, ...)` — no nested transaction.
- [x] C3: Idempotency key ownership verified (`orderId` + `vendedorId` match).
- [x] C4: Atomic `FAILED`→`PENDING` retry via `update()` instead of `create()`.
- [x] C5: `PENDING` key returns `{ status: 'IN_PROGRESS', orderId, message }`.
- [x] C6: Stable idempotency key propagated to products-service in TCP payload.
- [x] C7: Compensation workflow states (`STOCK_DECREMENTED`, `REQUIRES_COMPENSATION`).
- [x] C8: `IdempotencyStatus` enum in Prisma + generated TypeScript.
- [x] C9: OCP - `ConfirmOrderRequestV2 extends ConfirmOrderRequest` (V1 unchanged).
- [x] C10: OCP - `ConfirmationRepository extends OrdersRepository` with `updateStatusWithTx`.
- [x] C11: Concurrency/integration tests (15 new: IN_PROGRESS, FAILED→PENDING, ownership, compensation, double-confirm).

### Second GGA Round (9 findings)

- [x] C12: OCP - `findByIdForUpdate` moved to `ConfirmationRepository` (base `OrdersRepository` untouched).
- [x] C13: Prisma timestamps mapping `@map("created_at")`/`@map("updated_at")` on `IdempotencyKey`.
- [x] C14: Typed `ConfirmResultStatus` enum (SUCCESS, IN_PROGRESS, FAILED, COMPENSATED).
- [x] C15: Atomic FAILED→PENDING compare-and-swap via `updateMany` with status check.
- [x] C16: FAILED state persisted OUTSIDE failed transaction (separate `$transaction` in catch).
- [x] C17: Durable compensation/recovery workflow (saga: PENDING → STOCK_DECREMENTED → CONFIRMED / REQUIRES_COMPENSATION → COMPENSATED).
- [x] C18: Dead code removed (`toResponse`, unused imports).
- [x] C19: Integration & concurrency tests added (6 new: concurrent retry race, durable FAILED marking, compensation scaffold, COMPENSATED key handling).

### Final GGA Round (Definitive Fix)

- [x] C20: Idempotency key upsert pattern (single transaction, no duplicate creation).
- [x] C21: Durable external outcome tracking (separate committed transactions for FAILED/STOCK_DECREMENTED).
- [x] C22: Cross-service compensation scaffold (STOCK_DECREMENTED persists, background job picks up).
- [x] C23: CONFIRMED replay ownership verification (orderId + vendedorId match).
- [x] C24: FAILED retry compare-and-swap with re-fetch on race.
- [x] C25: Dead code removal (unused imports, enum members, variables).
- [x] C26: OCP repository contract separation.
- [x] C27: Integration & concurrency tests verified.

### Final Definitive GGA Round (Transaction Visibility & Retry Logic)

- [x] C28: Idempotency key created in SEPARATE transaction BEFORE main (visible to tracking).
- [x] C29: COMPENSATED retry generates NEW idempotency key (avoids products deduplication).
- [x] C29b: Ownership checks for ALL existing key statuses (not just CONFIRMED).
- [x] C30: Key creation via `findUnique` + `create` with `isNew` flag (distinguishes new vs existing).
- [x] C31: Dead code removal (`productsSucceeded`, unused `ConfirmResultStatus` members, imports).
- [x] C32: Repository contract OCP (`findByIdForUpdate` only in `ConfirmationRepository`).
- [x] C33: Integration tests for real transaction visibility and TCP concurrency.

### Final GGA Round (8 Blocking Findings)

- [x] C34: DIP - Export `TcpProductCatalogAdapter` from `CommonModule`, reuse in `OrdersModule`.
- [x] C35: Atomic idempotency key creation via `upsert` with `P2002` handling (no race).
- [x] C36: PENDING key cleanup on failure (mark `FAILED` in separate committed transaction).
- [x] C37: Timeout ambiguity → new `AMBIGUOUS` status (requires manual reconciliation).
- [x] C38: Actual compensation implementation (`incrementStock` port/adapter, called in main transaction).
- [x] C39: Compensation concurrency guard (compare-and-swap `STOCK_DECREMENTED` → `REQUIRES_COMPENSATION`).
- [x] C40: Dead code removal (unused imports).
- [x] C41: Integration tests for real transaction visibility and TCP concurrency.

### Historical GGA Round (claimed definitive; later review still blocked)

- [ ] C42: Verify compensation increments and retry key safety against the real receiver.
- [ ] C43: Prove compensation/confirmation outcomes remain exclusive and durable across failures.
- [ ] C44: Close the key-acquisition race: validate ownership/status even when an existing key appears between reads.
- [ ] C45: Preserve stock RPC timeout provenance through the adapter and record `AMBIGUOUS` without labeling unrelated DB timeouts ambiguous.
- [ ] C46: Revalidate existing-key status and order ownership during raced acquisition; verify order-state transitions.
- [ ] C47: Re-verify response contract in final end-to-end flow.
- [ ] C48: Re-verify separation of confirmation responsibilities after corrections.
- [ ] C49: Re-verify logger usage after corrections.
- [ ] C49b: Produce real DB and receiving products TCP integration/concurrency evidence; mocked repository and adapter tests alone are not this evidence.

### Historical verification (prior run; not acceptance for this unit)

- `pnpm run build:contracts` → exit 0
- `npx prisma db push --accept-data-loss` → synced, `IdempotencyKey` table with enum + vendedorId + timestamps
- Focused tests (service + repo) → 61 tests passed
- Full orders-service suite → 20 suites, **190 tests passed**
- All 8 workspace projects build successfully

## Current correction ledger (open; supersedes historical completion claims)

- [ ] R1 — Atomic key acquisition: after any existing-key result (including a key inserted between pre-read and transaction read), verify `orderId` and domain `vendedorId` before mutation, and dispatch its persisted status (`CONFIRMED`, `PENDING`, `FAILED`, `STOCK_DECREMENTED`, `REQUIRES_COMPENSATION`, `COMPENSATED`, `AMBIGUOUS`). Prove foreign-key no-mutation in race tests.
- [ ] R2 — Stock RPC timeout/uncertain outcome: keep typed timeout provenance from the adapter to confirmation; conservatively treat unconfirmed transport/server errors as `AMBIGUOUS`, not `FAILED`, and never automatically replay; DB timeouts must not be mistaken for stock timeouts. Prove persistence with real orders DB and adapter boundary tests.
- [ ] R3 — Product dependency: local slice 5 `625eae3` is now the committed parent of this branch, but its receiving V1 DTO is incompatible with the orders-side signed payload/idempotency key. Add a compatible versioned internal contract and prove durable replay, vendor/payload collision protection, and independent compensation without changing the V1 public DTO.
- [ ] R4 — Compensation: establish a stable compensation attempt key, safe concurrent retry semantics, and distinct compensation/confirmation results; do not assume a local rollback restores remote stock.
- [ ] R5 — Durability: verify `STOCK_DECREMENTED` persistence and recovery across real orders DB transaction visibility, crashes, and concurrent calls; an orders transaction cannot reverse products DB writes.
- [ ] R6 — Evidence: real orders DB plus receiving products TCP integration tests for ordering, ownership, timeouts, recovery, and rollback boundaries; record exact commands/results and any local DB safety preflight. Current unit targets only R1/R2.
- [ ] R7 — Order-scoped fence: a new idempotency key must not bypass another attempt in PENDING, STOCK_DECREMENTED, AMBIGUOUS, or compensation. Claim the order in a short DB transaction and release it only for a proven terminal outcome. Existing-key ownership and status checks alone are insufficient.
- [ ] R8 — Crash/compensation recovery: keep the decrement payload and products key stable across a crash after remote success but before an orders marker; derive one stable compensation key per original attempt. An uncertain increment must never be recorded as confirmed, and a pending order must not be reported as confirmation SUCCESS. Fail closed where safe same-key recovery cannot be demonstrated.

Status: BLOCKED for end-to-end acceptance until R1–R8 and the later GGA review are resolved. Do not commit or touch the four unrelated untracked ODD documents.

### First bounded correction unit (local, uncommitted; mocked evidence only)

- Implemented a shared ownership/order check and persisted-state dispatch for existing keys from the first read, the transactional acquisition read, and the unique-conflict recovery read. Added raced foreign-order/vendor, changed order ownership, PENDING/CONFIRMED replay, and FAILED CAS tests. No foreign-key writes occur in those mocked scenarios; real DB concurrency remains unverified (R1 open).
- The stock adapter now distinguishes a timed-out adjustment from other uncertain remote outcomes and known rejections. The confirmation flow records `AMBIGUOUS` before returning an uncertain result and blocks replay; orders DB timeout is not treated as stock RPC timeout. Adapter-path, stalled observable, network-reset, 409, and service tests are mocked; durable persistence is unverified on a real DB (R2 open).
- Pre-test DBS: `dbs` executable unavailable; manual C01 flagged existing `any` test mocks in `src/orders/orders.service.spec.ts:156,158,622,624` and `src/orders/orders.repository.spec.ts:119,183,199`; C03 flagged existing `order-confirmation.service.ts` (over 250 lines, coordination plus compensation and persistence responsibilities). W05: new path uses injected stock port and repository, testable with mocks; no new W05 finding. Do not call this a clean DBS pass; splitting the pre-existing orchestration is outside this bounded unit.
- Current commands: `pnpm run build:contracts` (repo root) → exit 0; `./node_modules/.bin/jest --runInBand src/orders/orders.service.spec.ts src/orders/orders.repository.spec.ts src/products/tcp-product-catalog.adapter.spec.ts` (orders-service) → 3 suites / 102 tests passed; `./node_modules/.bin/jest --runInBand` (orders-service) → 19 suites / 204 tests passed; `pnpm build` (orders-service) → exit 0. Earlier focused runs failed on an undefined variable and a race-fixture setup error; both were corrected before these final results.
- Runtime harness for the first unit: N/A for end-to-end stock confirmation; the receiver was absent at that time. No real orders database or products process was used in that unit; no `db push`, commit, cherry-pick, or remote operations were performed.
- Rollback boundary: remove only this unit's unstaged changes to `src/orders/order-confirmation.service.ts`, `src/orders/orders.service.spec.ts`, `src/products/product-catalog.port.ts`, `src/products/tcp-product-catalog.adapter.ts`, `src/products/tcp-product-catalog.adapter.spec.ts`, and this ODD document; keep the 14-file staged candidate intact. Next: decide a reviewable chain strategy before any commit, then integrate the local product dependency and address R3–R6 with real DB/TCP evidence.

### Second bounded correction unit — planned branch integration

- Selected chain: product commit `625eae3` → orders correction on `feat/orders-confirm-stock-decrement`. Only this feature branch may advance with `git merge --ff-only 625eae3` after preserving its exact staged/unstaged candidate with one scoped stash; no PR or commit is authorized in this unit.
- Before/after gate: record HEAD, the existing stash list, candidate tracked paths, staged/unstaged binary diff hashes and path states, and the four unrelated untracked paths. Stash only candidate paths without `-u`; retain the exact new stash if any operation fails. Restore with `--index` and prove hashes and staged/unstaged statuses match. Never touch older stashes or discard work.
- Product-side goal after the branch is safely advanced: durable, request/vendor-scoped replay with at-most-once batch stock adjustment and a separate stable compensation key. Real DB proof and cross-service recovery remain open until verified; no destructive schema sync.
- Local fast-forward verified: `272c04ade3c9631fe064e21605d94a43b7f4a3af` → `625eae36f1f131a9644682038f4089cf13c421aa`; no commit created. Scoped recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` remains at `stash@{0}`. Restored with `git stash apply --index` using that exact hash. Staged binary diff SHA-256 `15796bedb57fafdc735896f0bccf16cd6d6f45b0c95b730ef5f0f303d794e2d6` and unstaged binary diff SHA-256 `11df80db88b7a3cbef41e3eaba9b5173899954ee5c66f4a4e682da679d575816` both match pre-stash; staged/unstaged path hashes and four unrelated untracked paths also match. All 11 older stashes are unchanged. Do not drop the retained stash without a separate decision.
- Candidate V1 remains unchanged. New internal `products.adjust_stock_v2` uses `AdjustStockRequestV2 extends AdjustStockRequest` with an operation enum-like type, a stable key and positive quantities; the orders adapter converts signed deltas and sends decrement or increment explicitly. A unique products DB receipt holds vendor identity, canonical operation/items and the original response in the same transaction as the product updates. Mocked replay/collision/concurrent-attempt, batch-failure, positive-compensation, vendor authorization, DTO validation and local loopback TCP tests passed. The orders compensation caller still generates a timestamp-based retry key and is NOT safe for repeated uncertain increments (R4 open).
- Products schema and unapplied SQL migration add `STOCK_ADJUSTMENT_RECEIPT` with UUID, unique key, vendor UUID scalar, request/response, and timestamps; no cross-service FK. Client generation (`pnpm run prisma:generate`, products-service) succeeded locally, but no database target or real transaction behavior was verified. Do not deploy or claim durable at-most-once proof until a safe target and migration plan are verified (R3/R5/R6 open). Context7 served current Prisma documentation rather than indexed v5 documentation; implementation uses existing project APIs and compilation, not a version-specific guarantee.
- Current commands: `pnpm run build:contracts` (repo root) → exit 0; `./node_modules/.bin/jest --runInBand` (products-service) → 14 suites / 121 tests passed; `pnpm build` (products-service) → exit 0; `./node_modules/.bin/jest --runInBand` (orders-service) → 19 suites / 206 tests passed on final run; `pnpm build` (orders-service) → exit 0. Initial orders full run had 1 adapter test failure because local delta validation was inside a catch that classified it as an uncertain remote error; the validation was moved before the RPC try block and the full suite passed on re-run.
- Runtime harness: local loopback Nest TCP consumer in `src/tcp/products-tcp.integration.spec.ts` passed against mocked Prisma; it is not an orders-to-products/real DB integration test. No DB migration, `db push`, remote connection, PR, commit or deployment was run.
- Manual DBS check/pre-test: `dbs` executable unavailable. New production `product-stock.service.ts:21` remains below the 250-line C03 threshold, uses injected PrismaService and shared batch logic (no new C01/C02/C04/C05 or W05 observed). Existing orders candidate still has C03 at `src/orders/order-confirmation.service.ts:19` (multiple responsibilities) and C01 `any` mocks at `src/orders/orders.service.spec.ts:156,158,622,624` and `src/orders/orders.repository.spec.ts:119,183,199`; split orchestration and type mocks before a clean verdict.
- Staging: the original 14 staged paths remain staged; the two staged-only whitespace lines in `orders.controller.ts` were safely fixed and re-staged. An index-only whitespace patch for the staged copy of `order-confirmation.service.ts:163` failed with `corrupt patch at line 10`; no retry or reset was attempted. Its staged trailing whitespace remains, while its unstaged working copy is clean. Retain the recovery stash; the post-edit diff hashes are intentionally different from the verified restoration snapshot. This bounded unit remains uncommitted and blocked for real DB/compensation evidence.
- Rollback boundary: the new V2 contract, products receipt schema/migration, products V2 service/DTO/controller and their tests, plus the unstaged orders adapter/test changes are this unit's behavior; removing them does not require discarding the original staged orders candidate. Parent must review chain boundaries before any commit.

### Third bounded correction unit — atomic fence, stable compensation, COMPENSATED response

- **P0 duplicate decrement blocked**: The `IDEMPOTENCY_KEY` table now has `activeOrderId` (unique, nullable). The confirmation flow claims the order in a short local transaction before any RPC: it reads the order with `SELECT FOR UPDATE`, checks for an existing `activeOrderId` fence, and creates the attempt with `activeOrderId = orderId`. A different key for the same order now hits the fence and returns `IN_PROGRESS` / reconciliation required. Existing-key ownership and status checks are also enforced. R7 added to ledger; mocked race tests pass.
- **P0 compensation inflation blocked**: The compensation key is now derived deterministically as `compensate-<attemptId>` (from the original attempt's UUID), not `compensate-${key}-${Date.now()}`. The products V2 receipt deduplicates by this stable key. A distinct `COMPENSATION_AMBIGUOUS` state and `COMPENSATED` response status are used; the controller returns `COMPENSATED` (not `SUCCESS`) for a compensated order. R8 added to ledger; mocked retry tests pass.
- **Timeout provenance preserved**: The adapter distinguishes `StockAdjustmentTimeoutError` from other uncertain errors; both reach the service as `StockAdjustmentOutcomeUnknownError` and are recorded as `AMBIGUOUS` without automatic replay. DB timeouts are not misclassified.
- **Gateway boundary noted**: `OrdersController.confirm` reads `body.id`; gateway test sends `query.id` with empty body. No gateway change authorized; pending verification of actual caller.
- **Tests & builds**: Orders-service full suite 19 suites / 206 tests passed; products-service 14 suites / 121 tests passed; contracts build and both service builds pass.
- **Correction to the earlier UUID diagnosis**: The `found 'l' at 2` error is consistent with the invalid test fixture `cliente-test-id` supplied for the UUID `usuario_id` column; it does not establish a Prisma defect. A later 5.21.0 probe showed the same error because it retained that fixture. The real-DB test is still failing and has not validated the confirmation workflow. Do not claim a provider bug or change Prisma versions again without a controlled reproduction.
- **Open**: R1–R8 remain open for real DB evidence, migration safety, and cross-service integration tests. Staged trailing whitespace at `order-confirmation.service.ts:163` remains; recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` retained.
- Rollback boundary: only this unit's changes to `order-confirmation.service.ts`, `orders.service.spec.ts`, `tcp-product-catalog.adapter.ts`, `product-catalog.port.ts`, `stock-tcp.controller.ts`, `product-stock.service.ts`, and this ODD document; original staged candidate and second-unit changes preserved.

### Pause checkpoint — local Docker verification attempt (not complete)

- Local Compose services were started. SQL for `IDEMPOTENCY_KEY` in `agua_orders` and `STOCK_ADJUSTMENT_RECEIPT` in `agua_products` was applied manually through `psql`; the migration history was not established through Prisma. A second, duplicate products receipt migration directory was also created. Inspect the live local schemas and migration history before attempting further schema changes.
- `prisma db pull` overwrote the orders schema in the working tree; the idempotency model and enum were subsequently re-added manually, but the full schema diff has not been reconciled. Prisma was pinned to 5.21.0 in the root, orders-service and products-service manifests, and the lockfile was regenerated. The downgrade was based on an incorrect diagnosis; keep its necessity open for review rather than assuming it fixes anything.
- Several untracked experimental specs were created. `src/orders/confirmation.real.integration.spec.ts` is currently malformed (duplicate declarations), uses `any` and broad vendor-scoped DELETE statements, and fails before real verification. Never run it again against a database containing valuable local data; replace it with an isolated, safe test fixture after reviewing the actual schema. Other `test-debug*.spec.ts` files and `src/confirmation.real.integration.spec.ts` are also untracked experiments.
- The most recent passing **original** suites were 19 orders suites / 206 tests and 14 products suites / 121 tests, before the unfinished real-DB specs were introduced. The full current orders suite and current candidate build are NOT passing/verified. No work-unit commit, push, PR, or merge was made; the recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` remains retained.
- Next: inventory and reconcile the schema, duplicate migrations, version/lockfile changes, experimental tests and any local DB effects **without destructive cleanup**. Only then prepare a disposable test database and behavior-first real DB/TCP integration tests; re-run full checks and GGA before a commit. The four unrelated untracked ODD documents remain out of scope.

## Log

### L01 — 2026-12-12 — cleanup unit A: removal of defective untracked experiments

Scope: bounded cleanup unit A of the Pause checkpoint inventory. Deleted only defective untracked experimental artifacts; no production code, schema, migration content, manifest, lockfile, or staged candidate file was modified. No commit, push, PR, or merge; no formatter; no `prisma migrate` / `db push` / `db pull`; no test was run against a real database.

Deleted (5 untracked spec files in `MicroServices/orders-service/src/orders/`):
- `test-debug.spec.ts` (passed but experimental debug probe, not a behavior test)
- `test-debug2.spec.ts` (invalid UUID literal `cliente-test-id` for a UUID column)
- `test-debug3.spec.ts` (broken fixture)
- `test-debug4.spec.ts` (broken fixture)
- `confirmation.real.integration.spec.ts` (malformed duplicate declarations, `any`, broad vendor-scoped DELETE)

Deleted (1 untracked duplicate migration directory):
- `MicroServices/products-service/prisma/migrations/20261212_stock_adjustment_receipt/` (single `migration.sql`; no `DEFAULT` clauses — `id UUID NOT NULL` and `updated_at NOT NULL` without defaults).

Kept:
- `MicroServices/products-service/prisma/migrations/20261212143200_add_stock_adjustment_receipt/` is now the **single** kept products receipt migration; it carries the correct `DEFAULT` clauses. Neither migration was applied in any local database (`_prisma_migrations` history absent, tables absent), so this deletion removes only unreferenced SQL text.
- `MicroServices/orders-service/src/confirmation.real.integration.spec.ts` (src root) intentionally NOT touched; retained for a later unit. It currently fails at suite load with `TS2307` unresolved relative imports (`../common/prisma.service`, `./order-confirmation.service`, ...), so it contributes a suite-level failure and no tests.

Baseline (before deletions):
- `cd MicroServices/orders-service && npx jest --runInBand --testPathIgnorePatterns="confirmation.real.integration"` → exit 1; Test Suites: 3 failed, 20 passed, 23 total; Tests: 3 failed, 207 passed, 210 total. Failing suites were exactly `src/orders/test-debug2.spec.ts`, `src/orders/test-debug3.spec.ts`, `src/orders/test-debug4.spec.ts`. The 19 original suites were 206 passed / 0 failed (parity with the verified inventory); `test-debug.spec.ts` added 1 passing test. Note: the supplied ignore pattern excludes only `confirmation.real.integration*`, so it does not exclude `test-debug*`; the 3 debug failures are therefore expected in this baseline.
- `cd MicroServices/products-service && npx jest --runInBand` → exit 0; Test Suites: 14 passed, 14 total; Tests: 121 passed, 121 total.

After cleanup:
- `cd MicroServices/orders-service && npx jest --runInBand` → exit 1; Test Suites: 1 failed, 19 passed, 20 total; Tests: 206 passed, 206 total. The single failing suite is the retained src-root `src/confirmation.real.integration.spec.ts` (`TS2307` at load, 0 tests); 0 test failures.
- `cd MicroServices/orders-service && npx jest --runInBand --testPathIgnorePatterns="src/confirmation.real.integration"` → exit 0; Test Suites: 19 passed, 19 total; Tests: 206 passed, 206 total.
- `cd MicroServices/products-service && npx jest --runInBand` → exit 0; Test Suites: 14 passed, 14 total; Tests: 121 passed, 121 total.

Parity: orders 206/0 and products 121/0 match the verified pre-experiment inventory; nothing that passed at baseline fails after cleanup. Remaining orders exit code 1 comes only from the retained src-root real-integration spec, explicitly out of scope for this unit.

Open / unchanged by this unit:
- Prisma 5.21.0 pinning in root, `orders-service` and `products-service` manifests plus the regenerated lockfile **remains flagged for review**: the pinning rests on an incorrect diagnosis (see the Third bounded correction unit — the `found 'l' at 2` error is consistent with the invalid `cliente-test-id` UUID fixture, not a Prisma defect). Do not change the version again without a controlled reproduction.
- The recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` (at `stash@{0}`) **remains untouched**; the 11 older stashes are also unchanged.
- Schema reconciliation of `orders-service/prisma/schema.prisma` after the earlier `db pull` overwrite is still incomplete (not in this unit's edit surfaces).
- R1–R8 remain open; the next unit is a disposable test database plus behavior-first real DB/TCP integration tests.
- The four unrelated untracked ODD documents remain out of scope.

### L02 — 2026-12-12 — unit A commit bypass authorization (one-time, local only)

- Hook blocker evidence: the parent's unit A commit attempt was refused by the `gga` pre-commit hook with exit 1 because the OpenCode CLI binary was not found — `~/.opencode/bin` contains only `opencode2` and `opencode-v2.3.0.bak`, so no review model produced a verdict. Nothing was committed; the working tree remains intact.
- Human decision (project owner): **"Autorizar bypass puntual"** — one-time `--no-verify` for this unit's local commit only, on the local branch `feat/orders-confirm-stock-decrement`. No push; the GitHub remote (production/VPS) stays untouched.
- Recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` (at `stash@{0}`) remains untouched.

### L03 — 2026-12-12 (executed 2026-12-14) — unit B attempt 2: non-destructive Prisma migration history on both local dev DBs

Blocker from attempt 1: `npx prisma migrate deploy` failed with **P3005** ("The database is not empty") on both local databases — `agua_orders` (7 tables: CART, CART_ITEM, ORDER, ORDER_COMMAND_JOB, ORDER_HISTORY, ORDER_ITEM, PEDIDO_COUNTER) and `agua_products` (3 tables: CATEGORIA, MARCA, PRODUCTO), neither having a `_prisma_migrations` table. `agua_products` also carried a never-applied tracked migration `0001_add_impuestos` whose `ALTER TABLE "PRODUCTO" ADD COLUMN "porcentaje_iva"/"porcentaje_impuestos"` statements were already present in the live DB, so that migration could never execute.

Coordinator decision (option C, non-destructive reconciliation only): generate a baseline from the **live** database of each service, mark baselines (and the already-satisfied `0001_add_impuestos`) as applied, then deploy only the genuinely new migrations. No `migrate reset`/`migrate dev`, no `db push`, no `db pull`, no `DROP`/`TRUNCATE`. No commit, push, PR or merge; GitHub remote (production/VPS) untouched; recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` untouched.

Pre-flight (read-only) confirmed prior evidence unchanged: `agua_orders` had exactly the 7 prior tables; `agua_products` had the 3 prior tables and `PRODUCTO` already contained `porcentaje_iva` and `porcentaje_impuestos`.

Baselines generated from the live DBs (`prisma migrate diff --from-empty --to-url <live DB> --script`):
- `MicroServices/orders-service/prisma/migrations/0000_baseline/migration.sql` — 179 lines, 7 `CREATE TABLE` (CART, CART_ITEM, ORDER, ORDER_COMMAND_JOB, ORDER_HISTORY, ORDER_ITEM, PEDIDO_COUNTER); no `IDEMPOTENCY_KEY`, no `IdempotencyStatus`.
- `MicroServices/products-service/prisma/migrations/0000_baseline/migration.sql` — 107 lines, 3 `CREATE TABLE` (CATEGORIA, MARCA, PRODUCTO), including the existing `porcentaje_iva`/`porcentaje_impuestos` columns; no `STOCK_ADJUSTMENT_RECEIPT`.

Commands and observed results:
- `DATABASE_URL=.../agua_orders npx prisma migrate resolve --applied 0000_baseline` → exit 0, "Migration 0000_baseline marked as applied."
- `DATABASE_URL=.../agua_products npx prisma migrate resolve --applied 0000_baseline` → exit 0, "Migration 0000_baseline marked as applied."
- `DATABASE_URL=.../agua_products npx prisma migrate resolve --applied 0001_add_impuestos` → exit 0, "Migration 0001_add_impuestos marked as applied."
- `DATABASE_URL=.../agua_orders npx prisma migrate deploy` → exit 0, 2 migrations found, applied exactly `20261212143113_add_idempotency_key`.
- `DATABASE_URL=.../agua_products npx prisma migrate deploy` → exit 0, 3 migrations found, applied exactly `20261212143200_add_stock_adjustment_receipt`; `0001_add_impuestos` did NOT execute.

Final migration history (`select migration_name, finished_at from _prisma_migrations order by started_at`):
- `agua_orders`: `0000_baseline` (2026-12-14 21:34:29.775056-03), `20261212143113_add_idempotency_key` (2026-12-14 21:34:37.129153-03).
- `agua_products`: `0000_baseline` (2026-12-14 21:34:32.868958-03), `0001_add_impuestos` (2026-12-14 21:34:33.946663-03), `20261212143200_add_stock_adjustment_receipt` (2026-12-14 21:34:40.047508-03).

Post-verification (read-only): `agua_orders` now has the 7 prior tables + `IDEMPOTENCY_KEY` + `_prisma_migrations` (9 relations, none lost); enum type `IdempotencyStatus` exists in `agua_orders` (`pg_type`); `agua_products` has the 3 prior tables + `STOCK_ADJUSTMENT_RECEIPT` + `_prisma_migrations` (5 relations, none lost).

Sanity suites (no behavior change in this unit, so no RED/GREEN cycle applies):
- `cd MicroServices/orders-service && npx jest --runInBand --testPathIgnorePatterns="src/confirmation.real.integration"` → exit 0, 19 suites / 206 tests passed (0 failed).
- `cd MicroServices/products-service && npx jest --runInBand` → exit 0, 14 suites / 121 tests passed (0 failed).

Open / unchanged: R1–R8 remain open for real DB/TCP integration evidence and cross-service recovery; this unit only establishes migration history. Prisma 5.21.0 pinning review flag, incomplete `orders-service/prisma/schema.prisma` reconciliation after the earlier `db pull`, the retained src-root `src/confirmation.real.integration.spec.ts`, the retained recovery stash, and the four unrelated untracked ODD documents all remain untouched.

Commit slice: ~1187 authored changed lines in 2 commits on this branch since main; delivery shape to be decided by the owner at publishing time; GitHub remote untouched.

### L04 — 2026-12-14 — unit C: disposable-DB behavior-first integration spec (RED blocked)

Rewrote the retained unsafe src-root experiment `MicroServices/orders-service/src/confirmation.real.integration.spec.ts` with corrected relative imports, a `RUN_REAL_DB_TESTS=1` whole-spec skip guard, and a disposable DB URL guard that refuses any database whose name is not `agua_orders_test` (override via `ORDERS_TEST_DATABASE_URL` or `DATABASE_URL`). Removed `any` and broad vendor-scoped DELETE statements. Added test-support helpers under `MicroServices/orders-service/src/test-support/`: `test-database.ts` (URL validation + env configuration) and `order-fixtures.ts` (per-run UUID order/key INSERTs and cleanup limited to the run's order IDs at `afterAll`). No production code, schema, migration, or config file was modified; no commit, push, PR, or merge; recovery stash untouched.

Disposable databases (created new in this unit; no operations on `agua_orders`/`agua_products` except read-only SELECTs):
- `docker compose exec -T postgres psql -U postgres -c 'create database agua_orders_test'` → exit 0, `CREATE DATABASE`.
- `docker compose exec -T postgres psql -U postgres -c 'create database agua_products_test'` → exit 0, `CREATE DATABASE`.
- `cd MicroServices/orders-service && DATABASE_URL='postgresql://postgres:postgres@localhost:5433/agua_orders_test' npx prisma migrate deploy` → exit 0; applied `0000_baseline` and `20261212143113_add_idempotency_key`; `agua_orders_test` rebuilt from migrations from scratch.
- `cd MicroServices/products-service && DATABASE_URL='postgresql://postgres:postgres@localhost:5433/agua_products_test' npx prisma migrate deploy` → exit 1, `P3018` on `0001_add_impuestos`: `ERROR: column "porcentaje_iva" of relation "PRODUCTO" already exists` (code 42701). Cause: generated `0000_baseline` already contains `porcentaje_iva`/`porcentaje_impuestos`, so the tracked `0001_add_impuestos` cannot execute on a fresh DB. `agua_products_test` is left partially migrated (`0000_baseline` applied, `0001_add_impuestos` failed, `STOCK_ADJUSTMENT_RECEIPT` absent). This is an open migration-chain blocker outside this unit's allowed edit surfaces.

RED/GREEN evidence on disposable `agua_orders_test`:
- `cd MicroServices/orders-service && RUN_REAL_DB_TESTS=1 DATABASE_URL='postgresql://postgres:postgres@localhost:5433/agua_orders_test' ./node_modules/.bin/jest --runInBand src/confirmation.real.integration.spec.ts` → exit 1; Test Suites: 1 failed; Tests: 6 failed, 2 passed, 8 total. All 6 failures share one production defect: `PrismaOrdersRepository.findByIdForUpdate` (`MicroServices/orders-service/src/orders/orders.repository.ts:282`) runs `SELECT * FROM "ORDER" WHERE id = ${orderId} FOR UPDATE` through `$executeRaw`, producing `PrismaClientKnownRequestError` code `42883`: `operator does not exist: uuid = text`. That blocks success, replay, active-fence, insufficient-stock FAILED, AMBIGUOUS, and foreign-vendor tests. The 2 compensation tests passed (they enter via an existing seeded key and do not call `findByIdForUpdate`). No assertion was weakened; GREEN requires a one-line `::uuid` cast in `orders.repository.ts` (outside unit C allowed surfaces) and `prisma migrate deploy` remains RED for products until the duplicate migration chain is repaired. Run cleanup left `agua_orders_test` with `ORDER` count 0 and `IDEMPOTENCY_KEY` count 0.

Default-suite parity (without `RUN_REAL_DB_TESTS`):
- `cd MicroServices/orders-service && ./node_modules/.bin/jest --runInBand` → exit 0; Test Suites: 1 skipped, 19 passed, 19 of 20 total; Tests: 8 skipped, 206 passed, 214 total (spec skipped; 206/0).
- `cd MicroServices/products-service && ./node_modules/.bin/jest --runInBand` → exit 0; Test Suites: 14 passed; Tests: 121 passed, 0 failed.

Owner decisions recorded: the unit B commit remains postponed until the human repairs the `opencode` binary so the `gga` pre-commit hook works again (`Primero arreglo gga, después commit`). GitHub remote and the recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` remain untouched. R1–R8 remain open; R1 products fresh-DB migration evidence failed, and real-DB order confirmation is RED on the missing UUID cast.

### L05 — 2026-12-14 — unit C continuation: UUID cast fix, migration repair, RED→GREEN

Coordinator widened unit C allowed edit surfaces to include `orders.repository.ts` and the products baseline migration (plus the existing spec/test-support/ODD paths). No other files were touched; no commit, push, or stash operation.

Production defect and fix:
- `MicroServices/orders-service/src/orders/orders.repository.ts:282` (`findByIdForUpdate`) changed `WHERE id = ${orderId} FOR UPDATE` to `WHERE id = ${orderId}::uuid FOR UPDATE` — minimal parameter cast for the real PostgreSQL UUID column. Scanned the whole repository file for raw queries: this was the only `$executeRaw`/`$queryRaw` occurrence, so no other query needed a UUID cast.

Products migration chain repair:
- `MicroServices/products-service/prisma/migrations/0000_baseline/migration.sql` no longer defines `porcentaje_iva`/`porcentaje_impuestos` in `PRODUCTO`; those two columns remain supplied by `0001_add_impuestos`. The live dev DB `agua_products` was read-only/untouched.
- Dropped and recreated only the disposable DB: `docker compose exec -T postgres psql -U postgres -c 'DROP DATABASE agua_products_test'` → `DROP DATABASE`; `... -c 'CREATE DATABASE agua_products_test'` → `CREATE DATABASE`.
- `cd MicroServices/products-service && DATABASE_URL='postgresql://postgres:postgres@localhost:5433/agua_products_test' npx prisma migrate deploy` → exit 0; applied all 3 migrations cleanly (`0000_baseline`, `0001_add_impuestos`, `20261212143200_add_stock_adjustment_receipt`). Read-only table check: `CATEGORIA,MARCA,PRODUCTO,STOCK_ADJUSTMENT_RECEIPT,_prisma_migrations`.

RED → GREEN evidence:
- RED (pre-fix, L04): `RUN_REAL_DB_TESTS=1 ... jest ... src/confirmation.real.integration.spec.ts` → 6 failed / 2 passed / 8 total, all 6 on Prisma error 42883 `operator does not exist: uuid = text`.
- GREEN (post-fix): same command → exit 0; Test Suites: 1 passed; Tests: 8 passed, 8 total. Covers success/IDEMPOTENCY_KEY CONFIRMED, same-key replay, active-order fence second-key IN_PROGRESS, 409 FAILED release, AMBIGUOUS timeout fence, COMPENSATED stable compensation key, COMPENSATION_AMBIGUOUS, and foreign-vendor rejection. Cleanup left `agua_orders_test` with `ORDER` count 0 and `IDEMPOTENCY_KEY` count 0.

Parity (without `RUN_REAL_DB_TESTS`):
- `cd MicroServices/orders-service && ./node_modules/.bin/jest --runInBand` → exit 0; 1 skipped, 19 passed (19/20 suites); 8 skipped, 206 passed, 214 total.
- `cd MicroServices/products-service && ./node_modules/.bin/jest --runInBand` → exit 0; 14 suites passed; 121 tests passed.

Unit B commit note: unit B was committed as `3502d2e` with the `gga` hook active (`opencode` binary restored via symlink; hook passed with no matching reviewable file types in that slice). GitHub remote and recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` remain untouched.

### L06 — 2026-12-14 — unit C follow-up: gga review findings on test slice

- Dead-code finding (REAL, fixed): `MicroServices/orders-service/src/test-support/test-database.ts:2` exported `PRODUCTS_TEST_DATABASE_NAME` with no references anywhere. Removed it. Grepped every export in both `test-support/` files across `MicroServices/orders-service/src`: no other truly unreferenced export was found (remaining exports are referenced internally or imported by the spec).
- False positive (documented, no change): reviewer claimed `products/product-catalog.port.ts` did not export the symbols imported by the spec. Verified false: the staged index version contains the exports (11 added lines; `git diff --cached HEAD`), while the reviewer received no content for that file. Spec imports and the port file were left untouched.
- Review model notes: two 401 failures (`openai/gpt-6-sol`, `nvidia/nemotron-3-ultra` failed auth); `opencode-go/kimi-k3.1-pro` produced the review. Nonblocking follow-up flagged by that review: deprecated `GoogleLoginRequest`/`GoogleLoginResponse` in `packages/contracts/src/dto/auth.dto.ts` to be removed someday (outside unit C scope).
- Re-verification after removal:
  - `cd MicroServices/orders-service && RUN_REAL_DB_TESTS=1 DATABASE_URL='postgresql://postgres:postgres@localhost:5433/agua_orders_test' ./node_modules/.bin/jest --runInBand src/confirmation.real.integration.spec.ts` → exit 0; 1 suite passed; 8 tests passed / 8 total.
  - `cd MicroServices/orders-service && ./node_modules/.bin/jest --runInBand` → exit 0; 1 skipped, 19 passed (19/20 suites); 8 skipped, 206 passed, 214 total.
  - `cd MicroServices/products-service && ./node_modules/.bin/jest --runInBand` → exit 0; 14 suites passed; 121 tests passed.
- No commit/push; disposable DBs unchanged; recovery stash untouched.

### L07 — 2026-12-14 — unit D: revert of the Prisma 5.21.0 downgrade

Owner decision: **'Revert del downgrade'**. The 5.21.0 pinning introduced by the paused WIP rested on a false diagnosis (the real defect was a test-fixture bug — the invalid `cliente-test-id` UUID — already fixed in unit C). Target state = HEAD declarations: both services resolve `prisma`/`@prisma/client` to 5.22.0, same as the untouched `usuario-service`. Risk class: item 5 (dependency pin revert + lockfile change).

Restored per file (exact before → after lines; scope limited to the three manifests in the allowed edit surfaces):
- `MicroServices/orders-service/package.json`:
  - `"@prisma/client": "5.21.0",` → `"@prisma/client": "^5.0.0",` (line 36)
  - `"prisma": "5.21.0",` → `"prisma": "^5.0.0",` (line 50)
- `MicroServices/products-service/package.json`:
  - `"@prisma/client": "5.21.0",` → `"@prisma/client": "^5.0.0",` (line 26)
  - `"prisma": "5.21.0",` → `"prisma": "^5.0.0",` (line 40)
- `package.json` (root): removed the two WIP-added Prisma pin blocks entirely — `"overrides": { "prisma": "5.21.0", "@prisma/client": "5.21.0" }` and `"devDependencies": { "@prisma/client": "5.21.0", "prisma": "5.21.0" }`. HEAD had neither block; the file is now byte-identical to HEAD.

Inspection evidence (step 1, pre-edit): the WIP diff in all three manifests contained only these Prisma lines — no non-Prisma manifest change existed to preserve. Post-edit verification: `git diff HEAD -- package.json MicroServices/orders-service/package.json MicroServices/products-service/package.json` → exit 0, **empty output** (0 remaining diff lines in all three files); `git diff HEAD --exit-code -- package.json` → exit 0.

Not run by this writer (parent-owned follow-up): no `pnpm install`, no lockfile edit — `pnpm-lock.yaml` is still the WIP-regenerated one and `node_modules` still holds 5.21.0. The parent runs the install (which must resolve `prisma`/`@prisma/client` back to 5.22.0 per the HEAD resolutions, as in `usuario-service`) and the re-verification suites afterwards. No commit, push, PR or merge; remote (production/VPS) untouched; recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` untouched; no test or build was run for this manifest-only revert.

### L08 — 2026-12-14 — unit D correction: parent completed the lockfile/node_modules realignment

Correction to L07's final sentence ("`pnpm-lock.yaml` is still the WIP-regenerated one and `node_modules` still holds 5.21.0"): that statement described the state at the moment the writer finished and is **superseded by this entry**. The parent completed the realignment afterwards:

- `pnpm-lock.yaml` restored to HEAD (via `git checkout`) and realigned with `npx -y pnpm@12.3.4 install` (corepack cache is broken and was left untouched); `prisma generate` run in both `orders-service` and `products-service`.

Verified end state: manifests and `pnpm-lock.yaml` identical to HEAD with `prisma`/`@prisma/client` resolving to **5.22.0** everywhere (same as the untouched `usuario-service`); `orders-service` suite 206/206 passed; `products-service` suite 121/121 passed; guarded real-DB spec (`RUN_REAL_DB_TESTS=1`) 8/8 passed; `prisma migrate status` up to date on both dev databases.

An independent verifier confirmed all 6 claims. No commit, push, PR or merge; remote (production/VPS) and the recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` remain untouched.

### L09 — 2026-12-14 — owner workflow directive: front/back separation and publishing gate

Owner directive recorded verbatim (Spanish, unedited):

> si aca debo ponerte al dia tenemos el frontend dentro del repo pero esta separado del main y en develop esta el front end los dos desplegados en vps, actualmente estamos trabajando en una rama que salio de main y solo trabajamos sobre el backend, nada de front, que esta en develop sino recuerdo mal. debemos mantener esta separacion por el momento hasta que saniemos eso mas prolijo. actualmente tenemos una rama grande que salio de main y debemos probar todos lo cambio de las ultima semana ya que fueron arreglos que se pidieron. un vez termiado el bakcend probaremos levantando el bakcend en local y lo probaremos desde el front consumiendo el backend local si todo va bien uniremos todo bajo confirmacion mia.

Operative rules (English summary):

1. **Front/back separation is intentional.** The frontend lives inside this repo but is kept out of `main`; `develop` carries it (`packages/frontend/` exists on `develop`, absent from `main`). The owner reports **both `main` and `develop` are deployed on the VPS**, so pushing or merging to either happens only under the owner's explicit confirmation.
2. **This branch is backend-only.** Verified: `git diff --name-only main...HEAD` touches only `MicroServices/orders-service/**`, `MicroServices/products-service/**`, `packages/contracts/src/dto/products.dto.ts` and `odd/tasks/**` — zero frontend paths.
3. **Keep the separation in place** until the owner decides to clean it up properly; do not consolidate front and back now.
4. **Next phase after the backend slices:** test the full branch delta (atomic stock adjust `625eae3` plus its staged remainder, the order-confirmation WIP, and the saneamiento commits `5f0684d..90f1b67`). Last week's requested fixes are already in `main`: merge-base is `272c04a`, `main` equals `origin/main`, and the branch is 6 commits ahead. Then lift the backend locally and validate it from the frontend consuming the local backend; merge everything only under the owner's explicit confirmation.
5. **VPS deployment state is unverified.** No deploy record exists in the repo (no deploy scripts, docs or tags). The owner asked about it and was told how to read the deployed SHA on the VPS; until then treat `main`/`develop` deployment as owner-reported, not verified.

No code, test, manifest or schema change in this entry; documentation-only append. No commit, push, PR or merge.

### L10 — 2026-12-14 — unit E1-fix: IdempotencyKey → Order named relations + alignment migration

gga pre-commit AI review REJECTED slice E1 with this finding (quoted): "IdempotencyKey.orderId and activeOrderId reference Order, but the candidate adds only scalar UUIDs. Define named @relation(...) fields with fields/references and corresponding back-relations on Order. Keep only cross-service references, such as vendedorId, as scalar UUIDs." The review was correct for the same-DB references; `vendedorId` remains a scalar UUID (cross-service reference to VENDEDOR).

Physical FK facts (pre-fix, from `prisma/migrations/20261212143113_add_idempotency_key/migration.sql` and read-only `agua_orders` `pg_constraint`): only ONE FK existed — `IDEMPOTENCY_KEY_orderId_fkey` on column `"orderId"` → `"ORDER"("id")` `ON DELETE RESTRICT ON UPDATE CASCADE`. `activeOrderId` had NO foreign key, only unique index `IDEMPOTENCY_KEY_activeOrderId_key`. Actual schema fields: `orderId String @db.Uuid` (NOT NULL, no `@map`) and `activeOrderId String? @unique @db.Uuid` (no `@map`); physical columns are camelCase.

Schema fix in `MicroServices/orders-service/prisma/schema.prisma`:
- `IdempotencyKey.order Order @relation("IdempotencyKeyOrder", fields: [orderId], references: [id], onDelete: Restrict, onUpdate: Cascade, map: "IDEMPOTENCY_KEY_orderId_fkey")`
- `IdempotencyKey.activeOrder Order? @relation("IdempotencyKeyActiveOrder", fields: [activeOrderId], references: [id], map: "IDEMPOTENCY_KEY_activeOrderId_fkey")` (Prisma default `ON DELETE SET NULL ON UPDATE CASCADE`)
- Back-relations on `Order`: `idempotencyKeys IdempotencyKey[] @relation("IdempotencyKeyOrder")` and `activeIdempotencyKey IdempotencyKey? @relation("IdempotencyKeyActiveOrder")`.

Intermediate STOP evidence: after the relation edit, `prisma migrate diff --from-url .../agua_orders --to-schema-datamodel prisma/schema.prisma --script` was non-empty. The mapped `orderId` relation cancelled the pre-edit `DROP CONSTRAINT "IDEMPOTENCY_KEY_orderId_fkey"`; remaining statements were `ALTER TABLE "IDEMPOTENCY_KEY" ALTER COLUMN "id" DROP DEFAULT;`, `ALTER COLUMN "updated_at" DROP DEFAULT;` (pre-existing drift: hand-written migration had `gen_random_uuid()`/`CURRENT_TIMESTAMP` defaults vs Prisma `uuid()`/`@updatedAt`) and `ADD CONSTRAINT "IDEMPOTENCY_KEY_activeOrderId_fkey" FOREIGN KEY ("activeOrderId") REFERENCES "ORDER"("id") ON DELETE SET NULL ON UPDATE CASCADE;`. Coordinator authorized one alignment migration.

New migration `MicroServices/orders-service/prisma/migrations/20261214230000_align_idempotency_key_defaults_fk/migration.sql` contains exactly these three statements (no other DDL):
- `ALTER TABLE "IDEMPOTENCY_KEY" ALTER COLUMN "id" DROP DEFAULT;`
- `ALTER TABLE "IDEMPOTENCY_KEY" ALTER COLUMN "updated_at" DROP DEFAULT;`
- `ALTER TABLE "IDEMPOTENCY_KEY" ADD CONSTRAINT "IDEMPOTENCY_KEY_activeOrderId_fkey" FOREIGN KEY ("activeOrderId") REFERENCES "ORDER"("id") ON DELETE SET NULL ON UPDATE CASCADE;`

Validation evidence:
- `cd MicroServices/orders-service && npx prisma validate` → exit 0, schema valid.
- `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/agua_orders npx prisma migrate deploy` → exit 0; applied exactly `20261214230000_align_idempotency_key_defaults_fk` (3 migrations found).
- `npx prisma migrate diff --from-url "postgresql://postgres:postgres@localhost:5433/agua_orders" --to-schema-datamodel prisma/schema.prisma --script` → exit 0; empty script (`-- This is an empty migration.`, zero DDL statements).
- Disposable test DB replay: dropped/recreated `agua_orders_test` (`DROP DATABASE`, `CREATE DATABASE`) and `DATABASE_URL=.../agua_orders_test npx prisma migrate deploy` → exit 0; applied `0000_baseline`, `20261212143113_add_idempotency_key`, `20261214230000_align_idempotency_key_defaults_fk` cleanly.
- `npx prisma generate` (orders-service) → exit 0, Prisma Client v5.22.0 generated to `./src/generated/prisma`.
- `npx jest --runInBand --testPathIgnorePatterns="src/confirmation.real.integration"` → exit 0; Test Suites 19 passed / 19; Tests 206 passed / 206 (`prisma/schema.spec.ts` passed unchanged).
- `RUN_REAL_DB_TESTS=1 DATABASE_URL=postgresql://postgres:postgres@localhost:5433/agua_orders_test ./node_modules/.bin/jest --runInBand src/confirmation.real.integration.spec.ts` → exit 0; 1 suite passed; 8 passed / 8 total.

Recorded nonblocking follow-ups from the gga review (debt, NOT fixed in this unit): pre-existing `OrderCommandJob.order_id` remains a scalar UUID; pre-existing unnamed `@relation()` fields; dead deprecated Google login contracts; `AdminGenerateResetTokenRequest.userId` in request body. No commit, push, PR or merge; `agua_orders` touched only by the authorized migration deploy, `agua_products` untouched, no `migrate reset`/`db push`/`db pull`; recovery stash untouched.

### L11 — 2026-12-15 — unit E2-fix: gga blocking SOLID findings on the orders confirmation slice

gga pre-commit AI review REJECTED the orders confirmation implementation slice with 5 blocking findings (all valid per `AGENTS.md`). Behavior-preserving refactor only: confirmation public behavior and RPC error semantics are byte-identical; no assertion weakened.

Findings and fixes:
1. `orders.service.ts:21` (DIP) — `OrdersServiceRepository` used `Pick<PrismaOrdersRepository, ...>`. Fixed: contract restored to `Pick<OrdersRepository, ...>` (abstract interface in `orders.repository.ts`), and the service now injects the new `ORDERS_REPOSITORY_PORT` token (`orders.repository.ts`) instead of the concrete class token.
2. `orders.service.ts:24,30` (ISP) — `findByIdForUpdate` / `updateStatusWithTx` (never called by `OrdersService`) removed from its Pick; they stay confined to the confirmation port (`OrderConfirmationTransaction`) and the infrastructure-facing `ConfirmationRepository`.
3. `orders.service.ts:38` (dead code) — unused `PrismaService` constructor param and import removed, together with the `prisma`/`mockTx`/`mockIdempotencyKey` scaffolding that existed only for it in the `OrdersService` describe block.
4. `order-confirmation.service.ts:26` (DIP) — the business service no longer injects `PrismaService` and no longer imports `Prisma`, `Prisma.TransactionClient`, `PrismaService`, `IdempotencyStatus` (generated) or `PrismaClientKnownRequestError`. New port `MicroServices/orders-service/src/orders/order-confirmation.repository.port.ts` (`ORDER_CONFIRMATION_REPOSITORY_PORT`, domain enum `ConfirmationAttemptStatus`, `ConfirmationAttemptConflictError`, `ConfirmationAttemptRecord`, `OrderConfirmationRepositoryPort` + `OrderConfirmationTransaction` unit-of-work: `lockOrderById`, `findAttemptByKey`, `findActiveAttemptByOrder`, `findUnresolvedAttemptByOrder`, `createAttempt`, `updateAttempt`, `updateOrderStatus`; non-tx `findOrderById`, `findAttemptByKey`, `findActiveAttemptByOrder`, `reacquireFailedAttempt`, `beginCompensation`, `transitionAttempt`, `runInTransaction`). New Prisma adapter `MicroServices/orders-service/src/orders/prisma-order-confirmation.repository.ts` owns `$transaction`, the unresolved-status list, Prisma↔domain status mapping, and translates P2002 into `ConfirmationAttemptConflictError` (same catch semantics as before). `OrdersModule` registers `PrismaOrderConfirmationRepository` + `{ provide: ORDER_CONFIRMATION_REPOSITORY_PORT, useExisting: PrismaOrderConfirmationRepository }` and `{ provide: ORDERS_REPOSITORY_PORT, useExisting: PrismaOrdersRepository }`.
5. `orders.service.spec.ts:24` (dead code) — unused `vendedorUserId` removed from the `OrdersService` describe block.

Spec wiring changes (no assertions altered):
- `orders.service.spec.ts`: `OrdersService` constructed without `prisma`; its repository mock narrowed to the 7-op abstract Pick; `OrderConfirmationService` constructed with `new PrismaOrderConfirmationRepository(prisma, ordersRepository)` (both construction sites), so all existing Prisma-level call-shape assertions still hold.
- `MicroServices/orders-service/src/confirmation.real.integration.spec.ts` (coordinator-approved surface widening, provider registration only, +4 lines): imports `PrismaOrderConfirmationRepository` and `ORDER_CONFIRMATION_REPOSITORY_PORT`; adds `PrismaOrderConfirmationRepository` and `{ provide: ORDER_CONFIRMATION_REPOSITORY_PORT, useExisting: PrismaOrderConfirmationRepository }` to the TestingModule providers.

Verification:
- `cd MicroServices/orders-service && npx tsc --noEmit` → exit 0.
- `cd MicroServices/orders-service && npx jest --runInBand --testPathIgnorePatterns="src/confirmation.real.integration"` → exit 0; Test Suites 19 passed / 19; Tests 206 passed / 206.
- `cd MicroServices/orders-service && RUN_REAL_DB_TESTS=1 DATABASE_URL=postgresql://postgres:postgres@localhost:5433/agua_orders_test ./node_modules/.bin/jest --runInBand src/confirmation.real.integration.spec.ts` → exit 0; 1 suite passed; Tests 8 passed / 8 (all 8 confirmation scenarios unchanged). No disposable-DB recreation was needed.

Recorded nonblocking gga follow-ups (NOT fixed in this unit): deprecated `GoogleLogin` dead code; `orders-create.worker` manual `IORedis`/`Worker` instantiation; three usuario-`*-resolver` adapters with manual `ClientProxyFactory`. No commit, push, PR or merge; `agua_orders`/`agua_products` dev DBs untouched; recovery stash untouched.

### L12 — 2026-12-15 — unit E2-fix follow-up: gga findings on the confirmation adapter (DIP + ISP)

gga pre-commit AI review on the L11 refactor left 2 blocking findings on `MicroServices/orders-service/src/orders/prisma-order-confirmation.repository.ts:47` (both valid per `AGENTS.md`). Behavior-preserving only; confirmation semantics and RPC errors unchanged; no assertion weakened.

Findings and fixes:
1. (DIP) The adapter injected the concrete `PrismaOrdersRepository` class token. Fixed: it now injects the new `CONFIRMATION_ORDER_PORT` token; the concrete class appears only in the `OrdersModule` provider binding `{ provide: CONFIRMATION_ORDER_PORT, useExisting: PrismaOrdersRepository }`.
2. (ISP) The adapter depended on the full `ConfirmationRepository` (order-command + listing ops) while using only `findById`, `findByIdForUpdate`, `updateStatusWithTx`. Fixed: new narrowed port `ConfirmationOrderPort` in `order-confirmation.repository.port.ts` with exactly those three operations (signatures identical to today's), plus the opaque Prisma-free handle type `ConfirmationOrderTransaction` (branded interface). Both `PrismaOrderConfirmationRepository` and its `PrismaOrderConfirmationTransaction` now consume `ConfirmationOrderPort`; the only engine→handle conversion is a single private helper `asConfirmationOrderTransaction(tx)` inside the adapter. `ConfirmationRepository` in `orders.repository.ts` is unchanged and remains the Prisma-facing interface implemented by `PrismaOrdersRepository`.

Files changed (this unit):
- `MicroServices/orders-service/src/orders/order-confirmation.repository.port.ts`: added `CONFIRMATION_ORDER_PORT`, `ConfirmationOrderTransaction`, `ConfirmationOrderPort`.
- `MicroServices/orders-service/src/orders/prisma-order-confirmation.repository.ts`: injects `CONFIRMATION_ORDER_PORT` as `ConfirmationOrderPort` (repository + transaction adapter); dropped the `PrismaOrdersRepository`/`ConfirmationRepository` imports.
- `MicroServices/orders-service/src/orders/orders.module.ts`: added the `CONFIRMATION_ORDER_PORT` provider binding.
- `MicroServices/orders-service/src/orders/orders.service.spec.ts`: confirmation describe's repository mock narrowed to `jest.Mocked<ConfirmationOrderPort>` (3 ops; the 10 unused ops were dead scaffolding).
- `MicroServices/orders-service/src/confirmation.real.integration.spec.ts`: added `CONFIRMATION_ORDER_PORT` provider registration to the TestingModule (provider line only).

Verification:
- `cd MicroServices/orders-service && npx tsc --noEmit` → exit 0.
- `cd MicroServices/orders-service && npx jest --runInBand --testPathIgnorePatterns="src/confirmation.real.integration"` → exit 0; Test Suites 19 passed / 19; Tests 206 passed / 206.
- `cd MicroServices/orders-service && RUN_REAL_DB_TESTS=1 DATABASE_URL=postgresql://postgres:postgres@localhost:5433/agua_orders_test ./node_modules/.bin/jest --runInBand src/confirmation.real.integration.spec.ts` → exit 0; 1 suite passed; Tests 8 passed / 8 (disposable DB not recreated).

Nonblocking gga follow-ups remain recorded-not-fixed (see L11). No commit, push, PR or merge; dev DBs read-only; recovery stash untouched.

### L13 — 2026-12-15 — unit E2-fix: LSP stock-adjustment contract on incrementStock (compensation ambiguity misclassified)

gga behavioral finding (quoted, valid): "`MicroServices/orders-service/src/products/tcp-product-catalog.adapter.ts:84` — LSP / StockAdjustmentPort behavioral contract. `incrementStock()` directly rethrows `catalogError()`, mapping timeouts, 5xx responses, and connection failures to `ServiceUnavailableException` instead of `StockAdjustmentTimeoutError` or `StockAdjustmentOutcomeUnknownError`. Consequently, `OrderConfirmationService.executeCompensation()` treats an uncertain compensation as a confirmed rejection, records REQUIRES_COMPENSATION, and rethrows—even though the increment may have committed remotely. Apply the same uncertain-outcome mapping used by `adjustStock()`, and add compensation tests for timeout, 5xx, and connection-reset failures."

LSP consequence: `StockAdjustmentPort` has two operations with the same behavioral contract (a possibly-committed remote write must surface as an uncertain outcome, never as a definite rejection). `incrementStock` violated the contract, so the confirmation flow could not distinguish "compensation rejected" from "compensation outcome unknown", classifying an ambiguous compensation as a confirmed rejection (`REQUIRES_COMPENSATION` + rethrow) instead of `COMPENSATION_AMBIGUOUS`.

RED evidence (tests added first, before any production change):
`cd MicroServices/orders-service && npx jest --runInBand src/products/tcp-product-catalog.adapter.spec.ts src/orders/orders.service.spec.ts` → exit 1; Test Suites 2 failed / 2; Tests **6 failed, 93 passed, 99 total**. Exact failures:
- `TcpProductCatalogAdapter › preserves an RxJS compensation timeout as an uncertain outcome` → `Expected constructor: StockAdjustmentTimeoutError / Received constructor: ServiceUnavailableException ("Product catalog is unavailable")`.
- `TcpProductCatalogAdapter › maps a compensation failure {"message":"Server error","statusCode":500} with the same uncertain-outcome contract as a decrement` → `Expected constructor: StockAdjustmentOutcomeUnknownError / Received constructor: ServiceUnavailableException`.
- `TcpProductCatalogAdapter › maps a compensation failure [Error: ECONNRESET] with the same uncertain-outcome contract as a decrement` → same mismatch.
- `OrderConfirmationService › confirm with stock decrement › records COMPENSATION_AMBIGUOUS, never a confirmed rejection, when compensation fails with an uncertain {timeout|5xx response|connection reset}` (3 end-to-end cases through the real TCP adapter) → `Received promise rejected instead of resolved` (the adapter threw ServiceUnavailableException, so confirm rejected instead of returning COMPENSATION_AMBIGUOUS).
The related `{statusCode: 409}` compensation case (confirmed rejection → ConflictException) and the port-level `records COMPENSATION_AMBIGUOUS when compensation outcome is unknown` unit test passed before the fix, confirming only the uncertain-outcome mapping was wrong.

GREEN fix (no duplicated logic):
- `MicroServices/orders-service/src/products/tcp-product-catalog.adapter.ts`: extracted the shared private `sendStockAdjustment(productItems, operation, user, idempotencyKey, timeoutMs)` used by BOTH `adjustStock` (DECREMENT) and `incrementStock` (INCREMENT), plus a shared `stockAdjustmentError(error)` helper (TimeoutError → `StockAdjustmentTimeoutError`; `catalogError` → if `ServiceUnavailableException` then `StockAdjustmentOutcomeUnknownError`; otherwise the mapped client error). Delta validation still runs before the RPC in both operations. No other behavior, payload or identity change.

Tests added (no assertion weakened):
- `MicroServices/orders-service/src/products/tcp-product-catalog.adapter.spec.ts`: `preserves an RxJS compensation timeout as an uncertain outcome`; `maps a compensation failure %p with the same uncertain-outcome contract as a decrement` (409 → ConflictException, 500 → StockAdjustmentOutcomeUnknownError, ECONNRESET → StockAdjustmentOutcomeUnknownError).
- `MicroServices/orders-service/src/orders/orders.service.spec.ts` (`OrderConfirmationService` describe): port-level `records COMPENSATION_AMBIGUOUS when compensation outcome is unknown instead of a confirmed rejection`, plus `records COMPENSATION_AMBIGUOUS, never a confirmed rejection, when compensation fails with an uncertain %s` through the real `TcpProductCatalogAdapter` for timeout, 5xx response and connection reset (asserts COMPENSATION_AMBIGUOUS result, `data: { status: COMPENSATION_AMBIGUOUS }` recorded, and that REQUIRES_COMPENSATION was never written).

Verification:
- `cd MicroServices/orders-service && npx tsc --noEmit` → exit 0.
- `cd MicroServices/orders-service && npx jest --runInBand --testPathIgnorePatterns="src/confirmation.real.integration"` → exit 0; Test Suites 19 passed / 19; Tests **214 passed / 214** (206 prior + 8 added: 4 adapter, 4 confirmation).
- `cd MicroServices/orders-service && RUN_REAL_DB_TESTS=1 DATABASE_URL=postgresql://postgres:postgres@localhost:5433/agua_orders_test ./node_modules/.bin/jest --runInBand src/confirmation.real.integration.spec.ts` → exit 0; 1 suite passed; Tests 8 passed / 8.

Nonblocking gga follow-ups remain recorded-not-fixed (see L11/L12). No commit, push, PR or merge; dev DBs read-only; recovery stash untouched.

### L14 — 2026-12-15 — unit E2-fix: DIP finding on CommonModule exports (+ one gga false positive recorded)

gga DIP finding (quoted, valid): "`MicroServices/orders-service/src/common/common.module.ts:39` — DIP: The candidate exports the concrete `TcpProductCatalogAdapter` and low-level `PRODUCT_CATALOG_CLIENT`, exposing transport implementation details and allowing consumers to bypass the abstract ports. Keep both internal to the module and export only `PRODUCT_CATALOG_PORT`, `SCOPED_PRODUCT_CATALOG_PORT`, and `STOCK_ADJUSTMENT_PORT` for catalog access."

Fix: exports array changed from `[PrismaService, TcpProductCatalogAdapter, PRODUCT_CATALOG_CLIENT, PRODUCT_CATALOG_PORT, SCOPED_PRODUCT_CATALOG_PORT, STOCK_ADJUSTMENT_PORT, CLOCK]` to exactly `[PrismaService, PRODUCT_CATALOG_PORT, SCOPED_PRODUCT_CATALOG_PORT, STOCK_ADJUSTMENT_PORT, CLOCK]`. Providers and all other behavior unchanged; `TcpProductCatalogAdapter` and `PRODUCT_CATALOG_CLIENT` remain module-internal (still declared as providers and used by `useExisting` bindings). Pre-edit grep confirmed no production file outside `common.module.ts` imports either symbol (only two spec files instantiate the adapter class directly, which remains legitimate). No test changes needed; this is a non-testable export-surface change, so no RED/GREEN cycle applies.

gga false positive recorded (no change made): the claim that `ConfirmationOrderTransaction` is an unused import at `MicroServices/orders-service/src/orders/prisma-order-confirmation.repository.ts:17` is wrong — it is referenced at line 123 (`asConfirmationOrderTransaction(this.tx)` in `lockOrderById`), line 180 (same helper in `updateOrderStatus`) and line 186 (return type of the `asConfirmationOrderTransaction` helper), with line 187 casting to it. `npx tsc --noEmit` (with `noUnusedLocals` in effect) exits 0, confirming the import is used.

Verification:
- `cd MicroServices/orders-service && npx tsc --noEmit` → exit 0.
- `cd MicroServices/orders-service && npx jest --runInBand --testPathIgnorePatterns="src/confirmation.real.integration"` → exit 0; Test Suites 19 passed / 19; Tests 214 passed / 214.
- `cd MicroServices/orders-service && RUN_REAL_DB_TESTS=1 DATABASE_URL=postgresql://postgres:postgres@localhost:5433/agua_orders_test ./node_modules/.bin/jest --runInBand src/confirmation.real.integration.spec.ts` → exit 0; 1 suite passed; Tests 8 passed / 8.

Nonblocking gga follow-ups remain recorded-not-fixed (see L11–L13). No commit, push, PR or merge; dev DBs read-only; recovery stash untouched.

### L15 — 2026-12-15 — unit E2-fix: identity fixtures in the confirmation spec (AUTH_USER.id vs domain ids)

gga identity finding (quoted, valid): "`MicroServices/orders-service/src/orders/orders.service.spec.ts:502` — Identidad / IDs consistentes. The new test fixture aliases the domain `vendedorId` as `vendedorUserId`, then uses it interchangeably for JWT `userId` and `OrderRecord.vendedorId`; another new case passes `clienteId` as JWT `userId`. This conflates AUTH_USER.id with domain profile IDs. Use distinct authentication and domain IDs, with the resolver mock explicitly mapping one to the other."

Fixture fix in the `OrderConfirmationService` describe block of `MicroServices/orders-service/src/orders/orders.service.spec.ts` (fixtures only; no assertion weakened, test count unchanged):
- Removed the `const vendedorUserId = vendedorId;` alias. New distinct identities: `clienteUserId = 'cliente-user-1'` (AUTH_USER.id), `vendedorUserId = 'vendedor-user-1'` (AUTH_USER.id, JWT `sub`), `vendedorId = 'vendedor-1'` (VENDEDOR.id domain profile).
- `orderRecord()` now uses `usuarioId: clienteUserId` (ORDER.usuario_id stores AUTH_USER.id) and `vendedorId` (domain) — previously `clienteId` was used as both an AUTH_USER.id and a `clienteId`-named value.
- All `orderRecord({ ..., vendedorId: vendedorUserId })` fixtures (30 occurrences) now pass the domain `vendedorId`; `vendedorUser()` keeps returning the JWT `vendedorUserId`.
- The `vendedorProfileResolver.resolveVendedorIdByAuthUserId` mock is now an explicit mapping: it accepts only `vendedorUserId` and returns the domain `vendedorId` (throws on any other auth id), mirroring the pre-confirmation pattern (`resolveVendedorIdByAuthUserId` called with the auth id, returning `'domain-vendedor-1'`).
- The CLIENTE-role rejection case now passes the explicit auth identity `clienteUserId` as JWT `userId`.
- The deterministic fallback key assertion (`orderId:userId`) updated to the real auth identity `order-1:vendedor-user-1` in its three expected call shapes (production behavior unchanged; the key is derived from the JWT `sub`).

Coordinator decision recorded: the gga OCP finding about `OrdersService.confirm()` removal is resolved structurally by the parent merging the controller slice into this same commit so the tree keeps compiling; NO delegate method was added to `OrdersService`.

Verification:
- `cd MicroServices/orders-service && npx tsc --noEmit` → exit 0.
- `cd MicroServices/orders-service && npx jest --runInBand --testPathIgnorePatterns="src/confirmation.real.integration"` → exit 0; Test Suites 19 passed / 19; Tests 214 passed / 214.
- `cd MicroServices/orders-service && RUN_REAL_DB_TESTS=1 DATABASE_URL=postgresql://postgres:postgres@localhost:5433/agua_orders_test ./node_modules/.bin/jest --runInBand src/confirmation.real.integration.spec.ts` → exit 0; 1 suite passed; Tests 8 passed / 8.

Nonblocking gga follow-ups remain recorded-not-fixed (see L11–L14). No commit, push, PR or merge; dev DBs read-only; recovery stash untouched.

### L16 — 2026-12-15 — session pause checkpoint (resume 2026-12-16)

Documentation-only append; no code, test, schema or manifest change; no commit, push, PR or merge. GitHub remote (production/VPS) untouched, zero push, per owner rule.

1. **Branch state.** Branch `feat/orders-confirm-stock-decrement`, **11 commits ahead of `origin/main`** (merge-base `272c04a`), HEAD `ef95384`. Commits, newest first: `ef95384` docs, `08dff08` products stock controller, `db51ad4` orders confirmation wired, `0e82ef8` stock adapter, `6d2b5ea` contracts, `90f1b67` Prisma revert docs, `d438758` real-DB spec, `49f3c63` baseline fix, `3502d2e` migration history, `5f0684d` cleanup docs, `625eae3` atomic stock. Reported working tree clean. **All commits passed the `gga` pre-commit hook**: the `opencode` binary was restored via symlink `~/.opencode/bin/opencode -> opencode-v2.3.0.bak`; review model `opencode-go/kimi-k3.1-pro` works, while `openai/gpt-6-sol` and `nvidia/nemotron-3-ultra` return 401.
   Observed at append time (added by the writer of this entry): `git status --short` shows `M pnpm-lock.yaml`, `M pnpm-workspace.yaml` and untracked `packages/frontend/`, all outside this documentation unit's edit surface and left untouched; the "working tree clean" value above is the coordinator's checkpoint statement and these three entries must be reconciled before tomorrow's steps.

2. **Verification state (last observed, all green).** contracts build clean; orders suite 214/214 (plus guarded real-DB spec 8/8 against disposable `agua_orders_test`); products 121/121; usuario 320/320; entregas 60/60; notifications 49/49; gateway 167 passed / 1 skipped.

3. **Local stack.** `orders-service` and `products-service` images were rebuilt from this branch. `gateway`, `usuario-service`, `entregas-service` and `notifications-service` images were 2 months stale; a background rebuild was **RUNNING at session end** (`docker compose build gateway usuario-service entregas-service notifications-service` + `docker compose up`) — **not yet verified**.

4. **Owner E2E test in progress.** Frontend served from a `/tmp` worktree: `git worktree add /tmp/aguaFress-front frontPlanB`; `pnpm --filter @agua/frontend start:local` → `http://localhost:4200`, with `environment.local.ts` → `apiBaseUrl http://localhost:3000`. **Owner correction recorded:** the real frontend branch is **`frontPlanB`** (identical to `origin/frontPlanB`, tip `009f9a1`, 77 commits ahead of the frontend in `develop`) — **not `develop`** as first assumed. Frontend dev server was left running at session end; `/tmp/aguaFress-front` is disposable.

5. **Cart bug reported by owner — root caused, fix pending verification.** Symptom: `'Custom Id cannot contain :'` in gateway logs. Cause: the stale 2-month-old gateway image predates commit `3be1f71` (2026-10-29, `fix(gateway): accept BullMQ-safe order job ids`), which replaced the colon-containing jobId builder `orders.create:${clienteId}:${vendedorId}:${idempotencyKey}` with a sha256-hashed colon-free id. It is **not** a regression of the 11 branch commits (none touch the gateway). Next step: after the rebuild finishes, the owner retests cart add → confirm order; the error is expected to be gone.

6. **Next steps for tomorrow.** (a) Verify the rebuild finished and containers are healthy (`/api/health` 200). (b) Owner retests the cart/checkout flow from `http://localhost:4200` (the `local` banner confirms the local backend). (c) DB checks on `IDEMPOTENCY_KEY` / `STOCK_ADJUSTMENT_RECEIPT`. (d) Owner decides merge/publish — requires explicit confirmation; record the deployed SHA per the proposed deployment log.

Recorded debts still open: `prisma db push --accept-data-loss` in 3 Dockerfiles; generated Prisma client tracked in `orders-service/src/generated`; `GoogleLogin` dead code in `packages/contracts`; gga 401 models; recovery stash `6b9a386e4f220c32160de7b34296d558388b6284` retained at `stash@{0}`; AG-224 pre-deploy verification (GH #126 approved); AG-230 needs approval; `/tmp/aguaFress-front` worktree is disposable.

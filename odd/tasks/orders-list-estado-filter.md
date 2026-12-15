# Orders list: filtro por estado

## Objective

Implementar el filtro `estado` de `orders.list` de punta a punta: validación del enum, scoping por rol, aplicación en Prisma y documentación OpenAPI. Cierra la parte backend pendiente de #120 y el remanente de #99.

## Problem

`OrderListFilters.estado` ya está declarado en `packages/contracts`, pero el controller no lo lee, el service no lo propaga y el repository no lo aplica. El front no puede filtrar server-side y hoy lo hace client-side sobre una página, lo que da resultados incompletos.

## Scope

In scope:

- `MicroServices/orders-service/src/orders/orders.dto.ts`: parser de query `estado`.
- `orders.controller.ts`: leer `estado` del query y pasarlo al service.
- `orders.service.ts`: propagar `estado` por los cuatro caminos de rol.
- `orders.repository.ts`: aplicar `estado` en `where` y en `count` de todos los listados.
- Tests de controller, service y repository.
- `MicroServices/gateway/src/docs/openapi-spec.service.ts`: actualizar `orders.list` (query params, paginación, schema de respuesta) y sus tests.

Out of scope:

- Filtro client-side del frontend.
- Otros filtros (`vendedorId`, búsqueda, etc.).
- Cambios de stock, avatar, tokens o impersonación.
- Push, PR o merge.

## Constraints

- Mantener el patrón TCP actual: `orders.list` recibe query strings y el service resuelve el alcance por rol.
- `estado` inválido debe responder `BadRequestException`; vacío/ausente se trata como `undefined`.
- `clienteUserId` sigue siendo un filtro exclusivo de `VENDEDOR`.
- `CLIENTE` siempre lista sus propios pedidos; `SUPER_ADMIN` lista todos.
- La paginación es count-based: `total` y `totalPages` deben reflejar el filtro aplicado.
- No tocar `packages/frontend/` (artefactos de `frontPlanB`) ni los `odd/tasks/*.md` no relacionados.
- TDD no está configurado en el proyecto; los tests se escriben junto con el código.

## Tasks

- [x] T1. Agregar parser `readOptionalOrderEstadoQuery` (o equivalente) en `orders.dto.ts`, validando contra `OrderEstado`.
- [x] T2. En `orders.controller.ts`, leer `payload.query?.estado` y pasarlo a `ordersService.list`.
- [x] T3. En `orders.service.ts`, recibir `estado` y propagarlo a los cuatro caminos: cliente, vendedor, vendedor+cliente y super_admin.
- [x] T4. En `orders.repository.ts`, agregar `estado` al `where` de `findMany`, `findManyForCliente` y `findManyForVendedorScoped`; el `count` debe usar el mismo `where`.
- [x] T5. Tests: válido, inválido, ausente, scoping por rol, combinación `estado` + `clienteUserId`, `total` filtrado.
- [x] T6. OpenAPI: `orders.list` con `page`, `limit`, `clienteUserId`, `estado`, `paginated: true`, descripción correcta y schema de respuesta acorde a `OrderListResponseV2`.
- [x] T7. Verificación completa.

## Verification

```bash
pnpm build:contracts
pnpm --filter @agua/orders-service test
pnpm --filter @agua/gateway test
```

## Follow-ups

- [x] Limpiar deuda preexistente detectada por GGA en `openapi-spec.service.ts`: `inferMethod()` sin uso, parámetro `tcpPattern` sin uso y schemas `PaginationRequest` / `PaginatedResponse` sin referencia.

## Progress

- Rama: `fix/orders-list-estado-filter` desde `main`.
- Estado: implementado, verificado y commiteado.
- Commit: `cba850f` — `feat(orders): add estado filter to orders list`.
- Review: GGA `STATUS: PASSED` (deepseek-v4-pro).
- Ruta: delegated writer.
- TDD: no configurado; tests obligatorios junto al código.
- Verificación 2026-12-08:
  - `pnpm build:contracts` → OK.
  - `pnpm --filter @agua/orders-service test` → 19 suites, 171 tests, 0 fallos.
  - `pnpm --filter @agua/gateway test` → 10 suites passed + 1 skipped, 167 tests passed + 1 skipped, 0 fallos.

## Log

- 2026-12-15 — Resolución del merge `fix/orders-list-estado-filter` → `main` (merge en curso, sin commit).
  - Conflictos (UU): `orders.repository.ts` y `orders.controller.spec.ts`. `orders.repository.spec.ts`, `orders.dto.ts`, `orders.controller.ts`, `orders.service.ts` y los docs OpenAPI de gateway auto-mergearon limpios y sin costuras.
  - `orders.repository.ts`: el filtro `estado` se integró dentro de la estructura post-refactor de main — se conservan `ORDERS_REPOSITORY_PORT`, `ConfirmationRepository` y las firmas transaccionales; `findMany`, `findManyForCliente`, `findManyForVendedor` y `findManyForVendedorCliente` reciben `estado?` y aplican `estadoFilter(estado)` en el mismo `where` del `count`. No se perdió código de confirmación ni lógica de filtrado.
  - `orders.controller.spec.ts`: unión de ambos conjuntos de tests. Se mantiene la estructura post-refactor (`ordersService` + `confirmationService` inyectado aparte, aserción `confirmationService.confirm(user, id, idempotencyKey)`) y se agregaron los 4 tests de `estado` del branch adaptados a `ordersService.list(user, page, limit, clienteUserId, estado)`.
  - Verificación: `npx tsc --noEmit` → exit 0; suite por defecto (`--testPathIgnorePatterns="src/confirmation.real.integration"`) → 19 suites, 226 tests, 0 fallos; spec real-DB (`RUN_REAL_DB_TESTS=1`) → 8/8; gateway `npx jest --runInBand` → 10 suites passed + 1 skipped, 167 tests passed + 1 skipped, 0 fallos.
  - Nota: el índice de git sigue marcando ambos archivos como UU porque el `git add` queda reservado al padre; no quedan marcadores de conflicto en el working tree.

- 2026-12-15 — Re-resolución de la misma resolución de merge tras rechazo GGA por OCP (mismo merge en curso, sin commit).
  - Hallazgo GGA (verbatim): 'MicroServices/orders-service/src/orders/orders.repository.ts:108-112 — OCP: interfaces must be extended, not modified. The candidate changes four existing exported OrdersRepository method signatures by adding estado, also altering the inherited ConfirmationRepository contract. Optional parameters are not safe here: an older implementation can remain structurally compatible while silently ignoring the filter and returning unfiltered results. Preserve the existing port and introduce an extended contract, for example OrdersRepositoryV2 extends OrdersRepository with separate filtered-list methods, implemented by PrismaOrdersRepository and injected into OrdersService.'
  - Diseño V2 (extender, no modificar):
    - `OrdersRepository` restaurado con sus firmas originales sin `estado`: `findMany(page, limit)`, `findManyForCliente(clienteUserId, page, limit)`, `findManyForVendedor(vendedorId, page, limit)`, `findManyForVendedorCliente(vendedorId, clienteUserId, page, limit)`. `ConfirmationRepository extends OrdersRepository` queda intacto.
    - Nuevo contrato `OrdersRepositoryV2 extends OrdersRepository` con métodos separados: `findManyFiltered(page, limit, estado?)`, `findManyForClienteFiltered(clienteUserId, page, limit, estado?)`, `findManyForVendedorFiltered(vendedorId, page, limit, estado?)`, `findManyForVendedorClienteFiltered(vendedorId, clienteUserId, page, limit, estado?)`.
    - Token nuevo `ORDERS_REPOSITORY_V2_PORT = 'ORDERS_REPOSITORY_V2_PORT'`; binding en `orders.module.ts`: `{ provide: ORDERS_REPOSITORY_V2_PORT, useExisting: PrismaOrdersRepository }` (además del binding V1 existente).
    - `PrismaOrdersRepository implements ConfirmationRepository, OrdersRepositoryV2`: los 4 métodos V1 delegan en los V2 con `estado` ausente; `findManyForVendedorScoped` conserva el filtro `estadoFilter(estado)` en el mismo `where` del `count`.
    - `OrdersService` inyecta además `ORDERS_REPOSITORY_V2_PORT` (tipado `Pick<OrdersRepositoryV2, *Filtered>`); `list()` usa los métodos V1 cuando `estado` es `undefined` y los V2 filtrados cuando está presente (Scopes: cliente, vendedor, vendedor+cliente, super_admin). El controller no cambia: sigue pasando `estado`.
  - Specs: `orders.repository.spec.ts` invoca las variantes `*Filtered` en los 4 tests de `estado` (mismas aserciones de `where`/`count`); `orders.service.spec.ts` añade el mock del puerto V2, los 4 tests de `estado` afirman llamadas a `*Filtered` y no-llamadas a los métodos V1 equivalentes, y los tests sin `estado` afirman las firmas originales sin parámetro extra.
  - Verificación: `npx tsc --noEmit` → exit 0; suite por defecto (`--testPathIgnorePatterns="src/confirmation.real.integration"`) → 19 suites, 226/226 tests, 0 fallos; spec real-DB (`ORDERS_TEST_DATABASE_URL=…/agua_orders_test RUN_REAL_DB_TESTS=1`) → 8/8; gateway `npx jest --runInBand` → 10 suites passed + 1 skipped, 167 passed + 1 skipped, 0 fallos.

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

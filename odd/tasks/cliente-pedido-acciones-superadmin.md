# Cliente pedido acciones + paneles super-admin

## Objective

Completar en el frontend cuatro capacidades que el backend ya expone: cancelar un pedido pendiente propio del cliente, repetir un pedido re-agregando sus ítems al carrito, las pantallas de super-admin (dashboard de métricas, auditoría y gestión de clientes) y corregir la recarga del perfil de admin tras guardar.

## Problem

1. El detalle de pedido del cliente es solo lectura: no ofrece cancelar un pedido propio en estado `PENDIENTE`, pese a que `orders.cancel` existe y lo permite.
2. No hay forma de repetir un pedido: hay que re-armar el carrito a mano. No existe endpoint de repetición, pero `cart.items/add` re-valida precio, stock y proveedor al re-agregar.
3. El home de super-admin es estático: solo enlaza vendedores. El backend ya expone `super_admin.dashboard`, `super_admin.audit_log` y `clientes.list`, pero no hay pantallas (y falta el contrato de auditoría).
4. Al guardar el perfil de admin, el backend responde un objeto parcial (sin `email`/`role`) y el front reemplaza el perfil completo, dejando Email/Rol vacíos en pantalla.

## Why

Todo es trabajo frontend sobre contratos ya desplegados en `main`. El punto 1 original (paginación real) se pospone hasta atacar el backend (filtro de estado server-side, AG-228), como pidió el usuario.

## Scope

In scope: los cuatro frentes arriba, sobre la rama `feat/cliente-pedido-acciones-superadmin` desde `frontPlanB`.

Out of scope: paginación real (punto 1), filtro de estado server-side, descuento de stock, retiro de ítem por falta de stock, cualquier cambio de backend, push/merge (regla absoluta del repo).

## Constraints

- SOLID: gateways como contratos (ports), services como implementación HTTP, facades como estado, pages como presentación. No `userId` en body; identidad sale del JWT. Estados con enums (`OrderEstado`), no strings.
- UI en español neutro (tuteo). Código, comentarios y tests en inglés.
- Contratos desde `@agua/contracts`; OCP: no romper tipos existentes, extender con nuevos.
- Conventional commits; sin atribución de IA.
- Commits como work units (comportamiento + tests + docs juntos). El hook GGA pre-commit limita el contexto (~1 MB): commits chicos, un área por commit.

## Decisions

- **Repetir pedido y proveedor**: el carrito está scopeado por `(clienteUserId, vendedorId)`. Al repetir, persistir el proveedor del pedido (`providerStore.save` / `ClienteProviderSelectionService.remember`) antes de agregar y navegar a `/cliente/carrito`, para que la página muestre el carrito correcto (intención del usuario: "cargar sus productos en el carrito").
- **Gestión de clientes**: `clientes.list` devuelve filas crudas sin `email`/`fechaAsignacion`. Tipar la respuesta real y degradar esos campos a "—" en UI (patrón existente en `vendedores-list-page`), sin mentir el tipo.

## Tasks

### T1 — Cancelar pedido cliente (punto 2) — ✅ `a0da4b5`

- [x] Contrato `ClientePedidoCancelGateway` (ISP) + token, en `cliente-pedidos.gateway.ts`.
- [x] `cliente-pedidos.service.ts`: `cancelOrder(request)` → `PATCH /api/v1/orders/cancel` con `{ id, motivo? }`.
- [x] `cliente-pedido-detalle.facade.ts`: estado `cancelling`/`cancelError` + `cancelOrder()`; en `next` actualizar `order` con la respuesta (estado CANCELADO); ante 403 recargar el detalle.
- [x] `cliente-pedido-detalle-page.ts` + `.html`: botón "Cancelar pedido" solo si `estado === PENDIENTE`, diálogo de confirmación (`shared/confirm-dialog`), manejo de error.
- [x] Tests: facade + page (604 tests totales en verde).

### T2 — Repetir pedido cliente (punto 3) — ✅ `e1f8888` + `3059d81`

- [x] Contrato de repetición (ISP) dedicado `cliente-pedido-repeat.gateway.ts`; traduce `productId` (ítem de pedido) → `productoId` (carrito) por ítem.
- [x] Service: re-agrega los ítems vía `POST /api/v1/cart/items/add` con `{ vendedorId, productoId, cantidad }`; reporta por ítem (sin stock / prohibido / inesperado).
- [x] Persistir proveedor del pedido (`ClienteProviderSelectionService.remember`) y navegar a `/cliente/carrito` **solo si todos los ítems se re-agregan**; ante falla parcial, feedback inline por ítem + enlace "Ir al carrito" (decisión de producto: no navegar automáticamente si hay fallas).
- [x] `cliente-pedido-detalle-page`: botón "Repetir pedido" (visible en cualquier estado) + feedback de resultado.
- [x] Tests: service + facade + page.

### T3 — Paneles super-admin (punto 4) — ✅ `8452e7d` `0c58c5f` `2d2a4eb` `7f3b6a0`

- [x] Contrato `AuditLogEntry` + `AuditLogListResponse` (nuevo `audit-log.dto.ts`) y `SuperAdminClienteItemV2`/`SuperAdminClientesResponseV2` (tipos nuevos, OCP).
- [x] `admin-dashboard-page`: métricas de `super_admin.dashboard`.
- [x] `admin-audit-log.service` + `admin-audit-log-page`: listado paginado con filtros de `super_admin.audit_log`.
- [x] `admin-clientes.service` + `admin-clientes-page`: listado paginado con degradación de campos ausentes.
- [x] Rutas en `app.routes.ts` (bloque admin) + enlaces desde `admin-page`.
- [x] Tests: services + pages.

Notas T3 (forzadas por el hook GGA): el contrato de auditoría expone identidad de dominio (`actorUserId`/`email`/`role` con `role: UserRole | null`) y `admin-audit-log.service.ts` adapta el wire (`usuarioId`/`usuarioEmail`/`usuarioRole`) → dominio, según la regla de identidad de AGENTS.md. Fecha de auditoría formateada `YYYY-MM-DD`.

### T4 — Recarga perfil admin (punto 5) — ✅ `a4f82a9`

- [x] Contrato `SuperAdminProfileUpdateResponse` (estrecho: id/nombre/apellido) en `super-admin.dto.ts`.
- [x] `admin-profile.service.ts`: tipar `updateProfile` correctamente.
- [x] `admin-profile-page.ts`: en `next` hace merge (`{...current, nombre, apellido}`) preservando `email`/`role`.
- [x] Test de página/servicio.

## Verification

- `pnpm --filter @agua/contracts build`, `pnpm --filter @agua/frontend build`, y la suite de tests del frontend en verde.
- Revisar que no se toque backend ni se envíe `userId`/`clienteId` en body/query.
- Git diff limpio; commits convencionales por work unit.

## References

- Backend (main): `orders.cancel` (orders.service.ts), `cart.items.add` (cart.service.ts), `super_admin.dashboard`/`audit_log` (super-admin.service.ts / audit-log.service.ts), `clientes.list` (clientes.service.ts).
- Contratos: `packages/contracts/src/dto/{orders.dto.ts, super-admin.dto.ts, common.dto.ts, enums.ts}`.
- Frontend clave: `packages/frontend/src/app/features/cliente/cliente-pedido-detalle-page/*`, `cliente-pedidos.{gateway,service,facade}.ts`, `cliente-carrito-*`, `features/admin/*`, `shared/confirm-dialog/*`.

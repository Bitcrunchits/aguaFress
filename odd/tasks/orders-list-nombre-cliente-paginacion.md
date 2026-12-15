# Orders list: nombre del cliente + paginación server-side

## Objective

Que el vendedor vea el **nombre del cliente** en el listado y detalle de pedidos de forma confiable, y que `orders.list` deje de devolver todo de golpe pasando a **paginación server-side**. El nombre se resuelve y devuelve desde el backend; el frontend deja de hacer el join client-side contra la cartera.

## Problem

1. `Order` no guarda el nombre del cliente. Solo tiene `usuario_id` (`AUTH_USER.id`), no `CLIENTE.id`, y el nombre no vive en el pedido.
2. El frontend resuelve el nombre con un join manual frágil: `orders.list` + `clientes.cartera` en `forkJoin`, matcheando `OrderResponse.clienteId` (AUTH_USER.id) contra la cartera (`vendedor-pedidos-names.ts`, `listCarteraForLookup`).
3. Ese join degrada a "Cliente no disponible" cuando: el cliente no está en la cartera activa (`CARTERA_FILTER` exige `cartera.some({ activo: true })`), la cartera supera 500 filas (`CARTERA_LOOKUP_LIMIT`), o el request de cartera falla (`catchError(() => of([]))`).
4. `orders.list` no tiene `page`/`limit`: devuelve todos los pedidos del rol y el front pagina client-side (`PAGE_SIZE = 10`).

## Why

El contrato ya anticipó la solución: `OrderListResponse` en `packages/contracts/src/dto/orders.dto.ts` declara `clienteNombre?` y `clienteApellido?` (presente en **ambas** ramas, `main` y `frontPlanB`). Falta implementarlo en el backend y consumirlo en el front. Resolver el nombre server-side elimina la dependencia frágil de la cartera activa y centraliza la identidad cartera↔orders (raíz del AG-207).

## Current evidence

- `Order` (orders-service schema) tiene `usuario_id` y `vendedor_id`, sin campos de nombre; `OrderItem`/`CartItem` **sí** snapshotean `nombre` (producto). El nombre del cliente es la única identidad sin snapshot.
- `orders.list` (`orders.service.ts`) mapea por rol sin paginación: `findManyForCliente`, `findManyForVendedor`, `findMany`. `main` ya tiene el filtro `clienteUserId` (`findManyForVendedorCliente`) para vendedores, pero **no** `page`/`limit` ni resolución de nombre.
- Nota de contexto (Engram #644/#646, jul-2026): hubo trabajo previo documentado de "paginación + sanitización de identidad" en `orders.list`, pero el código actual de `main` **no** lo contiene (solo el filtro `clienteUserId`). El contrato `OrderListFilters`/`OrderListResponse` sí está en contracts, pero el backend no lo implementa.
- El `orders-service` ya resuelve el vendedor por `AUTH_USER.id` via `VendedorProfileResolverPort` + `UsuarioVendedorProfileResolverAdapter` (TCP `vendedores.resolve_profile_id`). No existe equivalente para el cliente.
- El `TcpAuthenticatedUser` solo trae `userId`/`email`/`role`; el job asíncrono `order-create-job.processor.ts` arma un user sintético con `email: ''`. El nombre **no viaja** por TCP ni en el JWT hacia orders-service.
- `main` **no** tiene `packages/frontend`; `frontPlanB` sí (`packages/contracts`, `packages/frontend`, `packages/documentacion`).
- Divergencia de ramas: `main` 13 commits adelante, `frontPlanB` 121 commits adelante del merge-base `47ab42a`. `packages/contracts` difiere entre ambas (products.dto, super-admin.dto, user.dto, enums).

## Scope

In scope:

1. `usuario-service`: endpoint TCP `clientes.resolve_profile_name` (espejo de `vendedores.resolve_profile_id`) que devuelva `{ nombre, apellido }` desde `CLIENTE` por `auth_user_id`.
2. `orders-service`: nuevo `ClienteProfileResolverPort` + adapter TCP.
3. `orders-service`: paginar `orders.list` (`page`/`limit` count-based, scope por rol) — punto #2 de AG-217.
4. `orders-service`: enriquecer la respuesta con `clienteNombre`/`clienteApellido` (usando el campo ya existente en `OrderListResponse`).
5. `contracts`: ajustar/confirmar `OrderListResponse` y `OrderListFilters` para la respuesta paginada con nombre.
6. `frontend`: consumir `clienteNombre`/`clienteApellido` y la paginación server-side; eliminar el join de cartera.
7. Tests + specs en los tres servicios y en el front.

Out of scope:

- Descuento de stock al confirmar (AG-217 #1).
- Avatar de cliente backend (AG-217 #3; su front ya es AG-216).
- Tokens por rol (AG-217 #4).
- Crear PRs, pushear ramas remotas o mergear a `develop` (regla absoluta del repo).

## Constraints

- **Dos frentes de rama**: backend desde `main` (exclusivamente backend), frontend desde `frontPlanB`.
- **Contratos (Opción B elegida)**: el ajuste de `packages/contracts` se **duplica** en ambas ramas en vez de forzar un merge `main → frontPlanB` previo. Riesgo aceptado: divergencia silenciosa del contrato; mitigación = las issues AG-222/AG-223 referencian el campo y ambas ramas parten del mismo `OrderListResponse` ya existente.
- Identidad: `OrderResponse.clienteId` mantiene semántica legacy (`AUTH_USER.id`); los campos de nombre se agregan como nuevos (OCP), no se renombra ni rompe `clienteId`.
- Los cambios de ruta pasan por el gateway action registry; no se cambia el transporte.
- Conventional Commits; sin atribución de IA.
- Commits como work units: comportamiento + tests + docs juntos.

## Delivery strategy

- **Backend** (AG-217 #2 + AG-207) implementa contrato + nombre + paginación en `orders.list`.
- **Frontend** (AG-222 nombre, AG-223 paginación) consume el contrato.
- Estrategia elegida para el contrato: **Opción B** (duplicar ajuste en ambas ramas).

## Tasks

### Frente backend — rama desde `main`

- [ ] B1 — `usuario-service`: agregar `@MessagePattern('clientes.resolve_profile_name')` + método en `clientes.service.ts` que resuelva `{ nombre, apellido }` por `auth_user_id` (espejo de `vendedores.resolve_profile_id`).
- [ ] B2 — `orders-service`: crear `cliente-profile-resolver.port.ts` (espejo de `vendedor-profile-resolver.port.ts`).
- [ ] B3 — `orders-service`: crear `usuario-cliente-profile-resolver.adapter.ts` (espejo del adapter vendedor) y registrarlo en `orders.module.ts`.
- [ ] B4 — `orders-service`: paginar `orders.list` con `page`/`limit` count-based y scope por rol (AG-217 #2).
- [ ] B5 — `orders-service`: resolver y devolver `clienteNombre`/`clienteApellido` en la respuesta paginada (batch de nombres para evitar N+1).
- [ ] B6 — `contracts`: confirmar/ajustar `OrderListResponse` + `OrderListFilters` para la respuesta paginada con nombre.
- [ ] B7 — Tests + specs backend (usuario-service, orders-service, contracts).

### Frente frontend — rama desde `frontPlanB`

- [ ] F1 — Consumir `clienteNombre`/`clienteApellido` en `vendedor-pedidos-page` y `vendedor-pedido-detalle-page` (AG-222).
- [ ] F2 — Eliminar el `forkJoin` de cartera y los helpers obsoletos (`vendedor-pedidos-names.ts`, `listCarteraForLookup`/`mapRawToV2`).
- [ ] F3 — Consumir paginación server-side en `vendedor-pedidos.service.ts` + `vendedor-pedidos-page` (AG-223).
- [ ] F4 — Duplicar el ajuste de `contracts` en `frontPlanB` (Opción B).
- [ ] F5 — Tests + specs frontend.

## Verification

- Backend: unit + integration tests de los servicios; spec de paginación (count total, scope por rol, no filtrar por cliente ajeno).
- Frontend: specs de página y servicio con la respuesta paginada; caso "cliente sin nombre" degrada a fallback sin romper la lista.
- Manual: vendedor ve nombre del cliente en listado y detalle; paginación funciona; el join de cartera ya no se usa.

## References

- GitHub: #99 (AG-207), #111 (AG-217), #116 (AG-223 front), #117 (AG-222 front).
- Ramas: `main` (backend base), `frontPlanB` (frontend base).
- Archivos clave: `MicroServices/orders-service/src/orders/{orders.service.ts, orders.repository.ts, orders.mapper.ts, vendedor-profile-resolver.port.ts, usuario-vendedor-profile-resolver.adapter.ts, orders.module.ts}`, `MicroServices/usuario-service/src/tcp/usuario-domain-tcp.controller.ts`, `packages/contracts/src/dto/orders.dto.ts`, `packages/frontend/src/app/features/vendedor/{vendedor-pedidos-page, vendedor-pedido-detalle-page, vendedor-pedidos-names.ts, vendedor-clientes.service.ts, vendedor-pedidos.service.ts}`.

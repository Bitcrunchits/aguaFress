# Super-admin: menú lateral + productos por vendedor

## Objective

Darle al perfil super-admin un menú lateral con los accesos de administración y una pantalla para ver el catálogo de productos de los vendedores.

## Problem

1. El super-admin navega con el nav superior compartido (solo "Vendedores" y "Perfil") y los 4 accesos (panel, vendedores, clientes, auditoría) viven en cards dentro de `admin-page`. No hay un menú lateral dedicado.
2. El super-admin no tiene pantalla para ver los productos de los vendedores, aunque el backend ya lo permite.

## Why

Todo es frontend puro: el backend ya soporta que super_admin liste el catálogo de cualquier vendedor (`products.list?vendedorId=<id>` con token super_admin → scope null = sin filtro). La superclave/impersonación queda como feature de backend aparte (no en este alcance).

## Scope

In scope (frontend-only, rama `feat/cliente-pedido-acciones-superadmin`):
- Menú lateral condicional solo para super_admin.
- Pantalla "Productos" para ver el catálogo por vendedor.

Out of scope: superclave/impersonación (backend), cualquier cambio de backend, push/merge.

## Constraints

- SOLID; UI español neutro; código/tests inglés; conventional commits; sin atribución de IA.
- El hook GGA limita el contexto (~1MB); `app.routes.ts` arrastra todo `src/app`, así que el commit de rutas va aparte y chico.
- `products.list` es `authRequired:false` pero el gateway extrae el JWT si viene; el interceptor ya adjunta el token, así que super_admin recibe scope null y puede filtrar por `vendedorId` libremente.

## Tasks

### T5 — Menú lateral super-admin — ✅ `b03a105`

- [x] `app-shell.html`: `<aside class="shell__sidenav">` condicional a `superAdminRole` con enlaces a `/admin/panel`, `/admin/vendedores`, `/admin/productos`, `/admin/clientes`, `/admin/auditoria`, `/admin/perfil` (`routerLinkActive`). Quitados los links inline del nav superior (queda "Inicio").
- [x] `app-shell.ts`: sin cambios de campos; `superAdminRole` ya existía.
- [x] `app-shell.scss`: layout flex-row (aside + contenido) solo con sidebar; responsive apila en mobile; estado activo + `focus-visible`.
- [x] `admin-page.html`: simplificado a saludo + puntero al sidebar (eliminado `admin-page.scss` dead code).
- [x] Tests: `app-shell.spec.ts` extendido (nav por rol + describe `AppShell sidenav`).

### T6 — Pantalla "Productos" (catálogo por vendedor) — ✅ `70679c6` `6c4971a` `e2f5b0e`

- [x] `admin-productos.service.ts`: `list({ vendedorId?, page?, limit? })` → GET `/api/v1/products/list` con `HttpParams` (`AdminProductosListFilters` local, sin tocar contracts).
- [x] `admin-productos-page/*`: selector de vendedor (`AdminVendedoresService.list({page:1,limit:100})`, opción "Todos") + tabla (nombre, precioFinal ARS, stock, badge activo, categoría/marca), loading/failed con retry, paginación, signals.
- [x] Ruta `/admin/productos` en `app.routes.ts` (commit aparte) + entrada en el sidebar.
- [x] Tests: service + page (646 tests totales en verde).

### T8 — Componente compartido `app-product-image` (thumbnail/card + lightbox) en admin, vendedor y cliente — ✅ `d70976c` `f3084a4` `009f9a1`

- [x] Extraer a `shared/product-image` un componente `app-product-image` (botón de imagen + lightbox) con inputs `src`, `alt`, `ariaLabel`, `size: 'thumb' | 'card'`.
- [x] Admin: refactorizar `admin-productos-page` para usar el componente (quitar el lightbox inline).
- [x] Vendedor: usar el componente en `productos-page` (thumbnail clickeable, antes no tenía lightbox).
- [x] Cliente: usar el componente en `cliente-catalogo-page` (card image clickeable, antes no tenía lightbox).
- [x] Consolidar estilos (thumb 40×40; card 160px alto) y actualizar specs (658 tests verdes).

### T7 — Thumbnail + lightbox de producto — ✅ `cab9edd`

- [x] Celda "Producto" con thumbnail (40×40) + nombre, espejando el vendedor (`productImageUrl` → `toUploadUrl`).
- [x] Click para ver en grande: lightbox propio (botón thumbnail accesible, `previewImage` signal, cierre por Escape/backdrop/botón "×", `role="dialog"`/`aria-modal`, foco automático en el botón de cierre, stopPropagation en la imagen). Sin dependencias nuevas.
- [x] Tests: thumbnail con/sin imagen, abrir con src correcto, cierre por botón/backdrop/Escape, click sobre la imagen no cierra (653 tests totales).

## Verification

- `pnpm --filter @agua/frontend build` OK.
- `pnpm --filter @agua/frontend test --watch=false --browsers=ChromeHeadless` → 653 verdes.
- `git diff --check` limpio.

## References

- `packages/frontend/src/app/layout/app-shell/*` — shell y nav.
- `packages/frontend/src/app/app.routes.ts` — bloque admin (rutas existentes).
- `packages/frontend/src/app/features/admin/{admin-vendedores.service.ts, admin-page/*, vendedores-list-page/*}` — patrón admin (service plano + signals).
- `packages/frontend/src/app/features/vendedor/vendedor-productos.service.ts` — patrón de `products.list`.
- `packages/contracts/src/dto/products.dto.ts` — `ProductResponse`, `ProductListFilters`.

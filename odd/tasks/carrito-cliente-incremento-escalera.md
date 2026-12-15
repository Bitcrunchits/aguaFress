# Recordatorio — Bug carrito cliente: incremento "escalera"

> Recordatorio para la próxima sesión (mañana). Pendiente de diagnosticar y arreglar.

## Síntoma reportado por el usuario

En el **carrito del cliente** (`/cliente/carrito`), cuando hay **2 o más items** y el usuario presiona el botón **`+`** para incrementar la cantidad de un item, el sistema **no incrementa el item correcto**: empieza a incrementar las cantidades **desde el item de abajo hacia el de arriba, tipo escalera**.

## Estado

- No diagnosticado aún (solo se hizo lectura superficial del código).
- Registrado como recordatorio por pedido explícito del usuario.

## Pistas ya relevadas (lectura, sin tocar nada)

- Template `packages/frontend/src/app/features/cliente/cliente-carrito-page/cliente-carrito-page.html`:
  - `@for (item of cart.items; track item.id)` — el track es por `id` (correcto en apariencia).
  - Botones: `(click)="increaseQuantity(item)"` / `decreaseQuantity(item)` / `removeItem(item)` — pasan el item completo.
- Page `cliente-carrito-page.ts`: `increaseQuantity` → `this.vm.increaseQuantity(item)`.
- Facade `cliente-carrito-detalle.facade.ts`: `increaseQuantity` → `changeQuantity(item, 1)` → `updateQuantity(item, nextQuantity)` → `edicionGateway.updateItem({ cartId, vendedorId, productoId: item.productoId, cantidad })`.
- Backend `orders-service/src/cart/cart.service.ts` `updateItem`: usa `request.productoId` y `replaceItemQuantity(cart.id, product.id, ...)`, donde `replaceItemQuantity` filtra por `{ cart_id, producto_id }` y hace `updateMany`. En apariencia correcto.

## Hipótesis a verificar (no confirmadas)

1. **`track item.id` vs. `track item.productoId`**: `item.id` es el UUID del `CartItem` de Prisma. Si el backend reordena/regenera items (por ejemplo, si el `upsert` en `incrementItemQuantity` o un re-fetch devuelve items en distinto orden, o si los ids cambian entre respuestas), el `track` puede no estabilizar la lista. **El `+` y `−` pasan `item.productoId` al backend, que es lo correcto**, así que el bug de "escalera" puede estar en el render/listado, no en la mutación.
2. **Reordenamiento del array tras cada mutación**: el backend devuelve el carrito completo (`items` en orden de `findByIdOrThrow` → `include: items` sin `orderBy`). Si el orden de `items` no es estable (sin `orderBy: { created_at }`), tras cada `+` la lista puede reordenarse y el usuario percibe que "sube/baja".
3. **Doble render por `aria-live`/signals**: menos probable.

## Próximos pasos (cuando se retome)

1. Reproducir con 2-3 items y logs del payload de `updateItem` (verificar que `productoId` sea el correcto).
2. Verificar el orden de `items` que devuelve `orders-service` (`cart.repository.ts` `findByIdOrThrow` no tiene `orderBy` en el `include`).
3. Confirmar si es bug de front (render/track) o de back (orden/ids inestables).
4. Arreglar y cubrir con test de integración/unitario.

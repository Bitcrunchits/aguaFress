import { randomUUID } from 'node:crypto';
import { MetodoPago, OrderEstado } from '@agua/contracts';
import type { PrismaService } from '../common/prisma.service';
import type { IdempotencyStatus } from '../generated/prisma';

export interface TestOrderItem {
  readonly productoId: string;
  readonly cantidad: number;
}

export interface TestOrderFixture {
  readonly id: string;
  readonly vendedorId: string;
  readonly authUserId: string;
  readonly items: readonly TestOrderItem[];
}

export interface CreateTestOrderOptions {
  readonly vendedorId?: string;
  readonly authUserId?: string;
  readonly estado?: OrderEstado;
  readonly items?: readonly TestOrderItem[];
}

export async function createTestOrder(
  prisma: PrismaService,
  options: CreateTestOrderOptions = {},
): Promise<TestOrderFixture> {
  const id = randomUUID();
  const vendedorId = options.vendedorId ?? randomUUID();
  const authUserId = options.authUserId ?? randomUUID();
  const estado = options.estado ?? OrderEstado.PENDIENTE;
  const items: readonly TestOrderItem[] = options.items ?? [{ productoId: randomUUID(), cantidad: 2 }];

  await prisma.order.create({
    data: {
      id,
      pedido_numero: `T-${id.slice(0, 8)}`,
      usuario_id: randomUUID(),
      vendedor_id: vendedorId,
      direccion_entrega: { calle: 'Test', numero: '123' },
      estado,
      metodo_pago: MetodoPago.CONTRA_ENTREGA,
      total_sin_iva: 100,
      iva: 21,
      total: 121,
      items: {
        create: items.map((item) => ({
          id: randomUUID(),
          producto_id: item.productoId,
          nombre: 'Test Product',
          cantidad: item.cantidad,
          precio_unitario: 33.33,
        })),
      },
      history: {
        create: [{ estado_anterior: null, estado_nuevo: estado, notas: 'Test fixture' }],
      },
    },
  });

  return { id, vendedorId, authUserId, items };
}

export interface SeedIdempotencyKeyInput {
  readonly key: string;
  readonly orderId: string;
  readonly activeOrderId: string | null;
  readonly vendedorId: string;
  readonly status: IdempotencyStatus;
}

export async function seedIdempotencyKey(
  prisma: PrismaService,
  input: SeedIdempotencyKeyInput,
): Promise<{ readonly id: string }> {
  return prisma.idempotencyKey.create({
    data: {
      key: input.key,
      orderId: input.orderId,
      activeOrderId: input.activeOrderId,
      vendedorId: input.vendedorId,
      status: input.status,
    },
    select: { id: true },
  });
}

/** Removes only the rows created by this run, never any pre-existing data. */
export async function cleanupRunFixtures(
  prisma: PrismaService,
  orderIds: readonly string[],
): Promise<void> {
  if (orderIds.length === 0) return;
  await prisma.idempotencyKey.deleteMany({ where: { orderId: { in: [...orderIds] } } });
  await prisma.order.deleteMany({ where: { id: { in: [...orderIds] } } });
}

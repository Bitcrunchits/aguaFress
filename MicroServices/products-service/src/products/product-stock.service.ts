import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AdjustStockItem, AdjustStockRequest, AdjustStockResponse } from '@agua/contracts';
import { PrismaService } from '../common/prisma/prisma.service';

/**
 * Owns atomic inventory adjustments.
 *
 * Kept separate from ProductsService (SRP): product catalog CRUD and
 * transactional stock decrementing change for different reasons and have
 * different callers (orders-service confirmation flow).
 */
@Injectable()
export class ProductStockService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Atomically decrements stock (all-or-nothing).
   * Every item must belong to the authenticated vendor; any failure
   * rolls back the whole transaction.
   */
  async adjustStock(vendedorId: string, dto: AdjustStockRequest): Promise<AdjustStockResponse> {
    const items = this.mergeAdjustStockItems(dto.items);

    return this.prisma.$transaction(async (tx) => {
      const results: AdjustStockResponse['items'] = [];

      for (const item of items) {
        const { count } = await tx.producto.updateMany({
          where: {
            id: item.productoId,
            vendedorId,
            stock: { gte: item.cantidad },
          },
          data: { stock: { decrement: item.cantidad } },
        });

        if (count === 0) {
          const producto = await tx.producto.findUnique({
            where: { id: item.productoId },
            select: { vendedorId: true },
          });

          if (!producto) {
            throw new NotFoundException('Producto no encontrado');
          }

          if (producto.vendedorId !== vendedorId) {
            throw new ForbiddenException('No tenés permiso sobre este producto');
          }

          throw new ConflictException('Stock insuficiente');
        }

        const updated = await tx.producto.findUnique({
          where: { id: item.productoId },
          select: { stock: true },
        });

        if (!updated) {
          throw new NotFoundException('Producto no encontrado');
        }

        results.push({ productoId: item.productoId, stock: updated.stock });
      }

      return { items: results };
    });
  }

  private mergeAdjustStockItems(items: AdjustStockItem[]): AdjustStockItem[] {
    const merged = new Map<string, number>();

    for (const item of items) {
      merged.set(item.productoId, (merged.get(item.productoId) ?? 0) + item.cantidad);
    }

    return Array.from(merged, ([productoId, cantidad]) => ({ productoId, cantidad }));
  }
}

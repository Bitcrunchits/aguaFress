import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { StockAdjustmentOperation, type AdjustStockItem, type AdjustStockRequest, type AdjustStockRequestV2, type AdjustStockResponse } from '@agua/contracts';
import type { Prisma } from '@prisma/client';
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

    return this.prisma.$transaction((tx) => this.applyBatch(tx, vendedorId, items, StockAdjustmentOperation.DECREMENT));
  }

  async adjustStockV2(vendedorId: string, dto: AdjustStockRequestV2): Promise<AdjustStockResponse> {
    const items = this.mergeAdjustStockItems(dto.items).sort((left, right) =>
      left.productoId < right.productoId ? -1 : left.productoId > right.productoId ? 1 : 0,
    );
    const request = JSON.stringify({ operation: dto.operation, items });

    try {
      return await this.prisma.$transaction(async (tx) => {
        // A unique key serializes concurrent attempts before any stock update.
        await tx.stockAdjustmentReceipt.create({
          data: { key: dto.idempotencyKey, vendedorId, request },
        });
        const response = await this.applyBatch(tx, vendedorId, items, dto.operation);
        await tx.stockAdjustmentReceipt.update({
          where: { key: dto.idempotencyKey },
          data: { response: JSON.stringify(response) },
        });
        return response;
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;

      const receipt = await this.prisma.stockAdjustmentReceipt.findUnique({ where: { key: dto.idempotencyKey } });
      if (!receipt || receipt.response === null) {
        // An unobservable outcome must not initiate a second adjustment.
        throw new ServiceUnavailableException('Stock adjustment outcome is unavailable');
      }
      if (receipt.vendedorId !== vendedorId || receipt.request !== request) {
        throw new ConflictException('Idempotency key belongs to another vendor or request');
      }
      return parseReceiptResponse(receipt.response);
    }
  }

  private async applyBatch(
    tx: Prisma.TransactionClient,
    vendedorId: string,
    items: AdjustStockItem[],
    operation: StockAdjustmentOperation,
  ): Promise<AdjustStockResponse> {
    const results: AdjustStockResponse['items'] = [];

    for (const item of items) {
      const isDecrement = operation === StockAdjustmentOperation.DECREMENT;
      const { count } = await tx.producto.updateMany({
        where: {
          id: item.productoId,
          vendedorId,
          ...(isDecrement ? { stock: { gte: item.cantidad } } : {}),
        },
        data: { stock: isDecrement ? { decrement: item.cantidad } : { increment: item.cantidad } },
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
  }

  private mergeAdjustStockItems(items: AdjustStockItem[]): AdjustStockItem[] {
    const merged = new Map<string, number>();

    for (const item of items) {
      const cantidad = (merged.get(item.productoId) ?? 0) + item.cantidad;
      if (!Number.isSafeInteger(cantidad) || cantidad < 1) {
        throw new BadRequestException('Invalid stock adjustment quantity');
      }
      merged.set(item.productoId, cantidad);
    }

    return Array.from(merged, ([productoId, cantidad]) => ({ productoId, cantidad }));
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

function parseReceiptResponse(raw: string): AdjustStockResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ServiceUnavailableException('Invalid stock adjustment receipt');
  }
  if (typeof parsed !== 'object' || parsed === null || !('items' in parsed) || !Array.isArray(parsed.items)
    || !parsed.items.every((item: unknown) => typeof item === 'object' && item !== null
      && 'productoId' in item && typeof item.productoId === 'string'
      && 'stock' in item && typeof item.stock === 'number' && Number.isSafeInteger(item.stock) && item.stock >= 0)) {
    throw new ServiceUnavailableException('Invalid stock adjustment receipt');
  }
  return parsed as AdjustStockResponse;
}

import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { ClientProxy, RpcException } from '@nestjs/microservices';
import { randomUUID } from 'node:crypto';
import { firstValueFrom, timeout } from 'rxjs';
import { StockAdjustmentOperation, type AdjustStockItem as ProductAdjustStockItem } from '@agua/contracts';
import type { TcpAuthenticatedUser } from '../tcp/tcp-payload';
import { PRODUCT_CATALOG_TIMEOUT_MS, StockAdjustmentOutcomeUnknownError, StockAdjustmentTimeoutError, type AdjustStockItem, type ProductSnapshot, type ScopedProductCatalogPort, type StockAdjustmentPort } from './product-catalog.port';

export const PRODUCT_CATALOG_CLIENT = Symbol('orders.product-catalog-client');

// Products resolves the client's portfolio through usuario (2500 ms). Leave
// room for that lookup and for orders to respond before the gateway's 5000 ms.
@Injectable()
export class TcpProductCatalogAdapter implements ScopedProductCatalogPort, StockAdjustmentPort, OnModuleDestroy {
  constructor(@Inject(PRODUCT_CATALOG_CLIENT) private readonly client: ClientProxy) {}

  // Legacy LSP entry: no authenticated user can be supplied here, so the
  // unscoped read fails closed instead of bypassing products-service scoping.
  getSnapshot(_productId: string): Promise<ProductSnapshot> {
    return Promise.reject(new ServiceUnavailableException('Product catalog is unavailable'));
  }

  async getScopedSnapshot(productId: string, user: TcpAuthenticatedUser, timeoutMs = PRODUCT_CATALOG_TIMEOUT_MS): Promise<ProductSnapshot> {
    let response: unknown;
    try {
      response = await firstValueFrom(this.client.send<unknown>('products.get', {
        query: { id: productId },
        body: {},
        user: { sub: user.userId, email: user.email, role: user.role },
        requestId: randomUUID(),
      }).pipe(timeout(Math.min(timeoutMs, PRODUCT_CATALOG_TIMEOUT_MS))));
    } catch (error) {
      throw catalogError(error);
    }

    if (!isSnapshot(response) || response.id !== productId) {
      throw new ServiceUnavailableException('Product catalog returned an invalid snapshot');
    }
    return response;
  }

  async adjustStock(
    items: readonly AdjustStockItem[],
    user: TcpAuthenticatedUser,
    idempotencyKey: string,
    timeoutMs = PRODUCT_CATALOG_TIMEOUT_MS,
  ): Promise<void> {
    const productItems = toProductStockItems(items, StockAdjustmentOperation.DECREMENT);
    await this.sendStockAdjustment(productItems, StockAdjustmentOperation.DECREMENT, user, idempotencyKey, timeoutMs);
  }

  async incrementStock(
    items: readonly AdjustStockItem[],
    user: TcpAuthenticatedUser,
    idempotencyKey: string,
    timeoutMs = PRODUCT_CATALOG_TIMEOUT_MS,
  ): Promise<void> {
    // Compensation: call products.adjust_stock with POSITIVE deltas (increments)
    // using a NEW idempotency key to avoid deduplication with the original decrement.
    // The caller (OrderConfirmationService) already passes items with positive deltas.
    const productItems = toProductStockItems(items, StockAdjustmentOperation.INCREMENT);
    await this.sendStockAdjustment(productItems, StockAdjustmentOperation.INCREMENT, user, idempotencyKey, timeoutMs);
  }

  /**
   * Shared LSP contract for both stock operations: a timeout or an unconfirmed
   * transport/5xx failure may have committed remotely, so it is reported as an
   * uncertain outcome instead of a confirmed rejection.
   */
  private async sendStockAdjustment(
    productItems: readonly ProductAdjustStockItem[],
    operation: StockAdjustmentOperation,
    user: TcpAuthenticatedUser,
    idempotencyKey: string,
    timeoutMs: number,
  ): Promise<void> {
    try {
      await firstValueFrom(this.client.send<unknown>('products.adjust_stock_v2', {
        body: { items: productItems, idempotencyKey, operation },
        user: { sub: user.userId, email: user.email, role: user.role },
        requestId: randomUUID(),
      }).pipe(timeout(Math.min(timeoutMs, PRODUCT_CATALOG_TIMEOUT_MS))));
    } catch (error) {
      throw stockAdjustmentError(error);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.close();
  }
}

function toProductStockItems(items: readonly AdjustStockItem[], operation: StockAdjustmentOperation): ProductAdjustStockItem[] {
  return items.map(({ productId, delta }) => {
    if (!Number.isSafeInteger(delta) || delta === 0 || (operation === StockAdjustmentOperation.DECREMENT ? delta > 0 : delta < 0)) {
      throw new BadRequestException('Invalid stock adjustment delta');
    }
    return { productoId: productId, cantidad: Math.abs(delta) };
  });
}

function isSnapshot(value: unknown): value is ProductSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const product = value as Record<string, unknown>;
  return typeof product.id === 'string' && product.id.trim() !== ''
    && typeof product.vendedorId === 'string' && product.vendedorId.trim() !== ''
    && typeof product.nombre === 'string' && product.nombre.trim() !== ''
    && typeof product.precioFinal === 'number' && Number.isFinite(product.precioFinal) && product.precioFinal >= 0
    && typeof product.stock === 'number' && Number.isSafeInteger(product.stock) && product.stock >= 0
    && typeof product.activo === 'boolean' && typeof product.mostrarPrecio === 'boolean';
}

function stockAdjustmentError(error: unknown): Error {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return new StockAdjustmentTimeoutError();
  }
  const mappedError = catalogError(error);
  if (mappedError instanceof ServiceUnavailableException) {
    return new StockAdjustmentOutcomeUnknownError();
  }
  return mappedError;
}

function catalogError(error: unknown): Error {
  // Nest TCP serializes HttpExceptions as { statusCode, message, error }.
  // Only known client errors cross this boundary; failures remain retryable.
  const payload = error instanceof RpcException ? error.getError() : error;
  const nested = typeof payload === 'object' && payload !== null && 'error' in payload
    && typeof payload.error === 'object' && payload.error !== null ? payload.error : payload;
  if (typeof nested === 'object' && nested !== null && 'statusCode' in nested) {
    const status = nested.statusCode;
    if (status === 409) return new ConflictException('Stock insuficiente');
    if (status === 404) return new NotFoundException('Product was not found');
    if (status === 400) return new BadRequestException('Invalid product request');
    if (status === 403) return new ForbiddenException('Product access denied');
  }
  return new ServiceUnavailableException('Product catalog is unavailable');
}

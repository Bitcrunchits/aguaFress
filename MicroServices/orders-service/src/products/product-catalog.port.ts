import type { TcpAuthenticatedUser } from '../tcp/tcp-payload';

export interface ProductSnapshot {
  readonly id: string;
  readonly vendedorId: string;
  readonly nombre: string;
  readonly precioFinal: number;
  readonly stock: number;
  readonly activo: boolean;
  readonly mostrarPrecio: boolean;
}

export interface AdjustStockItem {
  readonly productId: string;
  readonly delta: number;
}

/** No rejection was confirmed; a stock adjustment may have committed remotely. */
export class StockAdjustmentOutcomeUnknownError extends Error {
  constructor() {
    super('Stock adjustment outcome unknown');
    this.name = StockAdjustmentOutcomeUnknownError.name;
  }
}

export class StockAdjustmentTimeoutError extends StockAdjustmentOutcomeUnknownError {
  constructor() {
    super();
    this.name = StockAdjustmentTimeoutError.name;
  }
}

export interface ProductCatalogPort {
  getSnapshot(productId: string): Promise<ProductSnapshot>;
}

export interface ScopedProductCatalogPort extends ProductCatalogPort {
  getScopedSnapshot(productId: string, user: TcpAuthenticatedUser, timeoutMs?: number): Promise<ProductSnapshot>;
}

export interface StockAdjustmentPort {
  adjustStock(
    items: readonly AdjustStockItem[],
    user: TcpAuthenticatedUser,
    idempotencyKey: string,
    timeoutMs?: number,
  ): Promise<void>;

  /**
   * Increments stock (compensation) for previously decremented items.
   * Uses a NEW idempotency key to avoid deduplication with the original decrement.
   */
  incrementStock(
    items: readonly AdjustStockItem[],
    user: TcpAuthenticatedUser,
    idempotencyKey: string,
    timeoutMs?: number,
  ): Promise<void>;
}

export const PRODUCT_CATALOG_PORT = Symbol.for('orders.product-catalog-port');
export const SCOPED_PRODUCT_CATALOG_PORT = Symbol.for('orders.scoped-product-catalog-port');
export const STOCK_ADJUSTMENT_PORT = Symbol.for('orders.stock-adjustment-port');
export const PRODUCT_CATALOG_TIMEOUT_MS = 4000;

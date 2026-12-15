import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ClientProxy, RpcException } from '@nestjs/microservices';
import { NEVER, of, throwError } from 'rxjs';
import { StockAdjustmentOperation, UserRole } from '@agua/contracts';
import { PRODUCT_CATALOG_TIMEOUT_MS, StockAdjustmentOutcomeUnknownError, StockAdjustmentTimeoutError } from './product-catalog.port';
import { TcpProductCatalogAdapter } from './tcp-product-catalog.adapter';

describe('TcpProductCatalogAdapter', () => {
  const user = { userId: 'auth-cliente-1', email: 'client@test.com', role: UserRole.CLIENTE };
  const snapshot = { id: 'product-1', vendedorId: 'domain-seller-1', nombre: 'Water', precioFinal: 1200, stock: 4, activo: true, mostrarPrecio: true };
  const client = { send: jest.fn(), close: jest.fn().mockResolvedValue(undefined) };
  let catalog: TcpProductCatalogAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    catalog = new TcpProductCatalogAdapter(client as unknown as ClientProxy);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('uses the injected client to send only JWT identity in a scoped products.get query', async () => {
    client.send.mockReturnValue(of(snapshot));
    await expect(catalog.getScopedSnapshot('product-1', user)).resolves.toEqual(snapshot);
    expect(client.send).toHaveBeenCalledWith('products.get', {
      query: { id: 'product-1' }, body: {},
      user: { sub: 'auth-cliente-1', email: user.email, role: UserRole.CLIENTE },
      requestId: expect.any(String),
    });
    await catalog.onModuleDestroy();
    expect(client.close).toHaveBeenCalled();
  });

  it.each([
    [{ statusCode: 404, message: 'Producto no encontrado' }, NotFoundException],
    [{ statusCode: 400, message: 'Invalid query' }, BadRequestException],
    [{ statusCode: 403, message: 'Forbidden' }, ForbiddenException],
    [{ statusCode: 500, message: 'Internal error' }, ServiceUnavailableException],
    [new RpcException({ statusCode: 404, message: 'Producto no encontrado' }), NotFoundException],
    [{ error: { statusCode: 403, message: 'Forbidden' } }, ForbiddenException],
    [new Error('ECONNREFUSED'), ServiceUnavailableException],
  ])('maps TCP failure %p without leaking downstream details', async (error, exception) => {
    client.send.mockReturnValue(throwError(() => error));
    await expect(catalog.getScopedSnapshot('product-1', user)).rejects.toThrow(exception);
  });

  it.each([
    null, {}, { ...snapshot, id: 'different' }, { ...snapshot, mostrarPrecio: undefined },
    { ...snapshot, stock: -1 }, { ...snapshot, stock: 1.5 },
    { ...snapshot, precioFinal: '1200' }, { ...snapshot, precioFinal: NaN },
    { ...snapshot, vendedorId: '' }, { ...snapshot, activo: null },
  ])('rejects malformed or mismatched snapshots as unavailable', async (response) => {
    client.send.mockReturnValue(of(response));
    await expect(catalog.getScopedSnapshot('product-1', user)).rejects.toThrow(ServiceUnavailableException);
  });

  it('bounds a stalled TCP request before the gateway 5000ms deadline', async () => {
    jest.useFakeTimers();
    client.send.mockReturnValue(NEVER);
    const pending = catalog.getScopedSnapshot('product-1', user);
    const assertion = expect(pending).rejects.toThrow(ServiceUnavailableException);
    expect(PRODUCT_CATALOG_TIMEOUT_MS).toBeLessThan(5000);
    await jest.advanceTimersByTimeAsync(PRODUCT_CATALOG_TIMEOUT_MS);
    await assertion;
  });

  it('sends a stock adjustment with its idempotency key and authenticated identity', async () => {
    client.send.mockReturnValue(of({ adjusted: true }));
    const items = [{ productId: 'product-1', delta: -2 }];
    const vendor = { ...user, role: UserRole.VENDEDOR };

    await expect(catalog.adjustStock(items, vendor, 'stock-key-1')).resolves.toBeUndefined();

    expect(client.send).toHaveBeenCalledWith('products.adjust_stock_v2', {
      body: {
        items: [{ productoId: 'product-1', cantidad: 2 }],
        idempotencyKey: 'stock-key-1',
        operation: StockAdjustmentOperation.DECREMENT,
      },
      user: { sub: vendor.userId, email: vendor.email, role: vendor.role },
      requestId: expect.any(String),
    });
  });

  it('sends positive compensation under its separate stable key without reusing the decrement', async () => {
    client.send.mockReturnValue(of({ items: [{ productoId: 'product-1', stock: 10 }] }));
    const vendor = { ...user, role: UserRole.VENDEDOR };

    await catalog.incrementStock([{ productId: 'product-1', delta: 2 }], vendor, 'compensate-stock-key-1');

    expect(client.send).toHaveBeenCalledWith('products.adjust_stock_v2', {
      body: {
        items: [{ productoId: 'product-1', cantidad: 2 }],
        idempotencyKey: 'compensate-stock-key-1',
        operation: StockAdjustmentOperation.INCREMENT,
      },
      user: { sub: vendor.userId, email: vendor.email, role: vendor.role },
      requestId: expect.any(String),
    });
  });

  it('rejects reversed or non-integer signed deltas before calling products', async () => {
    await expect(catalog.adjustStock([{ productId: 'product-1', delta: 2 }], user, 'key-1')).rejects.toThrow(BadRequestException);
    await expect(catalog.incrementStock([{ productId: 'product-1', delta: -2 }], user, 'key-2')).rejects.toThrow(BadRequestException);
    await expect(catalog.adjustStock([{ productId: 'product-1', delta: -1.5 }], user, 'key-3')).rejects.toThrow(BadRequestException);
    expect(client.send).not.toHaveBeenCalled();
  });

  it('preserves an RxJS stock timeout as an uncertain outcome, without changing snapshot timeout mapping', async () => {
    jest.useFakeTimers();
    client.send.mockReturnValue(NEVER);

    const pending = catalog.adjustStock([{ productId: 'product-1', delta: -2 }], user, 'stock-key-1', 10);
    const assertion = expect(pending).rejects.toThrow(StockAdjustmentTimeoutError);
    await jest.advanceTimersByTimeAsync(10);
    await assertion;

    expect(client.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ statusCode: 409, message: 'Insufficient stock' }, ConflictException],
    [{ statusCode: 500, message: 'Server error' }, StockAdjustmentOutcomeUnknownError],
    [new Error('ECONNRESET'), StockAdjustmentOutcomeUnknownError],
  ])('distinguishes confirmed rejection from an uncertain stock adjustment failure %p', async (failure, exception) => {
    client.send.mockReturnValue(throwError(() => failure));

    await expect(catalog.adjustStock([{ productId: 'product-1', delta: -2 }], user, 'stock-key-1')).rejects.toThrow(exception);
  });

  it('preserves an RxJS compensation timeout as an uncertain outcome', async () => {
    jest.useFakeTimers();
    client.send.mockReturnValue(NEVER);

    const pending = catalog.incrementStock([{ productId: 'product-1', delta: 2 }], user, 'compensate-key-1', 10);
    const assertion = expect(pending).rejects.toThrow(StockAdjustmentTimeoutError);
    await jest.advanceTimersByTimeAsync(10);
    await assertion;

    expect(client.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ statusCode: 409, message: 'Insufficient stock' }, ConflictException],
    [{ statusCode: 500, message: 'Server error' }, StockAdjustmentOutcomeUnknownError],
    [new Error('ECONNRESET'), StockAdjustmentOutcomeUnknownError],
  ])('maps a compensation failure %p with the same uncertain-outcome contract as a decrement', async (failure, exception) => {
    client.send.mockReturnValue(throwError(() => failure));

    await expect(catalog.incrementStock([{ productId: 'product-1', delta: 2 }], user, 'compensate-key-1')).rejects.toThrow(exception);
  });
});

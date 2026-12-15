import { Test, type TestingModule } from '@nestjs/testing';
import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { StockAdjustmentOperation, type AdjustStockRequestV2 } from '@agua/contracts';
import { ProductStockService } from './product-stock.service';
import { PrismaService } from '../common/prisma/prisma.service';

const mockTx = {
  producto: {
    findUnique: jest.fn(),
    updateMany: jest.fn(),
  },
  stockAdjustmentReceipt: {
    create: jest.fn(),
    update: jest.fn(),
  },
};

const mockPrisma = {
  $transaction: jest.fn(),
  stockAdjustmentReceipt: { findUnique: jest.fn() },
};

describe('ProductStockService', () => {
  let service: ProductStockService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockTx.producto.updateMany.mockResolvedValue({ count: 1 });
    mockTx.producto.findUnique.mockResolvedValue({ stock: 0 });
    mockTx.stockAdjustmentReceipt.create.mockResolvedValue({});
    mockTx.stockAdjustmentReceipt.update.mockResolvedValue({});
    mockPrisma.stockAdjustmentReceipt.findUnique.mockResolvedValue(null);
    (mockPrisma.$transaction as jest.Mock).mockImplementation(
      (cb: (tx: typeof mockTx) => unknown) => cb(mockTx),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductStockService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<ProductStockService>(ProductStockService);
  });

  it('decrements stock and returns the resulting stock per item', async () => {
    mockTx.producto.findUnique
      .mockResolvedValueOnce({ stock: 8 })
      .mockResolvedValueOnce({ stock: 3 });

    const result = await service.adjustStock('vendedor-1', {
      items: [
        { productoId: 'prod-1', cantidad: 2 },
        { productoId: 'prod-2', cantidad: 2 },
      ],
    });

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockTx.producto.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'prod-1', vendedorId: 'vendedor-1', stock: { gte: 2 } },
      data: { stock: { decrement: 2 } },
    });
    expect(mockTx.producto.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'prod-2', vendedorId: 'vendedor-1', stock: { gte: 2 } },
      data: { stock: { decrement: 2 } },
    });
    expect(result).toEqual({
      items: [
        { productoId: 'prod-1', stock: 8 },
        { productoId: 'prod-2', stock: 3 },
      ],
    });
  });

  it('merges duplicate productoId entries by summing cantidad', async () => {
    mockTx.producto.findUnique.mockResolvedValueOnce({ stock: 7 });

    const result = await service.adjustStock('vendedor-1', {
      items: [
        { productoId: 'prod-1', cantidad: 2 },
        { productoId: 'prod-1', cantidad: 1 },
      ],
    });

    expect(mockTx.producto.updateMany).toHaveBeenCalledTimes(1);
    expect(mockTx.producto.updateMany).toHaveBeenCalledWith({
      where: { id: 'prod-1', vendedorId: 'vendedor-1', stock: { gte: 3 } },
      data: { stock: { decrement: 3 } },
    });
    expect(result).toEqual({ items: [{ productoId: 'prod-1', stock: 7 }] });
  });

  it('throws ConflictException when stock is insufficient', async () => {
    mockTx.producto.updateMany.mockResolvedValue({ count: 0 });
    mockTx.producto.findUnique.mockResolvedValue({ vendedorId: 'vendedor-1' });

    await expect(
      service.adjustStock('vendedor-1', {
        items: [{ productoId: 'prod-1', cantidad: 99 }],
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('throws NotFoundException when the product does not exist', async () => {
    mockTx.producto.updateMany.mockResolvedValue({ count: 0 });
    mockTx.producto.findUnique.mockResolvedValue(null);

    await expect(
      service.adjustStock('vendedor-1', {
        items: [{ productoId: 'prod-inexistente', cantidad: 1 }],
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('throws ForbiddenException when the product belongs to another vendor', async () => {
    mockTx.producto.updateMany.mockResolvedValue({ count: 0 });
    mockTx.producto.findUnique.mockResolvedValue({ vendedorId: 'otro-vendedor' });

    await expect(
      service.adjustStock('vendedor-1', {
        items: [{ productoId: 'prod-1', cantidad: 1 }],
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('applies no partial decrements when a later item fails', async () => {
    const stock = new Map<string, number>([
      ['prod-1', 10],
      ['prod-2', 1],
    ]);
    const vendors = new Map<string, string>([
      ['prod-1', 'vendedor-1'],
      ['prod-2', 'vendedor-1'],
    ]);

    interface UpdateManyArgs {
      where: { id: string; vendedorId: string; stock: { gte: number } };
      data: { stock: { decrement: number } };
    }

    interface FindUniqueArgs {
      where: { id: string };
      select?: { stock?: boolean; vendedorId?: boolean };
    }

    (mockPrisma.$transaction as jest.Mock).mockImplementation(
      async (cb: (tx: typeof mockTx) => Promise<unknown>) => {
        const snapshot = new Map(stock);
        const transactionalClient = {
          producto: {
            updateMany: jest.fn(async ({ where, data }: UpdateManyArgs) => {
              const current = stock.get(where.id);
              const isOwned = vendors.get(where.id) === where.vendedorId;
              if (current === undefined || !isOwned || current < where.stock.gte) {
                return { count: 0 };
              }
              stock.set(where.id, current - data.stock.decrement);
              return { count: 1 };
            }),
            findUnique: jest.fn(async ({ where, select }: FindUniqueArgs) => {
              if (!stock.has(where.id)) {
                return null;
              }
              if (select?.stock) {
                return { stock: stock.get(where.id) };
              }
              return { vendedorId: vendors.get(where.id) };
            }),
          },
        };

        try {
          return await cb(transactionalClient as unknown as typeof mockTx);
        } catch (error) {
          stock.clear();
          snapshot.forEach((cantidad, id) => stock.set(id, cantidad));
          throw error;
        }
      },
    );

    await expect(
      service.adjustStock('vendedor-1', {
        items: [
          { productoId: 'prod-1', cantidad: 2 },
          { productoId: 'prod-2', cantidad: 5 },
        ],
      }),
    ).rejects.toThrow(ConflictException);

    expect(stock.get('prod-1')).toBe(10);
    expect(stock.get('prod-2')).toBe(1);
  });

  describe('idempotent internal V2 adjustment', () => {
    function request(overrides: Partial<AdjustStockRequestV2> = {}): AdjustStockRequestV2 {
      return {
        items: [{ productoId: 'prod-1', cantidad: 2 }],
        idempotencyKey: 'order-1',
        operation: StockAdjustmentOperation.DECREMENT,
        ...overrides,
      };
    }

    it('commits the receipt and guarded decrement together, replaying the same response after a lost reply', async () => {
      mockTx.producto.findUnique.mockResolvedValue({ stock: 8 });
      const first = await service.adjustStockV2('vendedor-1', request());
      const originalRequest = mockTx.stockAdjustmentReceipt.create.mock.calls[0][0].data.request as string;

      expect(mockTx.stockAdjustmentReceipt.create).toHaveBeenCalledWith({
        data: { key: 'order-1', vendedorId: 'vendedor-1', request: originalRequest },
      });
      expect(mockTx.stockAdjustmentReceipt.update).toHaveBeenCalledWith({
        where: { key: 'order-1' }, data: { response: JSON.stringify(first) },
      });
      expect(first).toEqual({ items: [{ productoId: 'prod-1', stock: 8 }] });

      mockTx.stockAdjustmentReceipt.create.mockRejectedValue({ code: 'P2002' });
      mockPrisma.stockAdjustmentReceipt.findUnique.mockResolvedValue({
        vendedorId: 'vendedor-1', request: originalRequest, response: JSON.stringify(first),
      });
      await expect(service.adjustStockV2('vendedor-1', request())).resolves.toEqual(first);
      expect(mockTx.producto.updateMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.stockAdjustmentReceipt.findUnique).toHaveBeenCalledWith({ where: { key: 'order-1' } });
    });

    it('canonicalizes reordered and duplicated items before comparing a replay', async () => {
      const first = request({ items: [
        { productoId: 'prod-2', cantidad: 1 },
        { productoId: 'prod-1', cantidad: 1 },
        { productoId: 'prod-1', cantidad: 2 },
      ] });
      mockTx.producto.findUnique.mockResolvedValue({ stock: 8 });
      const response = await service.adjustStockV2('vendedor-1', first);
      const canonicalRequest = mockTx.stockAdjustmentReceipt.create.mock.calls[0][0].data.request as string;
      expect(JSON.parse(canonicalRequest)).toEqual({
        operation: StockAdjustmentOperation.DECREMENT,
        items: [{ productoId: 'prod-1', cantidad: 3 }, { productoId: 'prod-2', cantidad: 1 }],
      });
      mockTx.stockAdjustmentReceipt.create.mockRejectedValue({ code: 'P2002' });
      mockPrisma.stockAdjustmentReceipt.findUnique.mockResolvedValue({
        vendedorId: 'vendedor-1', request: canonicalRequest, response: JSON.stringify(response),
      });

      await expect(service.adjustStockV2('vendedor-1', request({ items: [
        { productoId: 'prod-1', cantidad: 3 }, { productoId: 'prod-2', cantidad: 1 },
      ] }))).resolves.toEqual(response);
      expect(mockTx.producto.updateMany).toHaveBeenCalledTimes(2);
    });

    it('does not commit a receipt when a later product in the batch has insufficient stock', async () => {
      mockTx.producto.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
      mockTx.producto.findUnique.mockResolvedValueOnce({ stock: 8 }).mockResolvedValueOnce({ vendedorId: 'vendedor-1' });

      await expect(service.adjustStockV2('vendedor-1', request({ items: [
        { productoId: 'prod-1', cantidad: 2 }, { productoId: 'prod-2', cantidad: 4 },
      ] }))).rejects.toThrow(ConflictException);

      expect(mockTx.stockAdjustmentReceipt.create).toHaveBeenCalledTimes(1);
      expect(mockTx.stockAdjustmentReceipt.update).not.toHaveBeenCalled();
      expect(mockTx.producto.updateMany).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['different vendor', 'vendedor-2', request()],
      ['different quantity', 'vendedor-1', request({ items: [{ productoId: 'prod-1', cantidad: 3 }] })],
      ['opposite operation', 'vendedor-1', request({ operation: StockAdjustmentOperation.INCREMENT })],
    ])('rejects a key collision for %s without touching stock', async (_reason, vendor, attempted) => {
      mockTx.stockAdjustmentReceipt.create.mockRejectedValue({ code: 'P2002' });
      mockPrisma.stockAdjustmentReceipt.findUnique.mockResolvedValue({
        vendedorId: 'vendedor-1',
        request: JSON.stringify({ operation: StockAdjustmentOperation.DECREMENT, items: request().items }),
        response: JSON.stringify({ items: [{ productoId: 'prod-1', stock: 8 }] }),
      });

      await expect(service.adjustStockV2(vendor, attempted)).rejects.toThrow(ConflictException);
      expect(mockTx.producto.updateMany).not.toHaveBeenCalled();
    });

    it('fails closed if the unique receipt cannot be read after a concurrent attempt', async () => {
      mockTx.stockAdjustmentReceipt.create.mockRejectedValue({ code: 'P2002' });

      await expect(service.adjustStockV2('vendedor-1', request())).rejects.toThrow(ServiceUnavailableException);
      expect(mockTx.producto.updateMany).not.toHaveBeenCalled();
    });

    it('increments stock under a separate stable compensation key and deduplicates its replay', async () => {
      const compensation = request({
        idempotencyKey: 'compensate-order-1', operation: StockAdjustmentOperation.INCREMENT,
      });
      mockTx.producto.findUnique.mockResolvedValue({ stock: 10 });
      const first = await service.adjustStockV2('vendedor-1', compensation);
      const originalRequest = mockTx.stockAdjustmentReceipt.create.mock.calls[0][0].data.request as string;

      expect(mockTx.producto.updateMany).toHaveBeenCalledWith({
        where: { id: 'prod-1', vendedorId: 'vendedor-1' }, data: { stock: { increment: 2 } },
      });
      mockTx.stockAdjustmentReceipt.create.mockRejectedValue({ code: 'P2002' });
      mockPrisma.stockAdjustmentReceipt.findUnique.mockResolvedValue({
        vendedorId: 'vendedor-1', request: originalRequest, response: JSON.stringify(first),
      });

      await expect(service.adjustStockV2('vendedor-1', compensation)).resolves.toEqual(first);
      expect(mockTx.producto.updateMany).toHaveBeenCalledTimes(1);
    });

    it('serializes two attempts with a simulated unique-key wait, applying stock once', async () => {
      let releaseFirst!: () => void;
      const firstCommitted = new Promise<void>((resolve) => { releaseFirst = resolve; });
      let storedRequest = '';
      let storedResponse = '';
      mockTx.stockAdjustmentReceipt.create.mockImplementation(async ({ data }: { data: { request: string } }) => {
        if (storedRequest) {
          await firstCommitted;
          throw { code: 'P2002' };
        }
        storedRequest = data.request;
      });
      mockTx.stockAdjustmentReceipt.update.mockImplementation(async ({ data }: { data: { response: string } }) => {
        storedResponse = data.response;
      });
      mockTx.producto.findUnique.mockResolvedValue({ stock: 8 });
      mockPrisma.$transaction.mockImplementation(async (cb: (tx: typeof mockTx) => Promise<unknown>) => {
        const result = await cb(mockTx);
        releaseFirst();
        return result;
      });
      mockPrisma.stockAdjustmentReceipt.findUnique.mockImplementation(async () => ({
        vendedorId: 'vendedor-1', request: storedRequest, response: storedResponse,
      }));

      const [first, second] = await Promise.all([
        service.adjustStockV2('vendedor-1', request()),
        service.adjustStockV2('vendedor-1', request()),
      ]);

      expect(first).toEqual(second);
      expect(mockTx.producto.updateMany).toHaveBeenCalledTimes(1);
    });
  });
});

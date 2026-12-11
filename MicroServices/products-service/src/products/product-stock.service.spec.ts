import { Test, type TestingModule } from '@nestjs/testing';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProductStockService } from './product-stock.service';
import { PrismaService } from '../common/prisma/prisma.service';

const mockTx = {
  producto: {
    findUnique: jest.fn(),
    updateMany: jest.fn(),
  },
};

const mockPrisma = {
  $transaction: jest.fn(),
};

describe('ProductStockService', () => {
  let service: ProductStockService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockTx.producto.updateMany.mockResolvedValue({ count: 1 });
    mockTx.producto.findUnique.mockResolvedValue({ stock: 0 });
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
});

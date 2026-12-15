import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { OrderEstado, UserRole } from '@agua/contracts';
import { PrismaService } from './common/prisma.service';
import { OrderConfirmationService, ConfirmResultStatus } from './orders/order-confirmation.service';
import { PrismaOrdersRepository } from './orders/orders.repository';
import { CONFIRMATION_ORDER_PORT, ORDER_CONFIRMATION_REPOSITORY_PORT } from './orders/order-confirmation.repository.port';
import { PrismaOrderConfirmationRepository } from './orders/prisma-order-confirmation.repository';
import { VENDEDOR_PROFILE_RESOLVER_PORT } from './orders/vendedor-profile-resolver.port';
import {
  STOCK_ADJUSTMENT_PORT,
  StockAdjustmentOutcomeUnknownError,
  StockAdjustmentTimeoutError,
  type StockAdjustmentPort,
} from './products/product-catalog.port';
import { IdempotencyStatus } from './generated/prisma';
import type { TcpAuthenticatedUser } from './tcp/tcp-payload';
import { randomUUID } from 'node:crypto';
import { configureOrdersTestDatabase } from './test-support/test-database';
import {
  cleanupRunFixtures,
  createTestOrder,
  seedIdempotencyKey,
  type TestOrderFixture,
} from './test-support/order-fixtures';

jest.setTimeout(30000);

const RUN_REAL_DB_TESTS = process.env.RUN_REAL_DB_TESTS === '1';
const describeRealDb = RUN_REAL_DB_TESTS ? describe : describe.skip;

function vendedorUser(authUserId: string): TcpAuthenticatedUser {
  return { userId: authUserId, email: 'vendedor@test.com', role: UserRole.VENDEDOR };
}

describeRealDb('OrderConfirmationService - disposable real DB integration', () => {
  let prisma: PrismaService;
  let confirmationService: OrderConfirmationService;
  let stockAdjustmentMock: jest.Mocked<StockAdjustmentPort>;
  let moduleRef: { close(): Promise<void> };
  const createdOrderIds: string[] = [];
  const vendorByAuthUser = new Map<string, string>();

  async function newOrder(
    options: Parameters<typeof createTestOrder>[1] = {},
  ): Promise<TestOrderFixture> {
    const order = await createTestOrder(prisma, options);
    createdOrderIds.push(order.id);
    return order;
  }

  beforeAll(async () => {
    configureOrdersTestDatabase();

    const testingModule = await Test.createTestingModule({
      providers: [
        PrismaService,
        PrismaOrdersRepository,
        PrismaOrderConfirmationRepository,
        { provide: CONFIRMATION_ORDER_PORT, useExisting: PrismaOrdersRepository },
        { provide: ORDER_CONFIRMATION_REPOSITORY_PORT, useExisting: PrismaOrderConfirmationRepository },
        {
          provide: VENDEDOR_PROFILE_RESOLVER_PORT,
          useValue: {
            resolveVendedorIdByAuthUserId: jest.fn(async (authUserId: string) => {
              const resolved = vendorByAuthUser.get(authUserId);
              if (!resolved) throw new Error(`Unknown test auth user ${authUserId}`);
              return resolved;
            }),
          },
        },
        {
          provide: STOCK_ADJUSTMENT_PORT,
          useValue: {
            adjustStock: jest.fn(),
            incrementStock: jest.fn(),
          },
        },
        OrderConfirmationService,
      ],
    }).compile();

    await testingModule.init();
    moduleRef = testingModule;
    prisma = testingModule.get(PrismaService);
    confirmationService = testingModule.get(OrderConfirmationService);
    stockAdjustmentMock = testingModule.get(STOCK_ADJUSTMENT_PORT);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    stockAdjustmentMock.adjustStock.mockResolvedValue(undefined);
    stockAdjustmentMock.incrementStock.mockResolvedValue(undefined);
  });

  afterAll(async () => {
    if (prisma) {
      await cleanupRunFixtures(prisma, createdOrderIds);
    }
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  function registerVendor(order: TestOrderFixture): TcpAuthenticatedUser {
    vendorByAuthUser.set(order.authUserId, order.vendedorId);
    return vendedorUser(order.authUserId);
  }

  it('confirms an order and stores the idempotency key as CONFIRMED', async () => {
    const order = await newOrder();
    const user = registerVendor(order);
    const key = `confirm-${randomUUID()}`;
    const productoId = order.items[0].productoId;
    const cantidad = order.items[0].cantidad;

    const result = await confirmationService.confirm(user, order.id, key);

    expect(result.status).toBe(ConfirmResultStatus.SUCCESS);
    expect(result.orderId).toBe(order.id);
    expect(result.order?.estado).toBe(OrderEstado.CONFIRMADO);

    const keyRecord = await prisma.idempotencyKey.findUnique({ where: { key } });
    expect(keyRecord).toMatchObject({
      key,
      orderId: order.id,
      vendedorId: order.vendedorId,
      status: IdempotencyStatus.CONFIRMED,
      activeOrderId: null,
    });

    expect(stockAdjustmentMock.adjustStock).toHaveBeenCalledTimes(1);
    expect(stockAdjustmentMock.adjustStock).toHaveBeenCalledWith(
      [{ productId: productoId, delta: -cantidad }],
      user,
      key,
    );

    const storedOrder = await prisma.order.findUnique({ where: { id: order.id } });
    expect(storedOrder?.estado).toBe(OrderEstado.CONFIRMADO);
  });

  it('replays a confirmed idempotency key without decrementing stock again', async () => {
    const order = await newOrder();
    const user = registerVendor(order);
    const key = `replay-${randomUUID()}`;

    const first = await confirmationService.confirm(user, order.id, key);
    const second = await confirmationService.confirm(user, order.id, key);

    expect(first.status).toBe(ConfirmResultStatus.SUCCESS);
    expect(second.status).toBe(ConfirmResultStatus.SUCCESS);
    expect(second.orderId).toBe(order.id);
    expect(second.order?.estado).toBe(OrderEstado.CONFIRMADO);
    expect(stockAdjustmentMock.adjustStock).toHaveBeenCalledTimes(1);

    const keys = await prisma.idempotencyKey.findMany({ where: { orderId: order.id } });
    expect(keys).toHaveLength(1);
    expect(keys[0].status).toBe(IdempotencyStatus.CONFIRMED);
  });

  it('blocks a second confirmation with another key while the order is claimed', async () => {
    const order = await newOrder();
    const user = registerVendor(order);
    const firstKey = `fence-first-${randomUUID()}`;
    const secondKey = `fence-second-${randomUUID()}`;

    let releaseAdjust!: () => void;
    const pendingAdjust = new Promise<void>((resolve) => {
      releaseAdjust = resolve;
    });
    let signalAdjustStarted!: () => void;
    const adjustStarted = new Promise<void>((resolve) => {
      signalAdjustStarted = resolve;
    });
    stockAdjustmentMock.adjustStock.mockImplementationOnce(() => {
      signalAdjustStarted();
      return pendingAdjust;
    });

    const firstConfirmation = confirmationService.confirm(user, order.id, firstKey);
    await Promise.race([
      adjustStarted,
      firstConfirmation.then(() => {
        throw new Error('Confirmation completed before stock adjustment started');
      }),
    ]);

    try {
      const secondResult = await confirmationService.confirm(user, order.id, secondKey);
      expect(secondResult.status).toBe(ConfirmResultStatus.IN_PROGRESS);
      expect(secondResult.message).toContain('reconciliation');
      expect(stockAdjustmentMock.adjustStock).toHaveBeenCalledTimes(1);

      const secondKeyRecord = await prisma.idempotencyKey.findUnique({ where: { key: secondKey } });
      expect(secondKeyRecord).toBeNull();
    } finally {
      releaseAdjust();
    }

    const firstResult = await firstConfirmation;
    expect(firstResult.status).toBe(ConfirmResultStatus.SUCCESS);
    const keyRecord = await prisma.idempotencyKey.findUnique({ where: { key: firstKey } });
    expect(keyRecord).toMatchObject({
      status: IdempotencyStatus.CONFIRMED,
      activeOrderId: null,
    });
  });

  it('releases the claim and marks the key FAILED when stock is insufficient', async () => {
    const order = await newOrder();
    const user = registerVendor(order);
    const key = `conflict-${randomUUID()}`;
    stockAdjustmentMock.adjustStock.mockRejectedValueOnce(new ConflictException('Stock insuficiente'));

    await expect(confirmationService.confirm(user, order.id, key)).rejects.toThrow(ConflictException);

    const keyRecord = await prisma.idempotencyKey.findUnique({ where: { key } });
    expect(keyRecord).toMatchObject({
      status: IdempotencyStatus.FAILED,
      activeOrderId: null,
    });

    const storedOrder = await prisma.order.findUnique({ where: { id: order.id } });
    expect(storedOrder?.estado).toBe(OrderEstado.PENDIENTE);
  });

  it('records AMBIGUOUS and keeps the fence when the stock RPC times out', async () => {
    const order = await newOrder();
    const user = registerVendor(order);
    const key = `timeout-${randomUUID()}`;
    stockAdjustmentMock.adjustStock.mockRejectedValueOnce(new StockAdjustmentTimeoutError());

    const result = await confirmationService.confirm(user, order.id, key);

    expect(result.status).toBe(ConfirmResultStatus.AMBIGUOUS);
    expect(result.message).toContain('timed out');

    const keyRecord = await prisma.idempotencyKey.findUnique({ where: { key } });
    expect(keyRecord).toMatchObject({
      status: IdempotencyStatus.AMBIGUOUS,
      activeOrderId: order.id,
    });

    const storedOrder = await prisma.order.findUnique({ where: { id: order.id } });
    expect(storedOrder?.estado).toBe(OrderEstado.PENDIENTE);

    await expect(confirmationService.confirm(user, order.id, key)).rejects.toThrow(ConflictException);
    expect(stockAdjustmentMock.adjustStock).toHaveBeenCalledTimes(1);
  });

  it('compensates a REQUIRES_COMPENSATION attempt with a stable key and records COMPENSATED', async () => {
    const order = await newOrder();
    const user = registerVendor(order);
    const key = `compensation-${randomUUID()}`;
    const seeded = await seedIdempotencyKey(prisma, {
      key,
      orderId: order.id,
      activeOrderId: order.id,
      vendedorId: order.vendedorId,
      status: IdempotencyStatus.REQUIRES_COMPENSATION,
    });

    const result = await confirmationService.confirm(user, order.id, key);

    expect(result.status).toBe(ConfirmResultStatus.COMPENSATED);
    expect(result.message).toContain('compensation');
    expect(stockAdjustmentMock.adjustStock).not.toHaveBeenCalled();
    expect(stockAdjustmentMock.incrementStock).toHaveBeenCalledTimes(1);
    expect(stockAdjustmentMock.incrementStock).toHaveBeenCalledWith(
      order.items.map((item) => ({ productId: item.productoId, delta: item.cantidad })),
      user,
      `compensate-${seeded.id}`,
    );

    const keyRecord = await prisma.idempotencyKey.findUnique({ where: { key } });
    expect(keyRecord).toMatchObject({
      status: IdempotencyStatus.COMPENSATED,
      activeOrderId: null,
    });

    const storedOrder = await prisma.order.findUnique({ where: { id: order.id } });
    expect(storedOrder?.estado).toBe(OrderEstado.PENDIENTE);
  });

  it('records COMPENSATION_AMBIGUOUS when compensation outcome is unknown', async () => {
    const order = await newOrder();
    const user = registerVendor(order);
    const key = `compensation-ambiguous-${randomUUID()}`;
    await seedIdempotencyKey(prisma, {
      key,
      orderId: order.id,
      activeOrderId: order.id,
      vendedorId: order.vendedorId,
      status: IdempotencyStatus.REQUIRES_COMPENSATION,
    });
    stockAdjustmentMock.incrementStock.mockRejectedValueOnce(new StockAdjustmentOutcomeUnknownError());

    const result = await confirmationService.confirm(user, order.id, key);

    expect(result.status).toBe(ConfirmResultStatus.COMPENSATION_AMBIGUOUS);
    const keyRecord = await prisma.idempotencyKey.findUnique({ where: { key } });
    expect(keyRecord).toMatchObject({
      status: IdempotencyStatus.COMPENSATION_AMBIGUOUS,
      activeOrderId: order.id,
    });
  });

  it('rejects confirmation for an order owned by another vendor without creating a key', async () => {
    const order = await newOrder();
    const user = vendedorUser(order.authUserId);
    vendorByAuthUser.set(order.authUserId, randomUUID());
    const key = `foreign-${randomUUID()}`;

    await expect(confirmationService.confirm(user, order.id, key)).rejects.toThrow(ForbiddenException);

    const keyRecord = await prisma.idempotencyKey.findUnique({ where: { key } });
    expect(keyRecord).toBeNull();
    expect(stockAdjustmentMock.adjustStock).not.toHaveBeenCalled();
  });
});

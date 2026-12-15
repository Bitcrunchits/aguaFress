import { Inject, Injectable } from '@nestjs/common';
import type { OrderEstado } from '@agua/contracts';
import { IdempotencyStatus, type Prisma } from '../generated/prisma';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { PrismaService } from '../common/prisma.service';
import {
  type OrderRecord,
} from './orders.repository';
import {
  CONFIRMATION_ORDER_PORT,
  ConfirmationAttemptConflictError,
  ConfirmationAttemptStatus,
  type AttemptStatusTransitionInput,
  type BeginCompensationInput,
  type ConfirmationAttemptRecord,
  type ConfirmationOrderPort,
  type ConfirmationOrderTransaction,
  type CreateConfirmationAttemptInput,
  type OrderConfirmationRepositoryPort,
  type OrderConfirmationTransaction,
  type ReacquireFailedAttemptInput,
  type UpdateConfirmationAttemptInput,
} from './order-confirmation.repository.port';

/** States that fence an order until a reconciliation resolves them. */
const UNRESOLVED_STATUSES: IdempotencyStatus[] = [
  IdempotencyStatus.PENDING,
  IdempotencyStatus.STOCK_DECREMENTED,
  IdempotencyStatus.AMBIGUOUS,
  IdempotencyStatus.REQUIRES_COMPENSATION,
  IdempotencyStatus.COMPENSATING,
  IdempotencyStatus.COMPENSATION_AMBIGUOUS,
];

interface IdempotencyKeyRow {
  readonly id: string;
  readonly key: string;
  readonly orderId: string;
  readonly activeOrderId?: string | null;
  readonly vendedorId: string;
  readonly status: IdempotencyStatus;
}

@Injectable()
export class PrismaOrderConfirmationRepository implements OrderConfirmationRepositoryPort {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIRMATION_ORDER_PORT) private readonly orders: ConfirmationOrderPort,
  ) {}

  findOrderById(orderId: string): Promise<OrderRecord | null> {
    return this.orders.findById(orderId);
  }

  async findAttemptByKey(key: string): Promise<ConfirmationAttemptRecord | null> {
    const row = await this.prisma.idempotencyKey.findUnique({ where: { key } });
    return row === null ? null : toAttemptRecord(row);
  }

  async findActiveAttemptByOrder(orderId: string): Promise<ConfirmationAttemptRecord | null> {
    const row = await this.prisma.idempotencyKey.findFirst({ where: { activeOrderId: orderId } });
    return row === null ? null : toAttemptRecord(row);
  }

  async reacquireFailedAttempt(input: ReacquireFailedAttemptInput): Promise<number> {
    try {
      const updated = await this.prisma.idempotencyKey.updateMany({
        where: { key: input.key, status: IdempotencyStatus.FAILED, activeOrderId: null },
        data: { status: IdempotencyStatus.PENDING, activeOrderId: input.orderId },
      });
      return updated.count;
    } catch (error) {
      throw translateUniqueViolation(error);
    }
  }

  async beginCompensation(input: BeginCompensationInput): Promise<number> {
    const updated = await this.prisma.idempotencyKey.updateMany({
      where: {
        key: input.key,
        status: toPrismaStatus(input.expectedStatus),
        activeOrderId: input.orderId,
      },
      data: { status: IdempotencyStatus.COMPENSATING },
    });
    return updated.count;
  }

  async transitionAttempt(input: AttemptStatusTransitionInput): Promise<number> {
    const updated = await this.prisma.idempotencyKey.updateMany({
      where: {
        key: input.key,
        orderId: input.orderId,
        activeOrderId: input.orderId,
        status: toPrismaStatus(input.expectedStatus),
      },
      data: {
        status: toPrismaStatus(input.nextStatus),
        ...(input.releaseActiveOrder ? { activeOrderId: null } : {}),
      },
    });
    return updated.count;
  }

  async runInTransaction<T>(work: (tx: OrderConfirmationTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => (
        work(new PrismaOrderConfirmationTransaction(tx, this.orders))
      ));
    } catch (error) {
      throw translateUniqueViolation(error);
    }
  }
}

class PrismaOrderConfirmationTransaction implements OrderConfirmationTransaction {
  constructor(
    private readonly tx: Prisma.TransactionClient,
    private readonly orders: ConfirmationOrderPort,
  ) {}

  lockOrderById(orderId: string): Promise<OrderRecord | null> {
    return this.orders.findByIdForUpdate(orderId, asConfirmationOrderTransaction(this.tx));
  }

  async findAttemptByKey(key: string): Promise<ConfirmationAttemptRecord | null> {
    const row = await this.tx.idempotencyKey.findUnique({ where: { key } });
    return row === null ? null : toAttemptRecord(row);
  }

  async findActiveAttemptByOrder(orderId: string): Promise<ConfirmationAttemptRecord | null> {
    const row = await this.tx.idempotencyKey.findFirst({ where: { activeOrderId: orderId } });
    return row === null ? null : toAttemptRecord(row);
  }

  async findUnresolvedAttemptByOrder(orderId: string): Promise<ConfirmationAttemptRecord | null> {
    const row = await this.tx.idempotencyKey.findFirst({
      where: { orderId, status: { in: UNRESOLVED_STATUSES } },
    });
    return row === null ? null : toAttemptRecord(row);
  }

  async createAttempt(input: CreateConfirmationAttemptInput): Promise<ConfirmationAttemptRecord> {
    const row = await this.tx.idempotencyKey.create({
      data: {
        key: input.key,
        orderId: input.orderId,
        activeOrderId: input.activeOrderId,
        vendedorId: input.vendedorId,
        status: toPrismaStatus(input.status),
      },
    });
    return toAttemptRecord(row);
  }

  async updateAttempt(input: UpdateConfirmationAttemptInput): Promise<number> {
    const updated = await this.tx.idempotencyKey.updateMany({
      where: {
        key: input.key,
        orderId: input.orderId,
        vendedorId: input.vendedorId,
        activeOrderId: input.activeOrderId,
        status: toPrismaStatus(input.expectedStatus),
      },
      data: {
        status: toPrismaStatus(input.nextStatus),
        ...(input.clearActiveOrder ? { activeOrderId: null } : {}),
      },
    });
    return updated.count;
  }

  updateOrderStatus(
    orderId: string,
    previous: OrderEstado,
    next: OrderEstado,
    notes?: string,
  ): Promise<OrderRecord> {
    return this.orders.updateStatusWithTx(
      asConfirmationOrderTransaction(this.tx), orderId, previous, next, notes,
    );
  }
}

/** The adapter owns the mapping from the engine client to the opaque port handle. */
function asConfirmationOrderTransaction(tx: Prisma.TransactionClient): ConfirmationOrderTransaction {
  return tx as unknown as ConfirmationOrderTransaction;
}

function translateUniqueViolation(error: unknown): unknown {
  return error instanceof PrismaClientKnownRequestError && error.code === 'P2002'
    ? new ConfirmationAttemptConflictError()
    : error;
}

function toAttemptRecord(row: IdempotencyKeyRow): ConfirmationAttemptRecord {
  return {
    id: row.id,
    key: row.key,
    orderId: row.orderId,
    vendedorId: row.vendedorId,
    status: toDomainStatus(row.status),
    ...(row.activeOrderId !== undefined ? { activeOrderId: row.activeOrderId } : {}),
  };
}

function toPrismaStatus(status: ConfirmationAttemptStatus): IdempotencyStatus {
  switch (status) {
    case ConfirmationAttemptStatus.PENDING: return IdempotencyStatus.PENDING;
    case ConfirmationAttemptStatus.STOCK_DECREMENTED: return IdempotencyStatus.STOCK_DECREMENTED;
    case ConfirmationAttemptStatus.CONFIRMED: return IdempotencyStatus.CONFIRMED;
    case ConfirmationAttemptStatus.FAILED: return IdempotencyStatus.FAILED;
    case ConfirmationAttemptStatus.AMBIGUOUS: return IdempotencyStatus.AMBIGUOUS;
    case ConfirmationAttemptStatus.REQUIRES_COMPENSATION: return IdempotencyStatus.REQUIRES_COMPENSATION;
    case ConfirmationAttemptStatus.COMPENSATING: return IdempotencyStatus.COMPENSATING;
    case ConfirmationAttemptStatus.COMPENSATED: return IdempotencyStatus.COMPENSATED;
    case ConfirmationAttemptStatus.COMPENSATION_AMBIGUOUS: return IdempotencyStatus.COMPENSATION_AMBIGUOUS;
  }
}

function toDomainStatus(status: IdempotencyStatus): ConfirmationAttemptStatus {
  switch (status) {
    case IdempotencyStatus.PENDING: return ConfirmationAttemptStatus.PENDING;
    case IdempotencyStatus.STOCK_DECREMENTED: return ConfirmationAttemptStatus.STOCK_DECREMENTED;
    case IdempotencyStatus.CONFIRMED: return ConfirmationAttemptStatus.CONFIRMED;
    case IdempotencyStatus.FAILED: return ConfirmationAttemptStatus.FAILED;
    case IdempotencyStatus.AMBIGUOUS: return ConfirmationAttemptStatus.AMBIGUOUS;
    case IdempotencyStatus.REQUIRES_COMPENSATION: return ConfirmationAttemptStatus.REQUIRES_COMPENSATION;
    case IdempotencyStatus.COMPENSATING: return ConfirmationAttemptStatus.COMPENSATING;
    case IdempotencyStatus.COMPENSATED: return ConfirmationAttemptStatus.COMPENSATED;
    case IdempotencyStatus.COMPENSATION_AMBIGUOUS: return ConfirmationAttemptStatus.COMPENSATION_AMBIGUOUS;
  }
}

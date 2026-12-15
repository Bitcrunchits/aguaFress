import type { OrderEstado } from '@agua/contracts';
import type { OrderRecord } from './orders.repository';

export const ORDER_CONFIRMATION_REPOSITORY_PORT = 'ORDER_CONFIRMATION_REPOSITORY_PORT';
export const CONFIRMATION_ORDER_PORT = 'CONFIRMATION_ORDER_PORT';

declare const confirmationOrderTransactionBrand: unique symbol;

/**
 * Opaque handle of the storage transaction in which confirmation order writes run.
 * The concrete engine client type stays inside the infrastructure adapter.
 */
export interface ConfirmationOrderTransaction {
  readonly [confirmationOrderTransactionBrand]?: never;
}

/**
 * Narrowed order operations used by the confirmation flow only (ISP):
 * order lookup, transactional row lock and transactional status update.
 */
export interface ConfirmationOrderPort {
  findById(orderId: string): Promise<OrderRecord | null>;
  findByIdForUpdate(
    orderId: string,
    transaction: ConfirmationOrderTransaction,
  ): Promise<OrderRecord | null>;
  updateStatusWithTx(
    transaction: ConfirmationOrderTransaction,
    orderId: string,
    previous: OrderEstado,
    next: OrderEstado,
    notes?: string,
  ): Promise<OrderRecord>;
}

/** Domain states of a confirmation attempt; storage details stay inside the adapter. */
export enum ConfirmationAttemptStatus {
  PENDING = 'PENDING',
  STOCK_DECREMENTED = 'STOCK_DECREMENTED',
  CONFIRMED = 'CONFIRMED',
  FAILED = 'FAILED',
  AMBIGUOUS = 'AMBIGUOUS',
  REQUIRES_COMPENSATION = 'REQUIRES_COMPENSATION',
  COMPENSATING = 'COMPENSATING',
  COMPENSATED = 'COMPENSATED',
  COMPENSATION_AMBIGUOUS = 'COMPENSATION_AMBIGUOUS',
}

/**
 * Raised by the port when a concurrent writer wins a unique-constraint race.
 * Abstracts the persistence engine's unique-violation error.
 */
export class ConfirmationAttemptConflictError extends Error {
  constructor() {
    super('Confirmation attempt unique constraint violation');
    this.name = ConfirmationAttemptConflictError.name;
  }
}

export interface ConfirmationAttemptRecord {
  readonly id: string;
  readonly key: string;
  readonly orderId: string;
  readonly vendedorId: string;
  readonly status: ConfirmationAttemptStatus;
  /** Present (nullable) for persisted attempts; omitted only by legacy records. */
  readonly activeOrderId?: string | null;
}

export interface CreateConfirmationAttemptInput {
  readonly key: string;
  readonly orderId: string;
  readonly activeOrderId: string;
  readonly vendedorId: string;
  readonly status: ConfirmationAttemptStatus;
}

export interface UpdateConfirmationAttemptInput {
  readonly key: string;
  readonly orderId: string;
  readonly vendedorId: string;
  readonly activeOrderId: string;
  readonly expectedStatus: ConfirmationAttemptStatus;
  readonly nextStatus: ConfirmationAttemptStatus;
  readonly clearActiveOrder: boolean;
}

export interface AttemptStatusTransitionInput {
  readonly key: string;
  readonly orderId: string;
  readonly expectedStatus: ConfirmationAttemptStatus;
  readonly nextStatus: ConfirmationAttemptStatus;
  readonly releaseActiveOrder: boolean;
}

export interface ReacquireFailedAttemptInput {
  readonly key: string;
  readonly orderId: string;
}

export interface BeginCompensationInput {
  readonly key: string;
  readonly orderId: string;
  readonly expectedStatus: ConfirmationAttemptStatus;
}

/** Operations available inside a confirmation unit of work. */
export interface OrderConfirmationTransaction {
  lockOrderById(orderId: string): Promise<OrderRecord | null>;
  findAttemptByKey(key: string): Promise<ConfirmationAttemptRecord | null>;
  findActiveAttemptByOrder(orderId: string): Promise<ConfirmationAttemptRecord | null>;
  findUnresolvedAttemptByOrder(orderId: string): Promise<ConfirmationAttemptRecord | null>;
  createAttempt(input: CreateConfirmationAttemptInput): Promise<ConfirmationAttemptRecord>;
  /** Compare-and-swap status update; returns the affected row count. */
  updateAttempt(input: UpdateConfirmationAttemptInput): Promise<number>;
  updateOrderStatus(
    orderId: string,
    previous: OrderEstado,
    next: OrderEstado,
    notes?: string,
  ): Promise<OrderRecord>;
}


/**
 * Confirmation/idempotency persistence port: only the operations
 * OrderConfirmationService needs, with domain-shaped inputs and results.
 */
export interface OrderConfirmationRepositoryPort {
  findOrderById(orderId: string): Promise<OrderRecord | null>;
  findAttemptByKey(key: string): Promise<ConfirmationAttemptRecord | null>;
  findActiveAttemptByOrder(orderId: string): Promise<ConfirmationAttemptRecord | null>;
  /** FAILED (unclaimed) → PENDING, claiming the active-order slot. Returns affected row count. */
  reacquireFailedAttempt(input: ReacquireFailedAttemptInput): Promise<number>;
  /** REQUIRES_COMPENSATION|COMPENSATION_AMBIGUOUS → COMPENSATING. Returns affected row count. */
  beginCompensation(input: BeginCompensationInput): Promise<number>;
  /** Compare-and-swap status transition; returns the affected row count. */
  transitionAttempt(input: AttemptStatusTransitionInput): Promise<number>;
  runInTransaction<T>(work: (tx: OrderConfirmationTransaction) => Promise<T>): Promise<T>;
}

import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OrderEstado, UserRole } from '@agua/contracts';
import type { TcpAuthenticatedUser } from '../tcp/tcp-payload';
import type { OrderRecord } from './orders.repository';
import { STOCK_ADJUSTMENT_PORT, StockAdjustmentOutcomeUnknownError, StockAdjustmentTimeoutError, type StockAdjustmentPort } from '../products/product-catalog.port';
import { VENDEDOR_PROFILE_RESOLVER_PORT, type VendedorProfileResolverPort } from './vendedor-profile-resolver.port';
import {
  ConfirmationAttemptConflictError,
  ConfirmationAttemptStatus,
  ORDER_CONFIRMATION_REPOSITORY_PORT,
  type ConfirmationAttemptRecord,
  type OrderConfirmationRepositoryPort,
} from './order-confirmation.repository.port';

@Injectable()
export class OrderConfirmationService {
  private readonly logger = new Logger(OrderConfirmationService.name);

  constructor(
    @Inject(ORDER_CONFIRMATION_REPOSITORY_PORT) private readonly repository: OrderConfirmationRepositoryPort,
    @Inject(STOCK_ADJUSTMENT_PORT) private readonly stockAdjustment: StockAdjustmentPort,
    @Inject(VENDEDOR_PROFILE_RESOLVER_PORT) private readonly vendedorProfileResolver: VendedorProfileResolverPort,
  ) {}

  async confirm(user: TcpAuthenticatedUser, orderId: string, idempotencyKey?: string): Promise<ConfirmResult> {
    // 1. Authorization: only VENDEDOR can confirm
    if (user.role !== UserRole.VENDEDOR) {
      throw new ForbiddenException('Only vendors can confirm orders');
    }

    // 2. Resolve actor's vendedorId (domain identity)
    const actorVendedorId = await this.vendedorProfileResolver.resolveVendedorIdByAuthUserId(user.userId);

    const key = idempotencyKey ?? `${orderId}:${user.userId}`;

    // 3. Check if idempotency key already exists (read-only, no transaction)
    const existingKey = await this.repository.findAttemptByKey(key);

    if (existingKey) {
      return this.handleExistingKey(existingKey, orderId, actorVendedorId, user);
    }

    // Claim the order and create a visible attempt before any external call.
    let claim: { attempt: ConfirmationAttemptRecord; order: OrderRecord; isNew: boolean };
    try {
      claim = await this.repository.runInTransaction(async (tx) => {
        const order = await tx.lockOrderById(orderId);
        if (!order) throw new NotFoundException('Pedido no encontrado');
        if (order.vendedorId !== actorVendedorId) throw new ForbiddenException('Order does not belong to this vendor');
        if (order.estado !== OrderEstado.PENDIENTE) throw new BadRequestException('El pedido no está en estado confirmable');

        const existing = await tx.findAttemptByKey(key);
        if (existing) return { attempt: existing, order, isNew: false };
        const active = await tx.findActiveAttemptByOrder(orderId);
        if (active) return { attempt: active, order, isNew: false };
        // Fail closed for older unresolved attempts created before the active-order column.
        const unresolved = await tx.findUnresolvedAttemptByOrder(orderId);
        if (unresolved) return { attempt: unresolved, order, isNew: false };
        const created = await tx.createAttempt({
          key, orderId, activeOrderId: orderId, vendedorId: actorVendedorId, status: ConfirmationAttemptStatus.PENDING,
        });
        return { attempt: created, order, isNew: true };
      });
    } catch (error) {
      if (error instanceof ConfirmationAttemptConflictError) {
        const raced = await this.repository.findAttemptByKey(key);
        if (raced) return this.handleExistingKey(raced, orderId, actorVendedorId, user);
        const active = await this.repository.findActiveAttemptByOrder(orderId);
        if (active) return this.handleActiveAttempt(active, orderId, actorVendedorId);
        throw new ConflictException('Order claim changed; retry after reconciliation');
      }
      throw error;
    }

    if (!claim.isNew) {
      return claim.attempt.key === key
        ? this.handleExistingKey(claim.attempt, orderId, actorVendedorId, user)
        : this.handleActiveAttempt(claim.attempt, orderId, actorVendedorId);
    }

    // No orders transaction remains open across the product RPC.
    return this.executeConfirmationFlow(claim.attempt, orderId, actorVendedorId, user, claim.order);
  }

  private handleActiveAttempt(
    attempt: { orderId: string; vendedorId: string; status: ConfirmationAttemptStatus },
    orderId: string,
    actorVendedorId: string,
  ): ConfirmResult {
    if (attempt.orderId !== orderId || attempt.vendedorId !== actorVendedorId) {
      throw new ConflictException('Active order attempt belongs to another order or vendor');
    }
    return { status: ConfirmResultStatus.IN_PROGRESS, orderId, message: 'Another confirmation attempt requires reconciliation' };
  }

  private async handleExistingKey(
    existingKey: ConfirmationAttemptRecord,
    orderId: string,
    actorVendedorId: string,
    user: TcpAuthenticatedUser,
  ): Promise<ConfirmResult> {
    if (existingKey.orderId !== orderId) {
      throw new ConflictException('Idempotency key belongs to different order');
    }
    if (existingKey.vendedorId !== actorVendedorId) {
      throw new ConflictException('Idempotency key belongs to different vendor');
    }

    const order = await this.repository.findOrderById(orderId);
    if (!order) {
      throw new NotFoundException('Pedido no encontrado');
    }
    if (order.vendedorId !== actorVendedorId) {
      throw new ForbiddenException('Order does not belong to this vendor');
    }

    if (existingKey.status === ConfirmationAttemptStatus.CONFIRMED) {
      return { status: ConfirmResultStatus.SUCCESS, orderId, order };
    }

    if (existingKey.status === ConfirmationAttemptStatus.PENDING) {
      return { status: ConfirmResultStatus.IN_PROGRESS, orderId, message: 'Confirmation already in progress or awaiting reconciliation' };
    }

    if (existingKey.status === ConfirmationAttemptStatus.COMPENSATED) {
      return { status: ConfirmResultStatus.COMPENSATED, orderId, message: 'Stock compensation completed; order remains pending' };
    }

    if (existingKey.status === ConfirmationAttemptStatus.AMBIGUOUS) {
      throw new ConflictException('Confirmation timed out with ambiguous state. Manual reconciliation required.');
    }

    if (existingKey.status === ConfirmationAttemptStatus.COMPENSATING) {
      return { status: ConfirmResultStatus.IN_PROGRESS, orderId, message: 'Stock compensation is in progress or requires reconciliation' };
    }

    if ((existingKey.status === ConfirmationAttemptStatus.STOCK_DECREMENTED
      || existingKey.status === ConfirmationAttemptStatus.REQUIRES_COMPENSATION
      || existingKey.status === ConfirmationAttemptStatus.COMPENSATION_AMBIGUOUS)
      && 'activeOrderId' in existingKey && existingKey.activeOrderId !== orderId) {
      throw new ConflictException('Legacy attempt requires manual reconciliation before stock recovery');
    }

    // Only FAILED and recovery states can start work with the existing key.
    if (order.estado !== OrderEstado.PENDIENTE) {
      throw new BadRequestException('El pedido no está en estado confirmable');
    }

    return this.handleExistingKeyWithValidation(existingKey, orderId, actorVendedorId, user);
  }

  private async handleExistingKeyWithValidation(
    existingKey: ConfirmationAttemptRecord,
    orderId: string,
    actorVendedorId: string,
    user: TcpAuthenticatedUser,
  ): Promise<ConfirmResult> {
    switch (existingKey.status) {
      case ConfirmationAttemptStatus.FAILED: {
        let updatedCount: number;
        try {
          updatedCount = await this.repository.reacquireFailedAttempt({ key: existingKey.key, orderId });
        } catch (error) {
          if (!(error instanceof ConfirmationAttemptConflictError)) throw error;
          const active = await this.repository.findActiveAttemptByOrder(orderId);
          if (active) return this.handleActiveAttempt(active, orderId, actorVendedorId);
          throw new ConflictException('Order claim changed; retry after reconciliation');
        }
        if (updatedCount === 0) {
          const currentKey = await this.repository.findAttemptByKey(existingKey.key);
          if (!currentKey) throw new ConflictException('Idempotency key disappeared during retry');
          if (currentKey.status === existingKey.status) throw new ConflictException('Attempt state did not advance; manual reconciliation required');
          return this.handleExistingKey(currentKey, orderId, actorVendedorId, user);
        }
        const order = await this.repository.findOrderById(orderId);
        if (!order) throw new NotFoundException('Pedido no encontrado');
        return this.executeConfirmationFlow(existingKey, orderId, actorVendedorId, user, order);
      }

      case ConfirmationAttemptStatus.STOCK_DECREMENTED: {
        // A known decrement only needs local order finalization; never increment here.
        return this.finalizeOrder(orderId, actorVendedorId, existingKey.key);
      }

      case ConfirmationAttemptStatus.REQUIRES_COMPENSATION:
      case ConfirmationAttemptStatus.COMPENSATION_AMBIGUOUS: {
        const updatedCount = await this.repository.beginCompensation({
          key: existingKey.key, orderId, expectedStatus: existingKey.status,
        });
        if (updatedCount === 0) {
          const currentKey = await this.repository.findAttemptByKey(existingKey.key);
          if (!currentKey) throw new ConflictException('Compensation attempt disappeared');
          if (currentKey.status === existingKey.status) throw new ConflictException('Compensation state did not advance; manual reconciliation required');
          return this.handleExistingKey(currentKey, orderId, actorVendedorId, user);
        }
        const order = await this.repository.findOrderById(orderId);
        if (!order) throw new NotFoundException('Pedido no encontrado');
        return this.executeCompensation(order, user, existingKey.id, existingKey.key);
      }

      default: {
        throw new ConflictException(`Unexpected key status: ${existingKey.status}`);
      }
    }
  }

  private async executeConfirmationFlow(
    attempt: { key: string },
    orderId: string,
    actorVendedorId: string,
    user: TcpAuthenticatedUser,
    order: OrderRecord,
  ): Promise<ConfirmResult> {
    const items = order.items.map((item) => ({ productId: item.productoId, delta: -item.cantidad }));
    try {
      await this.stockAdjustment.adjustStock(items, user, attempt.key);
    } catch (error) {
      if (error instanceof StockAdjustmentOutcomeUnknownError) {
        await this.recordAttemptStatus(attempt.key, orderId, ConfirmationAttemptStatus.PENDING, ConfirmationAttemptStatus.AMBIGUOUS);
        return {
          status: ConfirmResultStatus.AMBIGUOUS,
          orderId,
          message: error instanceof StockAdjustmentTimeoutError
            ? 'Stock adjustment timed out; outcome unknown - manual reconciliation required'
            : 'Stock adjustment outcome unknown - manual reconciliation required',
        };
      }
      // Only a confirmed rejection or pre-send validation failure may release the claim.
      await this.recordAttemptStatus(attempt.key, orderId, ConfirmationAttemptStatus.PENDING, ConfirmationAttemptStatus.FAILED, true);
      throw error;
    }

    // If this marker fails after products committed, PENDING keeps the order fenced.
    await this.recordAttemptStatus(attempt.key, orderId, ConfirmationAttemptStatus.PENDING, ConfirmationAttemptStatus.STOCK_DECREMENTED);
    return this.finalizeOrder(orderId, actorVendedorId, attempt.key);
  }

  private async finalizeOrder(orderId: string, actorVendedorId: string, key: string): Promise<ConfirmResult> {
    return this.repository.runInTransaction(async (tx) => {
      const order = await tx.lockOrderById(orderId);
      if (!order) throw new NotFoundException('Pedido no encontrado');
      if (order.vendedorId !== actorVendedorId) throw new ForbiddenException('Order does not belong to this vendor');
      if (order.estado !== OrderEstado.PENDIENTE) {
        const attempt = await tx.findAttemptByKey(key);
        if (attempt?.status === ConfirmationAttemptStatus.CONFIRMED) {
          return { status: ConfirmResultStatus.SUCCESS, orderId, order };
        }
        throw new BadRequestException('El pedido no está en estado confirmable');
      }

      const updated = await tx.updateOrderStatus(
        orderId, OrderEstado.PENDIENTE, OrderEstado.CONFIRMADO, 'Order confirmed by vendor',
      );
      const claimCount = await tx.updateAttempt({
        key,
        orderId,
        vendedorId: actorVendedorId,
        activeOrderId: orderId,
        expectedStatus: ConfirmationAttemptStatus.STOCK_DECREMENTED,
        nextStatus: ConfirmationAttemptStatus.CONFIRMED,
        clearActiveOrder: true,
      });
      if (claimCount !== 1) throw new ConflictException('Confirmation attempt changed before finalization');
      return { status: ConfirmResultStatus.SUCCESS, orderId, order: updated };
    });
  }

  /** A compensation always reuses the same products key, including after a lost reply. */
  private async executeCompensation(
    order: OrderRecord,
    user: TcpAuthenticatedUser,
    attemptId: string,
    originalKey: string,
  ): Promise<ConfirmResult> {
    const compensationKey = `compensate-${attemptId}`;
    const items = order.items.map((i) => ({ productId: i.productoId, delta: i.cantidad })); // POSITIVE delta = increment

    try {
      await this.stockAdjustment.incrementStock(items, user, compensationKey);
    } catch (error) {
      if (error instanceof StockAdjustmentOutcomeUnknownError) {
        await this.recordAttemptStatus(originalKey, order.id, ConfirmationAttemptStatus.COMPENSATING, ConfirmationAttemptStatus.COMPENSATION_AMBIGUOUS);
        return { status: ConfirmResultStatus.COMPENSATION_AMBIGUOUS, orderId: order.id, message: 'Compensation outcome unknown; retry only with the original attempt key' };
      }
      await this.recordAttemptStatus(originalKey, order.id, ConfirmationAttemptStatus.COMPENSATING, ConfirmationAttemptStatus.REQUIRES_COMPENSATION);
      this.logger.error(`Compensation rejected for order ${order.id}, key ${originalKey}:`, error);
      throw error;
    }

    await this.recordAttemptStatus(originalKey, order.id, ConfirmationAttemptStatus.COMPENSATING, ConfirmationAttemptStatus.COMPENSATED, true);
    return { status: ConfirmResultStatus.COMPENSATED, orderId: order.id, message: 'Stock compensation completed; order remains pending' };
  }

  /** A single compare-and-swap is a short local write; failure leaves the fence in place. */
  private async recordAttemptStatus(
    key: string,
    orderId: string,
    previous: ConfirmationAttemptStatus,
    next: ConfirmationAttemptStatus,
    release = false,
  ): Promise<void> {
    const updatedCount = await this.repository.transitionAttempt({
      key,
      orderId,
      expectedStatus: previous,
      nextStatus: next,
      releaseActiveOrder: release,
    });
    if (updatedCount !== 1) throw new ConflictException('Confirmation attempt changed before status update');
  }
}

export enum ConfirmResultStatus {
  SUCCESS = 'SUCCESS',
  IN_PROGRESS = 'IN_PROGRESS',
  AMBIGUOUS = 'AMBIGUOUS',
  COMPENSATED = 'COMPENSATED',
  COMPENSATION_AMBIGUOUS = 'COMPENSATION_AMBIGUOUS',
}

export interface ConfirmResult {
  readonly status: ConfirmResultStatus;
  readonly orderId: string;
  readonly message?: string;
  readonly order?: OrderRecord;
}

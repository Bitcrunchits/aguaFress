import { BadRequestException, ConflictException, Controller, NotFoundException } from '@nestjs/common';
import { UserRole, type OrderJobStatusResponse, type OrderListResponseV2, type PaginatedResponse } from '@agua/contracts';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { TcpPayloadAdapter } from '../tcp/tcp-payload-adapter.service';
import type { TcpAuthenticatedUser, TcpPayload } from '../tcp/tcp-payload';
import {
  parseCancelOrderRequest,
  parseConfirmOrderRequest,
  parseCreateOrderRequest,
  parseUpdateOrderStatusRequest,
  readOptionalOrderEstadoQuery,
  readPositiveIntQuery,
  type OrderResponse,
  type OrderResponseV2,
  type ConfirmOrderResponseV2,
  type ConfirmOrderOutcomeResponse,
} from './orders.dto';
import { OrdersService } from './orders.service';
import { OrderConfirmationService, ConfirmResultStatus } from './order-confirmation.service';
import { OrderCommandTrackingService } from './jobs/order-command-tracking.service';
import { toOrderResponse } from './orders.mapper';

@Controller()
export class OrdersController {
  constructor(
    private readonly payloadAdapter: TcpPayloadAdapter,
    private readonly ordersService: OrdersService,
    private readonly confirmationService: OrderConfirmationService,
    private readonly trackingService: OrderCommandTrackingService,
  ) {}

  @MessagePattern('orders.list')
  list(@Payload() payload: TcpPayload): Promise<PaginatedResponse<OrderListResponseV2>> {
    const user = this.payloadAdapter.requireUser(payload);
    // clienteUserId is the AUTH_USER.id of the target cliente (JWT `sub`), NOT
    // CLIENTE.id — same V1-compat identity as OrderResponse.clienteId.
    const clienteUserId = readOptionalQueryString(payload.query?.clienteUserId);
    const estado = readOptionalOrderEstadoQuery(payload.query?.estado);
    const page = readPositiveIntQuery(payload.query?.page, 1);
    const limit = readPositiveIntQuery(payload.query?.limit, 20);
    return this.ordersService.list(user, page, limit, clienteUserId, estado);
  }

  @MessagePattern('orders.get_by_id')
  getById(@Payload() payload: TcpPayload): Promise<OrderResponseV2> {
    const user = this.payloadAdapter.requireUser(payload);
    return this.ordersService.getById(user, readQueryId(payload));
  }

  @MessagePattern('orders.create')
  create(@Payload() payload: TcpPayload): Promise<OrderResponse> {
    const user = this.payloadAdapter.requireUser(payload);
    return this.ordersService.create(user, parseCreateOrderRequest(payload.body));
  }

  @MessagePattern('orders.job_status')
  async jobStatus(@Payload() payload: TcpPayload): Promise<OrderJobStatusResponse> {
    const user = this.payloadAdapter.requireUser(payload);
    const status = await this.trackingService.findByTrackingId(readQueryId(payload));
    if (status === null || !canReadJobStatus(user, status)) {
      throw new NotFoundException('Order job was not found');
    }

    return status;
  }

  @MessagePattern('orders.status_update')
  updateStatus(@Payload() payload: TcpPayload): Promise<OrderResponse> {
    const user = this.payloadAdapter.requireUser(payload);
    const request = parseUpdateOrderStatusRequest(payload.body);
    return this.ordersService.updateStatus(user, request.id, request.estado, request.notas);
  }

  @MessagePattern('orders.cancel')
  cancel(@Payload() payload: TcpPayload): Promise<OrderResponse> {
    const user = this.payloadAdapter.requireUser(payload);
    const request = parseCancelOrderRequest(payload.body);
    return this.ordersService.cancel(user, request.id, request.motivo);
  }

  @MessagePattern('orders.confirm')
  async confirm(@Payload() payload: TcpPayload): Promise<ConfirmOrderResponseV2 | ConfirmOrderOutcomeResponse> {
    const user = this.payloadAdapter.requireUser(payload);
    const request = parseConfirmOrderRequest(payload.body);
    const result = await this.confirmationService.confirm(user, request.id, request.idempotencyKey);

    // Build versioned response
    if (result.status === ConfirmResultStatus.SUCCESS) {
      if (!result.order) throw new ConflictException('Confirmed order result has no order');
      return {
        ...toOrderResponse(result.order),
        confirmationStatus: result.status,
      };
    }

    return {
      status: result.status,
      orderId: result.orderId,
      message: result.message,
    };
  }
}

function readQueryId(payload: TcpPayload): string {
  const id = payload.query?.id;
  if (id === undefined || id.trim() === '') {
    throw new BadRequestException('Order id is required');
  }

  return id;
}

function readOptionalQueryString(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }

  return value;
}

function canReadJobStatus(user: TcpAuthenticatedUser, status: OrderJobStatusResponse): boolean {
  if (user.role === UserRole.SUPER_ADMIN) {
    return true;
  }

  return user.role === UserRole.CLIENTE && status.clienteId === user.userId;
}

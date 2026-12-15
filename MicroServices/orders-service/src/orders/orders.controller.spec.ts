import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { MetodoPago, OrderEstado, OrderJobStatus, UserRole, type OrderListResponse } from '@agua/contracts';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { OrderConfirmationService, ConfirmResultStatus } from './order-confirmation.service';
import { TcpPayloadAdapter } from '../tcp/tcp-payload-adapter.service';
import type { OrderResponse } from './orders.dto';
import type { TcpPayload } from '../tcp/tcp-payload';
import { OrderCommandTrackingService } from './jobs/order-command-tracking.service';

describe('OrdersController', () => {
  const orderResponse: OrderResponse = {
    id: 'order-1',
    pedidoNumero: '000001',
    clienteId: 'jwt-user',
    vendedorId: 'vendedor-1',
    items: [],
    totalSinIva: 0,
    iva: 0,
    total: 0,
    estado: OrderEstado.PENDIENTE,
    metodoPago: MetodoPago.CONTRA_ENTREGA,
    direccion: { calle: 'San Martin', numero: '123', ciudad: 'Mendoza', provincia: 'Mendoza' },
    createdAt: '2026-07-16T10:00:00.000Z',
    updatedAt: '2026-07-16T10:00:00.000Z',
  };

  const orderRecord = {
    id: 'order-1',
    pedidoNumero: '000001',
    usuarioId: 'jwt-user',
    vendedorId: 'vendedor-1',
    items: [],
    totalSinIva: 0,
    iva: 0,
    total: 0,
    estado: OrderEstado.PENDIENTE,
    metodoPago: MetodoPago.CONTRA_ENTREGA,
    direccion: { calle: 'San Martin', numero: '123', ciudad: 'Mendoza', provincia: 'Mendoza' },
    observaciones: null,
    createdAt: new Date('2026-07-16T10:00:00.000Z'),
    updatedAt: new Date('2026-07-16T10:00:00.000Z'),
  };

  const orderListResponse: OrderListResponse = {
    id: 'order-1',
    pedidoNumero: '000001',
    estado: OrderEstado.PENDIENTE,
    total: 0,
    createdAt: '2026-07-16T10:00:00.000Z',
  };

  let ordersService: jest.Mocked<Pick<OrdersService, 'create' | 'getById' | 'list' | 'updateStatus' | 'cancel'>>;
  let confirmationService: jest.Mocked<Pick<OrderConfirmationService, 'confirm'>>;
  let trackingService: jest.Mocked<Pick<OrderCommandTrackingService, 'findByTrackingId'>>;
  let controller: OrdersController;

  beforeEach(async () => {
    ordersService = {
      create: jest.fn().mockResolvedValue(orderResponse),
      getById: jest.fn().mockResolvedValue(orderResponse),
      list: jest.fn().mockResolvedValue({ data: [orderListResponse], pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } }),
      updateStatus: jest.fn().mockResolvedValue(orderResponse),
      cancel: jest.fn().mockResolvedValue(orderResponse),
    };
    confirmationService = {
      confirm: jest.fn().mockResolvedValue({ status: ConfirmResultStatus.SUCCESS, orderId: 'order-1', order: orderRecord }),
    };
    trackingService = {
      findByTrackingId: jest.fn().mockResolvedValue({
        clienteId: 'jwt-user',
        idempotencyKey: 'idem-1',
        jobId: 'orders.create:jwt-user:idem-1',
        trackingId: 'tracking-1',
        status: OrderJobStatus.COMPLETED,
        orderId: 'order-1',
        attempts: 1,
        createdAt: '2026-07-16T10:00:00.000Z',
        updatedAt: '2026-07-16T10:01:00.000Z',
      }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [OrdersController],
      providers: [
        TcpPayloadAdapter,
        { provide: OrdersService, useValue: ordersService },
        { provide: OrderConfirmationService, useValue: confirmationService },
        { provide: OrderCommandTrackingService, useValue: trackingService },
      ],
    }).compile();

    controller = moduleRef.get(OrdersController);
  });

  it('creates orders using JWT user context and ignoring body userId', async () => {
    const payload = authenticatedPayload({ body: { userId: 'body-user', vendedorId: 'vendedor-1', metodoPago: MetodoPago.CONTRA_ENTREGA, direccion: orderResponse.direccion } });

    await expect(controller.create(payload)).resolves.toBe(orderResponse);

    expect(ordersService.create).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jwt-user' }), {
      vendedorId: 'vendedor-1',
      metodoPago: MetodoPago.CONTRA_ENTREGA,
      direccion: orderResponse.direccion,
      observaciones: undefined,
    });
  });

  it('routes order reads and state mutations through TCP message patterns', async () => {
    await controller.list(authenticatedPayload());
    await controller.getById(authenticatedPayload({ query: { id: 'order-1' } }));
    await controller.updateStatus(authenticatedPayload({ body: { id: 'order-1', estado: OrderEstado.EN_CAMINO, notas: 'on route' } }));
    await controller.cancel(authenticatedPayload({ body: { id: 'order-1', motivo: 'customer requested' } }));
    await controller.confirm(authenticatedPayload({ body: { id: 'order-1' } }));

    expect(ordersService.list).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jwt-user' }), 1, 20, undefined, undefined);
    expect(ordersService.getById).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jwt-user' }), 'order-1');
    expect(ordersService.updateStatus).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jwt-user' }), 'order-1', OrderEstado.EN_CAMINO, 'on route');
    expect(ordersService.cancel).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jwt-user' }), 'order-1', 'customer requested');
    expect(confirmationService.confirm).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jwt-user' }), 'order-1', undefined);
  });

  it('passes clienteUserId query filter to list for vendedor order history', async () => {
    await controller.list(authenticatedPayload({ query: { clienteUserId: 'cliente-user-1' } }));

    expect(ordersService.list).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'jwt-user' }),
      1,
      20,
      'cliente-user-1',
      undefined,
    );
  });

  it('passes estado query filter to list', async () => {
    await controller.list(authenticatedPayload({ query: { estado: OrderEstado.CONFIRMADO } }));

    expect(ordersService.list).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'jwt-user' }),
      1,
      20,
      undefined,
      OrderEstado.CONFIRMADO,
    );
  });

  it('passes estado and clienteUserId query filters together', async () => {
    await controller.list(authenticatedPayload({ query: { estado: OrderEstado.EN_CAMINO, clienteUserId: 'cliente-user-1' } }));

    expect(ordersService.list).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'jwt-user' }),
      1,
      20,
      'cliente-user-1',
      OrderEstado.EN_CAMINO,
    );
  });

  it('treats an empty estado query value as absent', async () => {
    await controller.list(authenticatedPayload({ query: { estado: '   ' } }));

    expect(ordersService.list).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jwt-user' }), 1, 20, undefined, undefined);
  });

  it('rejects an invalid estado query value', () => {
    expect(() => controller.list(authenticatedPayload({ query: { estado: 'desconocido' } }))).toThrow(BadRequestException);
    expect(ordersService.list).not.toHaveBeenCalled();
  });

  it('lists orders with default pagination when page/limit/clienteUserId are absent', async () => {
    await controller.list(authenticatedPayload());

    expect(ordersService.list).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jwt-user' }), 1, 20, undefined, undefined);
  });

  it('passes page and limit query values to list', async () => {
    await controller.list(authenticatedPayload({ query: { page: '3', limit: '50' } }));

    expect(ordersService.list).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jwt-user' }), 3, 50, undefined, undefined);
  });

  it('rejects a non-numeric page query value', async () => {
    expect(() => controller.list(authenticatedPayload({ query: { page: 'abc' } }))).toThrow(BadRequestException);
  });

  it('throws a controlled request exception when get by id receives no id', async () => {
    expect(() => controller.getById(authenticatedPayload({ query: {} }))).toThrow(BadRequestException);
  });

  it('returns async order job status by tracking id without requiring body identity', async () => {
    await expect(controller.jobStatus(authenticatedPayload({ query: { id: 'tracking-1' }, body: { userId: 'body-user' } }))).resolves.toEqual(expect.objectContaining({
      trackingId: 'tracking-1',
      status: OrderJobStatus.COMPLETED,
      orderId: 'order-1',
    }));

    expect(trackingService.findByTrackingId).toHaveBeenCalledWith('tracking-1');
  });

  it('hides async order job status from other authenticated clientes', async () => {
    trackingService.findByTrackingId.mockResolvedValueOnce({
      clienteId: 'other-cliente',
      idempotencyKey: 'idem-1',
      jobId: 'orders.create:other-cliente:idem-1',
      trackingId: 'tracking-1',
      status: OrderJobStatus.COMPLETED,
      attempts: 1,
      createdAt: '2026-07-16T10:00:00.000Z',
      updatedAt: '2026-07-16T10:01:00.000Z',
    });

    await expect(controller.jobStatus(authenticatedPayload({ query: { id: 'tracking-1' } }))).rejects.toThrow(NotFoundException);
  });

  it('allows super admins to inspect async order job status', async () => {
    await expect(controller.jobStatus(authenticatedPayload({
      query: { id: 'tracking-1' },
      user: { sub: 'admin-user', email: 'admin@test.com', role: UserRole.SUPER_ADMIN },
    }))).resolves.toEqual(expect.objectContaining({ trackingId: 'tracking-1' }));
  });

  it('throws a controlled request exception when job status receives no id', async () => {
    await expect(controller.jobStatus(authenticatedPayload({ query: {} }))).rejects.toThrow(BadRequestException);
  });

  it('exposes the required order TCP message patterns', () => {
    expect(messagePatternFor('list')).toBe('orders.list');
    expect(messagePatternFor('getById')).toBe('orders.get_by_id');
    expect(messagePatternFor('create')).toBe('orders.create');
    expect(messagePatternFor('jobStatus')).toBe('orders.job_status');
    expect(messagePatternFor('updateStatus')).toBe('orders.status_update');
    expect(messagePatternFor('cancel')).toBe('orders.cancel');
    expect(messagePatternFor('confirm')).toBe('orders.confirm');
  });

  function messagePatternFor(methodName: keyof OrdersController): string {
    const method = OrdersController.prototype[methodName];
    const pattern = Reflect.getMetadata(PATTERN_METADATA, method) as readonly string[] | undefined;
    const [firstPattern] = pattern ?? [];
    if (firstPattern === undefined) {
      throw new Error(`Missing TCP pattern for ${String(methodName)}`);
    }

    return firstPattern;
  }

  function authenticatedPayload(overrides: Partial<TcpPayload> = {}): TcpPayload {
    return {
      user: { sub: 'jwt-user', email: 'jwt-user@test.com', role: UserRole.CLIENTE },
      ...overrides,
    };
  }
});
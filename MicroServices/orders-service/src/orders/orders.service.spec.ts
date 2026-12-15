import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { MetodoPago, OrderEstado, UserRole } from '@agua/contracts';
import type { ProductSnapshot, ScopedProductCatalogPort, StockAdjustmentPort } from '../products/product-catalog.port';
import type { CartRecord } from '../cart/cart.repository';
import type { OrderRecord, OrdersRepository, OrdersRepositoryV2 } from './orders.repository';
import { OrdersService } from './orders.service';
import { OrderConfirmationService, ConfirmResultStatus } from './order-confirmation.service';
import type { ConfirmationOrderPort } from './order-confirmation.repository.port';
import { PrismaOrderConfirmationRepository } from './prisma-order-confirmation.repository';
import type { ScopedClienteProfileResolverPort } from './cliente-profile-resolver.port';
import type { VendedorProfileResolverPort } from './vendedor-profile-resolver.port';
import type { VendedorProfileNamesResolverPort } from './vendedor-profile-names-resolver.port';
import { PrismaService } from '../common/prisma.service';
import { IdempotencyStatus } from '../generated/prisma';
import { StockAdjustmentOutcomeUnknownError, StockAdjustmentTimeoutError } from '../products/product-catalog.port';
import { TcpProductCatalogAdapter } from '../products/tcp-product-catalog.adapter';
import type { ClientProxy } from '@nestjs/microservices';
import { throwError } from 'rxjs';

describe('OrdersService', () => {
  // Module-level constants for test helpers
  const createdAt = new Date('2026-07-16T10:00:00.000Z');
  const updatedAt = new Date('2026-07-16T10:05:00.000Z');
  const clienteId = 'cliente-1';
  const vendedorId = 'vendedor-1';
  const direccion = { calle: 'San Martin', numero: '123', ciudad: 'Mendoza', provincia: 'Mendoza' };

  function clienteUser() {
    return { userId: clienteId, email: 'cliente@test.com', role: UserRole.CLIENTE };
  }

  function vendedorUser(overrides: Partial<{ userId: string }> = {}) {
    return { userId: overrides.userId ?? vendedorId, email: 'vendedor@test.com', role: UserRole.VENDEDOR };
  }

  function superAdminUser() {
    return { userId: 'admin-1', email: 'admin@test.com', role: UserRole.SUPER_ADMIN };
  }

  function cartRecord(): CartRecord {
    return {
      id: 'cart-1',
      usuarioId: clienteId,
      vendedorId,
      expiresAt: new Date('2026-07-16T11:00:00.000Z'),
      items: [{ id: 'cart-item-1', productoId: 'product-1', nombre: 'Cart snapshot name', cantidad: 2, precioUnitario: 1000 }],
    };
  }

  function productSnapshot(overrides: Partial<ProductSnapshot> = {}): ProductSnapshot {
    return {
      id: 'product-1',
      vendedorId,
      nombre: 'Agua 20L',
      precioFinal: 1500,
      stock: 10,
      activo: true,
      mostrarPrecio: true,
      ...overrides,
    };
  }

  function orderRecord(overrides: Partial<OrderRecord> = {}): OrderRecord {
    return {
      id: 'order-1',
      pedidoNumero: '000001',
      usuarioId: clienteId,
      vendedorId,
      estado: OrderEstado.PENDIENTE,
      metodoPago: MetodoPago.CONTRA_ENTREGA,
      direccion,
      observaciones: null,
      totalSinIva: 1652.89,
      iva: 347.11,
      total: 2000,
      createdAt,
      updatedAt,
      items: [orderItemRecord()],
      ...overrides,
    };
  }

  function orderItemRecord(overrides: Partial<OrderRecord['items'][number]> = {}): OrderRecord['items'][number] {
    return {
      id: 'order-item-1',
      productoId: 'product-1',
      nombre: 'Cart snapshot name',
      cantidad: 2,
      precioUnitario: 1000,
      ...overrides,
    };
  }

  let ordersRepository: jest.Mocked<Pick<OrdersRepository,
    | 'createFromCart'
    | 'findById'
    | 'findMany'
    | 'findManyForCliente'
    | 'findManyForVendedor'
    | 'findManyForVendedorCliente'
    | 'updateStatus'
  >>;
  let ordersRepositoryV2: jest.Mocked<Pick<OrdersRepositoryV2,
    | 'findManyFiltered'
    | 'findManyForClienteFiltered'
    | 'findManyForVendedorFiltered'
    | 'findManyForVendedorClienteFiltered'
  >>;
  let productCatalog: jest.Mocked<ScopedProductCatalogPort>;
  let vendedorProfileResolver: jest.Mocked<VendedorProfileResolverPort>;
  let clienteProfileResolver: jest.Mocked<ScopedClienteProfileResolverPort>;
  let vendedorProfileNamesResolver: jest.Mocked<VendedorProfileNamesResolverPort>;
  let service: OrdersService;

  beforeEach(() => {
    ordersRepository = {
      createFromCart: jest.fn(),
      findById: jest.fn(),
      findMany: jest.fn(),
      findManyForCliente: jest.fn(),
      findManyForVendedor: jest.fn(),
      findManyForVendedorCliente: jest.fn(),
      updateStatus: jest.fn(),
    };
    ordersRepositoryV2 = {
      findManyFiltered: jest.fn(),
      findManyForClienteFiltered: jest.fn(),
      findManyForVendedorFiltered: jest.fn(),
      findManyForVendedorClienteFiltered: jest.fn(),
    };
    productCatalog = {
      getSnapshot: jest.fn(),
      getScopedSnapshot: jest.fn(),
    };
    vendedorProfileResolver = {
      resolveVendedorIdByAuthUserId: jest.fn().mockResolvedValue(vendedorId),
    };
    clienteProfileResolver = {
      resolveNamesByAuthUserIds: jest.fn().mockResolvedValue(new Map()),
      resolveScopedNamesByAuthUserIds: jest.fn().mockResolvedValue(new Map()),
    };
    vendedorProfileNamesResolver = {
      resolveNamesByIds: jest.fn().mockResolvedValue(new Map()),
    };

    service = new OrdersService(
      ordersRepository,
      productCatalog,
      () => createdAt,
      vendedorProfileResolver,
      clienteProfileResolver,
      vendedorProfileNamesResolver,
      ordersRepositoryV2,
    );

    jest.clearAllMocks();
  });

  it('creates an order from persisted cart item snapshots while product lookup only validates availability', async () => {
    productCatalog.getScopedSnapshot.mockResolvedValue(productSnapshot({ nombre: 'Fresh product name', precioFinal: 9999 }));
    ordersRepository.createFromCart.mockImplementation(async (input) => {
      await input.validateCartItems(cartRecord());
      return orderRecord({
        items: [orderItemRecord({ nombre: 'Cart snapshot name', cantidad: 2, precioUnitario: 1000 })],
      });
    });

    const order = await service.create(clienteUser(), { vendedorId, metodoPago: MetodoPago.CONTRA_ENTREGA, direccion });

    expect(ordersRepository.createFromCart).toHaveBeenCalledWith(expect.objectContaining({
      clienteId,
      vendedorId,
      now: createdAt,
      metodoPago: MetodoPago.CONTRA_ENTREGA,
      direccion,
      observaciones: undefined,
    }));
    expect(productCatalog.getScopedSnapshot).toHaveBeenCalledWith('product-1', clienteUser(), expect.any(Number));
    expect(order).toMatchObject({
      id: 'order-1',
      pedidoNumero: '000001',
      clienteId,
      vendedorId,
      estado: OrderEstado.PENDIENTE,
      metodoPago: MetodoPago.CONTRA_ENTREGA,
      total: 2000,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    });
    expect(order.items).toEqual([{ productId: 'product-1', nombre: 'Cart snapshot name', cantidad: 2, precioUnitario: 1000 }]);
  });

  it('returns controlled unavailable and does not create or clear cart when product refresh fails', async () => {
    productCatalog.getScopedSnapshot.mockRejectedValue(new ServiceUnavailableException('Product catalog is unavailable'));
    ordersRepository.createFromCart.mockImplementation(async (input) => {
      await input.validateCartItems(cartRecord());
      return orderRecord();
    });

    await expect(service.create(clienteUser(), { vendedorId, metodoPago: MetodoPago.CONTRA_ENTREGA, direccion })).rejects.toThrow(
      ServiceUnavailableException,
    );

    expect(productCatalog.getScopedSnapshot).toHaveBeenCalledWith('product-1', clienteUser(), expect.any(Number));
  });

  it.each([
    [new NotFoundException('Product was not found'), NotFoundException],
    [new ServiceUnavailableException('Invalid snapshot'), ServiceUnavailableException],
  ])('does not complete checkout for catalog failure %p', async (failure, exception) => {
    productCatalog.getScopedSnapshot.mockRejectedValue(failure);
    let validated = false;
    ordersRepository.createFromCart.mockImplementation(async (input) => {
      await input.validateCartItems(cartRecord());
      validated = true;
      return orderRecord();
    });
    await expect(service.create(clienteUser(), { vendedorId, metodoPago: MetodoPago.CONTRA_ENTREGA, direccion })).rejects.toThrow(exception);
    expect(validated).toBe(false);
    expect(productCatalog.getScopedSnapshot).toHaveBeenCalledWith('product-1', clienteUser(), expect.any(Number));
  });

  it('does not complete checkout for insufficient stock', async () => {
    productCatalog.getScopedSnapshot.mockResolvedValue(productSnapshot({ stock: 1 }));
    let validated = false;
    ordersRepository.createFromCart.mockImplementation(async (input) => {
      await input.validateCartItems(cartRecord());
      validated = true;
      return orderRecord();
    });
    await expect(service.create(clienteUser(), { vendedorId, metodoPago: MetodoPago.CONTRA_ENTREGA, direccion })).rejects.toThrow(ServiceUnavailableException);
    expect(validated).toBe(false);
  });

  it('allows a cliente to read only their own order', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ usuarioId: clienteId }));

    await expect(service.getById(clienteUser(), 'order-1')).resolves.toMatchObject({ id: 'order-1', clienteId });

    ordersRepository.findById.mockResolvedValue(orderRecord({ usuarioId: 'cliente-2' }));
    await expect(service.getById(clienteUser(), 'order-1')).rejects.toThrow(ForbiddenException);
  });

  it('scopes order lists by caller role', async () => {
    ordersRepository.findManyForCliente.mockResolvedValue({ orders: [orderRecord({ id: 'cliente-order' })], total: 1 });
    ordersRepository.findManyForVendedor.mockResolvedValue({ orders: [orderRecord({ id: 'vendedor-order' })], total: 1 });
    ordersRepository.findMany.mockResolvedValue({ orders: [orderRecord({ id: 'admin-visible-order' })], total: 1 });

    await expect(service.list(clienteUser())).resolves.toEqual({
      data: [expect.objectContaining({ id: 'cliente-order' })],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    await expect(service.list(vendedorUser())).resolves.toEqual({
      data: [expect.objectContaining({ id: 'vendedor-order' })],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    await expect(service.list(superAdminUser())).resolves.toEqual({
      data: [expect.objectContaining({ id: 'admin-visible-order' })],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });

    expect(ordersRepository.findManyForCliente).toHaveBeenCalledWith(clienteId, 1, 20);
    expect(ordersRepository.findManyForVendedor).toHaveBeenCalledWith(vendedorId, 1, 20);
    expect(vendedorProfileResolver.resolveVendedorIdByAuthUserId).toHaveBeenCalledWith(vendedorId);
    expect(ordersRepository.findMany).toHaveBeenCalledWith(1, 20);
    expect(ordersRepositoryV2.findManyForClienteFiltered).not.toHaveBeenCalled();
    expect(ordersRepositoryV2.findManyForVendedorFiltered).not.toHaveBeenCalled();
    expect(ordersRepositoryV2.findManyFiltered).not.toHaveBeenCalled();
  });

  it('narrows vendedor order list to a single cliente when clienteUserId is provided', async () => {
    ordersRepository.findManyForVendedorCliente.mockResolvedValue({ orders: [orderRecord({ id: 'cliente-scoped-order' })], total: 1 });

    await expect(service.list(vendedorUser(), 1, 20, 'cliente-user-1')).resolves.toEqual({
      data: [expect.objectContaining({ id: 'cliente-scoped-order' })],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });

    expect(ordersRepository.findManyForVendedorCliente).toHaveBeenCalledWith(vendedorId, 'cliente-user-1', 1, 20);
  });

  it('propagates estado through every role list path', async () => {
    ordersRepositoryV2.findManyForClienteFiltered.mockResolvedValue({ orders: [], total: 0 });
    ordersRepositoryV2.findManyForVendedorFiltered.mockResolvedValue({ orders: [], total: 0 });
    ordersRepositoryV2.findManyFiltered.mockResolvedValue({ orders: [], total: 0 });

    await service.list(clienteUser(), 1, 20, undefined, OrderEstado.ENTREGADO);
    await service.list(vendedorUser(), 1, 20, undefined, OrderEstado.ENTREGADO);
    await service.list(superAdminUser(), 1, 20, 'ignored-cliente', OrderEstado.ENTREGADO);

    expect(ordersRepositoryV2.findManyForClienteFiltered).toHaveBeenCalledWith(clienteId, 1, 20, OrderEstado.ENTREGADO);
    expect(ordersRepositoryV2.findManyForVendedorFiltered).toHaveBeenCalledWith(vendedorId, 1, 20, OrderEstado.ENTREGADO);
    expect(ordersRepositoryV2.findManyFiltered).toHaveBeenCalledWith(1, 20, OrderEstado.ENTREGADO);
    expect(ordersRepositoryV2.findManyForVendedorClienteFiltered).not.toHaveBeenCalled();
    expect(ordersRepository.findManyForCliente).not.toHaveBeenCalled();
    expect(ordersRepository.findManyForVendedor).not.toHaveBeenCalled();
    expect(ordersRepository.findMany).not.toHaveBeenCalled();
    expect(ordersRepository.findManyForVendedorCliente).not.toHaveBeenCalled();
  });

  it('combines estado and clienteUserId on the vendedor-cliente path', async () => {
    ordersRepositoryV2.findManyForVendedorClienteFiltered.mockResolvedValue({ orders: [], total: 0 });

    await service.list(vendedorUser(), 2, 10, 'cliente-user-1', OrderEstado.CANCELADO);

    expect(ordersRepositoryV2.findManyForVendedorClienteFiltered).toHaveBeenCalledWith(
      vendedorId,
      'cliente-user-1',
      2,
      10,
      OrderEstado.CANCELADO,
    );
    expect(ordersRepository.findManyForVendedorCliente).not.toHaveBeenCalled();
  });

  it('keeps clienteUserId vendedor-only when a cliente passes it', async () => {
    ordersRepositoryV2.findManyForClienteFiltered.mockResolvedValue({ orders: [], total: 0 });

    await service.list(clienteUser(), 1, 20, 'otro-cliente', OrderEstado.PENDIENTE);

    expect(ordersRepositoryV2.findManyForClienteFiltered).toHaveBeenCalledWith(clienteId, 1, 20, OrderEstado.PENDIENTE);
    expect(ordersRepositoryV2.findManyForVendedorClienteFiltered).not.toHaveBeenCalled();
    expect(ordersRepository.findManyForVendedorCliente).not.toHaveBeenCalled();
  });

  it('lists all vendedor orders without a cliente filter when clienteUserId is absent', async () => {
    ordersRepository.findManyForVendedor.mockResolvedValue({ orders: [orderRecord({ id: 'vendedor-order' })], total: 1 });

    await expect(service.list(vendedorUser())).resolves.toEqual({
      data: [expect.objectContaining({ id: 'vendedor-order' })],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });

    expect(ordersRepository.findManyForVendedor).toHaveBeenCalledWith(vendedorId, 1, 20);
  });

  it('resolves vendedor AUTH_USER.id to domain vendedorId before vendedor reads when identities differ', async () => {
    vendedorProfileResolver.resolveVendedorIdByAuthUserId.mockResolvedValue('domain-vendedor-1');
    ordersRepository.findManyForVendedor.mockResolvedValue({ orders: [orderRecord({ id: 'domain-scoped-order', vendedorId: 'domain-vendedor-1' })], total: 1 });
    ordersRepository.findById.mockResolvedValue(orderRecord({ id: 'domain-scoped-order', vendedorId: 'domain-vendedor-1' }));

    await expect(service.list(vendedorUser({ userId: 'auth-user-1' }))).resolves.toEqual({
      data: [expect.objectContaining({ id: 'domain-scoped-order' })],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    await expect(service.getById(vendedorUser({ userId: 'auth-user-1' }), 'domain-scoped-order')).resolves.toMatchObject({
      id: 'domain-scoped-order',
      vendedorId: 'domain-vendedor-1',
    });

    expect(vendedorProfileResolver.resolveVendedorIdByAuthUserId).toHaveBeenCalledWith('auth-user-1');
    expect(ordersRepository.findManyForVendedor).toHaveBeenCalledWith('domain-vendedor-1', 1, 20);
  });

  it('enriches vendedor order lists with server-resolved cliente names in one batch', async () => {
    ordersRepository.findManyForVendedor.mockResolvedValue({ orders: [orderRecord({ id: 'order-1', usuarioId: clienteId })], total: 1 });
    clienteProfileResolver.resolveScopedNamesByAuthUserIds.mockResolvedValue(new Map([[clienteId, { nombre: 'Juan', apellido: 'Pérez' }]]));

    const result = await service.list(vendedorUser());

    expect(result.data[0]).toMatchObject({ id: 'order-1', clienteNombre: 'Juan', clienteApellido: 'Pérez' });
    expect(clienteProfileResolver.resolveScopedNamesByAuthUserIds).toHaveBeenCalledWith([clienteId], UserRole.VENDEDOR, vendedorId);
  });

  it('deduplicates usuarioIds before resolving names in a single batch', async () => {
    ordersRepository.findManyForVendedor.mockResolvedValue({
      orders: [orderRecord({ id: 'order-1', usuarioId: clienteId }), orderRecord({ id: 'order-2', usuarioId: clienteId })],
      total: 2,
    });
    clienteProfileResolver.resolveScopedNamesByAuthUserIds.mockResolvedValue(new Map([[clienteId, { nombre: 'Juan', apellido: '' }]]));

    await service.list(vendedorUser());

    expect(clienteProfileResolver.resolveScopedNamesByAuthUserIds).toHaveBeenCalledWith([clienteId], UserRole.VENDEDOR, vendedorId);
  });

  it('leaves cliente name fields undefined for a cliente listing their own orders without a resolver call', async () => {
    ordersRepository.findManyForCliente.mockResolvedValue({ orders: [orderRecord({ id: 'order-1' })], total: 1 });

    const result = await service.list(clienteUser());

    expect(result.data[0]).toMatchObject({ id: 'order-1' });
    expect(result.data[0].clienteNombre).toBeUndefined();
    expect(result.data[0].clienteApellido).toBeUndefined();
    expect(clienteProfileResolver.resolveScopedNamesByAuthUserIds).not.toHaveBeenCalled();
  });

  it('restores vendedorId and enriches list items with resolved vendedor names for a cliente read', async () => {
    ordersRepository.findManyForCliente.mockResolvedValue({ orders: [orderRecord({ id: 'order-1' })], total: 1 });
    vendedorProfileNamesResolver.resolveNamesByIds.mockResolvedValue(
      new Map([[vendedorId, { nombre: 'Juan', empresa: 'Acme SA' }]]),
    );

    const result = await service.list(clienteUser());

    expect(result.data[0]).toMatchObject({
      id: 'order-1',
      vendedorId,
      vendedorNombre: 'Juan',
      vendedorEmpresa: 'Acme SA',
    });
    expect(vendedorProfileNamesResolver.resolveNamesByIds).toHaveBeenCalledWith([vendedorId], UserRole.CLIENTE);
  });

  it('deduplicates vendedorIds before resolving vendor names in a single batch', async () => {
    ordersRepository.findManyForVendedor.mockResolvedValue({
      orders: [orderRecord({ id: 'order-1' }), orderRecord({ id: 'order-2' })],
      total: 2,
    });
    vendedorProfileNamesResolver.resolveNamesByIds.mockResolvedValue(new Map());

    await service.list(vendedorUser());

    expect(vendedorProfileNamesResolver.resolveNamesByIds).toHaveBeenCalledWith([vendedorId], UserRole.VENDEDOR);
  });

  it('skips vendor name resolution for an empty page without a resolver call', async () => {
    ordersRepository.findManyForCliente.mockResolvedValue({ orders: [], total: 0 });

    await service.list(clienteUser());

    expect(vendedorProfileNamesResolver.resolveNamesByIds).not.toHaveBeenCalled();
  });

  it('enriches getById with cliente names for super-admin reads', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ usuarioId: clienteId, vendedorId: 'vendedor-2' }));
    clienteProfileResolver.resolveNamesByAuthUserIds.mockResolvedValue(new Map([[clienteId, { nombre: 'Juan', apellido: 'Pérez' }]]));

    await expect(service.getById(superAdminUser(), 'order-1')).resolves.toMatchObject({
      id: 'order-1',
      clienteNombre: 'Juan',
      clienteApellido: 'Pérez',
    });
    expect(clienteProfileResolver.resolveNamesByAuthUserIds).toHaveBeenCalledWith([clienteId], UserRole.SUPER_ADMIN);
    expect(clienteProfileResolver.resolveScopedNamesByAuthUserIds).not.toHaveBeenCalled();
  });

  it('leaves cliente name fields undefined for cliente-owned reads', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ usuarioId: clienteId }));

    const order = await service.getById(clienteUser(), 'order-1');

    expect(order.clienteNombre).toBeUndefined();
    expect(order.clienteApellido).toBeUndefined();
    expect(clienteProfileResolver.resolveScopedNamesByAuthUserIds).not.toHaveBeenCalled();
  });

  it('allows super-admin to read any order without lifecycle write access', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ usuarioId: 'cliente-2', vendedorId: 'vendedor-2' }));

    await expect(service.getById(superAdminUser(), 'order-1')).resolves.toMatchObject({ id: 'order-1' });
    await expect(service.updateStatus(superAdminUser(), 'order-1', OrderEstado.CONFIRMADO)).rejects.toThrow(ForbiddenException);
  });

  it('updates allowed states and records transition history through the repository', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.CONFIRMADO }));
    ordersRepository.updateStatus.mockResolvedValue(orderRecord({ estado: OrderEstado.EN_CAMINO }));

    const order = await service.updateStatus(vendedorUser(), 'order-1', OrderEstado.EN_CAMINO, 'ready');

    expect(ordersRepository.updateStatus).toHaveBeenCalledWith('order-1', OrderEstado.CONFIRMADO, OrderEstado.EN_CAMINO, 'ready');
    expect(order.estado).toBe(OrderEstado.EN_CAMINO);
  });

  it('allows a cliente to cancel their own eligible order', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.PENDIENTE, usuarioId: clienteId }));
    ordersRepository.updateStatus.mockResolvedValue(orderRecord({ estado: OrderEstado.CANCELADO }));

    const order = await service.cancel(clienteUser(), 'order-1', 'Changed delivery plan');

    expect(ordersRepository.updateStatus).toHaveBeenCalledWith(
      'order-1',
      OrderEstado.PENDIENTE,
      OrderEstado.CANCELADO,
      'Changed delivery plan',
    );
    expect(order.estado).toBe(OrderEstado.CANCELADO);
  });

  it('rejects cliente cancellation for another cliente order', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.PENDIENTE, usuarioId: 'cliente-2' }));

    await expect(service.cancel(clienteUser(), 'order-1', 'Not mine')).rejects.toThrow(ForbiddenException);

    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('rejects cliente cancellation for their own confirmed order', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.CONFIRMADO, usuarioId: clienteId }));

    await expect(service.cancel(clienteUser(), 'order-1', 'Already confirmed')).rejects.toThrow(ForbiddenException);

    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('rejects cliente cancellation for their own order already en camino', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.EN_CAMINO, usuarioId: clienteId }));

    await expect(service.cancel(clienteUser(), 'order-1', 'Already on the way')).rejects.toThrow(ForbiddenException);

    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('keeps vendedor lifecycle updates enforced for vendedor-owned orders only', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.CONFIRMADO, vendedorId }));
    ordersRepository.updateStatus.mockResolvedValue(orderRecord({ estado: OrderEstado.EN_CAMINO }));

    await expect(service.updateStatus(vendedorUser(), 'order-1', OrderEstado.EN_CAMINO)).resolves.toMatchObject({
      estado: OrderEstado.EN_CAMINO,
    });

    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId: 'vendedor-2' }));
    await expect(service.updateStatus(vendedorUser(), 'order-1', OrderEstado.CONFIRMADO)).rejects.toThrow(ForbiddenException);
  });

  it('resolves vendedor AUTH_USER.id to domain vendedorId before lifecycle writes when identities differ', async () => {
    vendedorProfileResolver.resolveVendedorIdByAuthUserId.mockResolvedValue('domain-vendedor-1');
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.CONFIRMADO, vendedorId: 'domain-vendedor-1' }));
    ordersRepository.updateStatus.mockResolvedValue(orderRecord({ estado: OrderEstado.EN_CAMINO, vendedorId: 'domain-vendedor-1' }));

    await expect(service.updateStatus(vendedorUser({ userId: 'auth-user-1' }), 'order-1', OrderEstado.EN_CAMINO)).resolves.toMatchObject({
      estado: OrderEstado.EN_CAMINO,
      vendedorId: 'domain-vendedor-1',
    });

    expect(ordersRepository.updateStatus).toHaveBeenCalledWith('order-1', OrderEstado.CONFIRMADO, OrderEstado.EN_CAMINO, undefined);
  });

  it('returns a controlled request exception when a concurrent status update sees stale state', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.PENDIENTE }));
    ordersRepository.updateStatus.mockRejectedValue(new BadRequestException('Order status changed before update'));

    await expect(service.updateStatus(vendedorUser(), 'order-1', OrderEstado.CONFIRMADO, 'ready')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('rejects invalid state changes and cross-vendor lifecycle writes', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId: 'vendedor-2' }));

    await expect(service.updateStatus(vendedorUser(), 'order-1', OrderEstado.CONFIRMADO)).rejects.toThrow(ForbiddenException);
    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();

    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId }));
    await expect(service.updateStatus(vendedorUser(), 'order-1', OrderEstado.ENTREGADO)).rejects.toThrow(ForbiddenException);
  });

  it('guards updateStatus: throws BadRequestException for PENDIENTE→CONFIRMADO', async () => {
    ordersRepository.findById.mockResolvedValue(orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId }));

    await expect(service.updateStatus(vendedorUser(), 'order-1', OrderEstado.CONFIRMADO)).rejects.toThrow(BadRequestException);
    expect(ordersRepository.updateStatus).not.toHaveBeenCalled();
  });
});

describe('OrderConfirmationService', () => {
  // Module-level constants for test helpers
  const createdAt = new Date('2026-07-16T10:00:00.000Z');
  const updatedAt = new Date('2026-07-16T10:05:00.000Z');
  // AUTH_USER.id identities (JWT sub) are distinct from domain profile ids.
  const clienteUserId = 'cliente-user-1';
  const vendedorUserId = 'vendedor-user-1';
  const vendedorId = 'vendedor-1';
  const direccion = { calle: 'San Martin', numero: '123', ciudad: 'Mendoza', provincia: 'Mendoza' };

  function vendedorUser(overrides: Partial<{ userId: string }> = {}) {
    return { userId: overrides.userId ?? vendedorUserId, email: 'vendedor@test.com', role: UserRole.VENDEDOR };
  }

  function orderRecord(overrides: Partial<OrderRecord> = {}): OrderRecord {
    return {
      id: 'order-1',
      pedidoNumero: '000001',
      usuarioId: clienteUserId,
      vendedorId,
      estado: OrderEstado.PENDIENTE,
      metodoPago: MetodoPago.CONTRA_ENTREGA,
      direccion,
      observaciones: null,
      totalSinIva: 1652.89,
      iva: 347.11,
      total: 2000,
      createdAt,
      updatedAt,
      items: [orderItemRecord()],
      ...overrides,
    };
  }

  function orderItemRecord(overrides: Partial<OrderRecord['items'][number]> = {}): OrderRecord['items'][number] {
    return {
      id: 'order-item-1',
      productoId: 'prod-1',
      nombre: 'Cart snapshot name',
      cantidad: 2,
      precioUnitario: 1000,
      ...overrides,
    };
  }

  let ordersRepository: jest.Mocked<ConfirmationOrderPort>;
  let stockAdjustment: jest.Mocked<StockAdjustmentPort>;
  let vendedorProfileResolver: jest.Mocked<VendedorProfileResolverPort>;
  let prisma: jest.Mocked<PrismaService>;
  let service: OrderConfirmationService;

  const mockIdempotencyKey = {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    upsert: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  };

  const mockTx = {
    idempotencyKey: {
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      upsert: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
  };

  beforeEach(() => {
    ordersRepository = {
      findById: jest.fn(),
      findByIdForUpdate: jest.fn(),
      updateStatusWithTx: jest.fn(),
    };
    stockAdjustment = {
      adjustStock: jest.fn(),
      incrementStock: jest.fn(),
    };
    vendedorProfileResolver = {
      // Explicit identity mapping: AUTH_USER.id (JWT sub) → VENDEDOR.id domain profile.
      resolveVendedorIdByAuthUserId: jest.fn(async (authUserId: string) => {
        if (authUserId !== vendedorUserId) {
          throw new Error(`Unexpected auth user id: ${authUserId}`);
        }
        return vendedorId;
      }),
    };
    prisma = {
      $transaction: jest.fn(async (callback: any) => callback(mockTx)),
      idempotencyKey: mockIdempotencyKey,
    } as any;

    service = new OrderConfirmationService(
      new PrismaOrderConfirmationRepository(prisma, ordersRepository),
      stockAdjustment,
      vendedorProfileResolver,
    );

    jest.clearAllMocks();
    mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
    mockTx.idempotencyKey.findFirst.mockResolvedValue(null);
    mockTx.idempotencyKey.updateMany.mockResolvedValue({ count: 1 });
    mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });
    mockTx.idempotencyKey.update.mockResolvedValue({});
    mockTx.idempotencyKey.upsert.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });
    mockIdempotencyKey.findUnique.mockResolvedValue(null);
    mockIdempotencyKey.findFirst.mockResolvedValue(null);
    mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });
    mockIdempotencyKey.update.mockResolvedValue({});
  });

  describe('confirm with stock decrement', () => {
    beforeEach(() => {
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING });
      mockIdempotencyKey.findUnique.mockResolvedValue(null);
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });
      mockIdempotencyKey.update.mockResolvedValue({});
    });

    it('confirms order and decrements stock successfully', async () => {
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.adjustStock.mockResolvedValue(undefined);
      ordersRepository.updateStatusWithTx.mockResolvedValue({ ...order, estado: OrderEstado.CONFIRMADO });
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      expect(ordersRepository.findById).not.toHaveBeenCalled();
      expect(ordersRepository.findByIdForUpdate).toHaveBeenCalledWith('order-1', mockTx);
      expect(stockAdjustment.adjustStock).toHaveBeenCalledWith(
        [{ productId: 'prod-1', delta: -3 }],
        vendedorUser({ userId: vendedorUserId }),
        'key-1'
      );
      expect(ordersRepository.updateStatusWithTx).toHaveBeenCalledWith(
        mockTx,
        'order-1',
        OrderEstado.PENDIENTE,
        OrderEstado.CONFIRMADO,
        'Order confirmed by vendor'
      );
      // Verify findUnique + create was called in the separate key-creation transaction
      expect(mockTx.idempotencyKey.findUnique).toHaveBeenCalledWith({ where: { key: 'key-1' } });
      expect(mockTx.idempotencyKey.create).toHaveBeenCalledWith({
        data: { key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1' },
      });
      // Verify separate transactions: 1 for key creation, 1 for main tx = 2 total
      // STOCK_DECREMENTED marker uses non-transactional updateMany
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      // recordAttemptStatus uses non-transactional prisma client
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'key-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.PENDING },
        data: { status: IdempotencyStatus.STOCK_DECREMENTED },
      });
      expect(result).toMatchObject({ status: ConfirmResultStatus.SUCCESS, orderId: 'order-1', order: expect.objectContaining({ estado: OrderEstado.CONFIRMADO }) });
    });

    it('returns existing order on idempotent replay (CONFIRMED) without re-decrementing stock', async () => {
      // Mock the read-only key check to return existing CONFIRMED key
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.CONFIRMED });
      const confirmedOrder = orderRecord({ estado: OrderEstado.CONFIRMADO, vendedorId });
      ordersRepository.findById.mockResolvedValue(confirmedOrder);

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      expect(ordersRepository.findById).toHaveBeenCalledWith('order-1');
      expect(ordersRepository.findByIdForUpdate).not.toHaveBeenCalled();
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
      expect(ordersRepository.updateStatusWithTx).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: ConfirmResultStatus.SUCCESS, orderId: 'order-1', order: expect.objectContaining({ estado: OrderEstado.CONFIRMADO }) });
    });

    it('returns IN_PROGRESS for PENDING key without re-calling products', async () => {
      // Mock the read-only key check to return existing PENDING key
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1' });
      // Validate the order's current ownership even when the key is still in progress.
      const pendingOrder = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId });
      ordersRepository.findById.mockResolvedValue(pendingOrder);

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      expect(ordersRepository.findById).toHaveBeenCalledWith('order-1');
      expect(ordersRepository.findByIdForUpdate).not.toHaveBeenCalled();
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
      expect(ordersRepository.updateStatusWithTx).not.toHaveBeenCalled();
      expect(result).toEqual({
        status: ConfirmResultStatus.IN_PROGRESS,
        orderId: 'order-1',
        message: 'Confirmation already in progress or awaiting reconciliation',
      });
    });

    it.each([
      ['another order', { orderId: 'other-order', vendedorId }],
      ['another vendor', { orderId: 'order-1', vendedorId: 'other-vendor' }],
    ])('rejects a key inserted between reads for %s without mutating it', async (_label, owner) => {
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      mockTx.idempotencyKey.findUnique.mockResolvedValue({
        id: 'foreign-key-id', key: 'key-1', ...owner, status: IdempotencyStatus.PENDING, activeOrderId: owner.orderId,
      });
      mockTx.idempotencyKey.findFirst.mockResolvedValue(null);

      await expect(service.confirm(vendedorUser(), 'order-1', 'key-1')).rejects.toThrow(ConflictException);

      expect(mockTx.idempotencyKey.create).not.toHaveBeenCalled();
      expect(mockTx.idempotencyKey.update).not.toHaveBeenCalled();
      expect(mockIdempotencyKey.updateMany).not.toHaveBeenCalled();
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
      expect(ordersRepository.findByIdForUpdate).toHaveBeenCalled();
    });

    it.each([
      [IdempotencyStatus.PENDING, ConfirmResultStatus.IN_PROGRESS],
      [IdempotencyStatus.CONFIRMED, ConfirmResultStatus.SUCCESS],
    ])('dispatches a raced %s key without a second stock adjustment', async (keyStatus, expectedStatus) => {
      const order = orderRecord({ estado: keyStatus === IdempotencyStatus.CONFIRMED ? OrderEstado.CONFIRMADO : OrderEstado.PENDIENTE, vendedorId });
      ordersRepository.findById.mockResolvedValue(order);
      mockIdempotencyKey.findUnique.mockResolvedValue({
        id: 'existing-id', key: 'key-1', orderId: 'order-1', vendedorId, status: keyStatus, activeOrderId: 'order-1',
      });

      await expect(service.confirm(vendedorUser(), 'order-1', 'key-1')).resolves.toMatchObject({
        status: expectedStatus, orderId: 'order-1',
      });

      expect(ordersRepository.findById).toHaveBeenCalledTimes(1);
      expect(mockTx.idempotencyKey.create).not.toHaveBeenCalled();
      expect(mockIdempotencyKey.updateMany).not.toHaveBeenCalled();
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
    });

    it('rejects a raced key when the order ownership changes after prevalidation', async () => {
      const order1 = orderRecord({ vendedorId });
      const order2 = orderRecord({ vendedorId: 'other-vendor' });
      // First findById (read-only validation) returns order1
      // Second findById (inside handleExistingKey validation) returns order2
      ordersRepository.findById.mockResolvedValueOnce(order1).mockResolvedValueOnce(order2);
      mockTx.idempotencyKey.findUnique.mockResolvedValue({
        id: 'existing-id', key: 'key-1', orderId: 'order-1', vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1',
      });
      // The service will call findByIdForUpdate inside the transaction and get order2
      ordersRepository.findByIdForUpdate.mockResolvedValue(order2);

      await expect(service.confirm(vendedorUser(), 'order-1', 'key-1')).rejects.toThrow(ForbiddenException);

      expect(mockTx.idempotencyKey.create).not.toHaveBeenCalled();
      expect(mockTx.idempotencyKey.update).not.toHaveBeenCalled();
      expect(mockIdempotencyKey.updateMany).not.toHaveBeenCalled();
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
    });

    it('retries a raced FAILED key only after its persisted state passes the compare-and-swap', async () => {
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      ordersRepository.updateStatusWithTx.mockResolvedValue(orderRecord({ estado: OrderEstado.CONFIRMADO }));
      mockTx.idempotencyKey.findUnique.mockResolvedValue({
        id: 'existing-id', key: 'key-1', orderId: 'order-1', vendedorId, status: IdempotencyStatus.FAILED, activeOrderId: null,
      });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-2' });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.confirm(vendedorUser(), 'order-1', 'key-1')).resolves.toMatchObject({ status: ConfirmResultStatus.SUCCESS });

      // Verify the key was retried and confirmed (exact call sequence is implementation detail)
      expect(ordersRepository.findByIdForUpdate).toHaveBeenCalledWith('order-1', mockTx);
      expect(stockAdjustment.adjustStock).toHaveBeenCalled();
      expect(ordersRepository.updateStatusWithTx).toHaveBeenCalled();
    });

    it('allows retry when key is FAILED by atomically transitioning to PENDING (compare-and-swap)', async () => {
      // Mock the read-only key check to return existing FAILED key
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.FAILED, activeOrderId: null });
      // Mock the updateMany for FAILED→PENDING transition
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findById.mockResolvedValue(order);
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.adjustStock.mockResolvedValue(undefined);
      ordersRepository.updateStatusWithTx.mockResolvedValue({ ...order, estado: OrderEstado.CONFIRMADO });
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-2' });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      // Verify the key was retried and confirmed (exact call sequence is implementation detail)
      expect(ordersRepository.findByIdForUpdate).toHaveBeenCalledWith('order-1', mockTx);
      expect(stockAdjustment.adjustStock).toHaveBeenCalled();
      expect(ordersRepository.updateStatusWithTx).toHaveBeenCalled();
      expect(result).toMatchObject({ status: ConfirmResultStatus.SUCCESS, orderId: 'order-1', order: expect.objectContaining({ estado: OrderEstado.CONFIRMADO }) });
    });

    it('handles concurrent retry race: if compare-and-swap fails (count=0), re-fetches and re-evaluates', async () => {
      // Mock the read-only key check to return existing FAILED key
      mockIdempotencyKey.findUnique.mockResolvedValueOnce({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.FAILED, activeOrderId: null });
      // Mock the updateMany to fail (count=0)
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 0 });
      // Mock the findUnique after CAS failure to return PENDING key
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1' });
      const pendingOrder = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId });
      ordersRepository.findById.mockResolvedValue(pendingOrder);

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      expect(mockIdempotencyKey.updateMany).toHaveBeenCalled();
      expect(result).toEqual({
        status: ConfirmResultStatus.IN_PROGRESS,
        orderId: 'order-1',
        message: 'Confirmation already in progress or awaiting reconciliation',
      });
    });

    it('throws ForbiddenException when user is not VENDEDOR', async () => {
      await expect(service.confirm({ userId: clienteUserId, email: 'cliente@test.com', role: UserRole.CLIENTE }, 'order-1', 'key-1')).rejects.toThrow(ForbiddenException);
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
    });

    it('throws ConflictException when order does not belong to actor vendedor (key vendor mismatch)', async () => {
      vendedorProfileResolver.resolveVendedorIdByAuthUserId.mockResolvedValue('actor-vendedor');
      // Mock the read-only key check to return existing key with different vendor
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: 'other-vendedor', status: IdempotencyStatus.PENDING });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(ConflictException);
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
    });

    it('throws ConflictException when idempotency key belongs to different order', async () => {
      // Mock the read-only key check to return existing key with different order
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'other-order', vendedorId: vendedorId, status: IdempotencyStatus.PENDING });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(ConflictException);
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
    });

    it('throws ConflictException when idempotency key belongs to different vendor', async () => {
      // Mock the read-only key check to return existing key with different vendor
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: 'other-vendedor', status: IdempotencyStatus.PENDING });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(ConflictException);
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
    });

    it('throws ConflictException when products.adjust_stock returns 409 insufficient stock and marks key FAILED in separate transaction', async () => {
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.adjustStock.mockRejectedValue(new ConflictException('Stock insuficiente'));
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(ConflictException);

      expect(stockAdjustment.adjustStock).toHaveBeenCalled();
      expect(ordersRepository.updateStatusWithTx).not.toHaveBeenCalled();
      // Only key creation transaction; FAILED marking uses non-transactional updateMany; main transaction not reached
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      // recordAttemptStatus uses non-transactional prisma client
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'key-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.PENDING },
        data: { status: IdempotencyStatus.FAILED, activeOrderId: null },
      });
    });

    it('throws BadRequestException when order is not in PENDIENTE state', async () => {
      const order = orderRecord({ estado: OrderEstado.CONFIRMADO, vendedorId });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(BadRequestException);

      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
      expect(ordersRepository.updateStatusWithTx).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when order does not exist', async () => {
      ordersRepository.findByIdForUpdate.mockResolvedValue(null);
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(NotFoundException);

      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
      expect(ordersRepository.updateStatusWithTx).not.toHaveBeenCalled();
    });

    it('records an unconfirmed stock outcome as AMBIGUOUS without allowing a retry', async () => {
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.adjustStock.mockRejectedValue(new StockAdjustmentOutcomeUnknownError());
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).resolves.toMatchObject({ status: ConfirmResultStatus.AMBIGUOUS });

      expect(stockAdjustment.adjustStock).toHaveBeenCalled();
      expect(ordersRepository.updateStatusWithTx).not.toHaveBeenCalled();
      // recordAttemptStatus uses non-transactional prisma client
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'key-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.PENDING },
        data: { status: IdempotencyStatus.AMBIGUOUS },
      });
      // AMBIGUOUS returns early without finalizeOrder; only key creation transaction = 1 total
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('uses deterministic fallback idempotency key when not provided', async () => {
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.adjustStock.mockResolvedValue(undefined);
      ordersRepository.updateStatusWithTx.mockResolvedValue({ ...order, estado: OrderEstado.CONFIRMADO });
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'order-1:vendedor-user-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1');

      expect(mockTx.idempotencyKey.findUnique).toHaveBeenCalledWith({ where: { key: 'order-1:vendedor-user-1' } });
      expect(mockTx.idempotencyKey.create).toHaveBeenCalledWith({
        data: { key: 'order-1:vendedor-user-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1' },
      });
      // recordAttemptStatus uses non-transactional prisma client
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'order-1:vendedor-user-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.PENDING },
        data: { status: IdempotencyStatus.STOCK_DECREMENTED },
      });
      // finalizeOrder uses transactional client; verified by successful confirmation result
    });

    it('throws ForbiddenException when order does not belong to actor vendedor (order ownership check)', async () => {
      vendedorProfileResolver.resolveVendedorIdByAuthUserId.mockResolvedValue('actor-vendedor');
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId: 'other-vendedor' });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: 'actor-vendedor', status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(ForbiddenException);
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
    });

    it('rejects invalid order BEFORE creating idempotency key (NotFound)', async () => {
      ordersRepository.findByIdForUpdate.mockResolvedValue(null);

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'nonexistent', 'key-1')).rejects.toThrow(NotFoundException);
      // Should not create idempotency key for invalid order
      expect(mockTx.idempotencyKey.findUnique).not.toHaveBeenCalled();
      expect(mockTx.idempotencyKey.create).not.toHaveBeenCalled();
    });

    it('rejects invalid order BEFORE creating idempotency key (wrong vendor)', async () => {
      vendedorProfileResolver.resolveVendedorIdByAuthUserId.mockResolvedValue('actor-vendedor');
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId: 'other-vendedor' });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(ForbiddenException);
      // Should not create idempotency key for invalid order
      expect(mockTx.idempotencyKey.findUnique).not.toHaveBeenCalled();
      expect(mockTx.idempotencyKey.create).not.toHaveBeenCalled();
    });

    it('rejects invalid order BEFORE creating idempotency key (not pending)', async () => {
      const order = orderRecord({ estado: OrderEstado.CONFIRMADO, vendedorId });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(BadRequestException);
      // Should not create idempotency key for invalid order
      expect(mockTx.idempotencyKey.findUnique).not.toHaveBeenCalled();
      expect(mockTx.idempotencyKey.create).not.toHaveBeenCalled();
    });

    it('throws ConflictException when idempotency key belongs to different order (ownership guard - NO mutation)', async () => {
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'other-order', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'other-order' });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(ConflictException);
      // Should NOT call markKeyFailed (no mutation of foreign key)
      expect(prisma.idempotencyKey.update).not.toHaveBeenCalled();
    });

    it('throws ConflictException when idempotency key belongs to different vendor (ownership guard - NO mutation)', async () => {
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: 'other-vendedor', status: IdempotencyStatus.PENDING, activeOrderId: 'order-1' });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(ConflictException);
      // Should NOT call markKeyFailed (no mutation of foreign key)
      expect(prisma.idempotencyKey.update).not.toHaveBeenCalled();
    });

    it('handles STOCK_DECREMENTED key by marking REQUIRES_COMPENSATION and confirming without calling products', async () => {
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.STOCK_DECREMENTED, activeOrderId: 'order-1', id: 'attempt-1' });
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findById.mockResolvedValue(order);
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      ordersRepository.updateStatusWithTx.mockResolvedValue({ ...order, estado: OrderEstado.CONFIRMADO });
      stockAdjustment.adjustStock.mockResolvedValue(undefined);
      stockAdjustment.incrementStock.mockResolvedValue(undefined);
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      // For STOCK_DECREMENTED: read-only key check, validation, CAS (updateMany), main transaction = 1 transaction
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled(); // Products NOT called again
      expect(stockAdjustment.incrementStock).not.toHaveBeenCalled(); // No compensation
      expect(result).toMatchObject({ status: ConfirmResultStatus.SUCCESS, orderId: 'order-1', order: expect.objectContaining({ estado: OrderEstado.CONFIRMADO }) });
    });

    it('handles REQUIRES_COMPENSATION key by calling compensation (incrementStock) and returning compensation result', async () => {
      // Mock the read-only key check to return existing REQUIRES_COMPENSATION key
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.REQUIRES_COMPENSATION, activeOrderId: 'order-1', id: 'attempt-1' });
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findById.mockResolvedValue(order);
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.adjustStock.mockResolvedValue(undefined);
      ordersRepository.updateStatusWithTx.mockResolvedValue({ ...order, estado: OrderEstado.CONFIRMADO });
      stockAdjustment.incrementStock.mockResolvedValue(undefined);
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      // Verify the read-only key check was called
      expect(mockIdempotencyKey.findUnique).toHaveBeenCalledWith({ where: { key: 'key-1' } });
      expect(ordersRepository.findById).toHaveBeenCalledWith('order-1');
      // Products should NOT be called again for STOCK_DECREMENTED/REQUIRES_COMPENSATION
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
      // Compensation should be called with stable key
      expect(stockAdjustment.incrementStock).toHaveBeenCalled();
      // Should return compensation result (order stays pending)
      expect(result).toMatchObject({ status: ConfirmResultStatus.COMPENSATED, orderId: 'order-1', message: 'Stock compensation completed; order remains pending' });
    });

    it('handles COMPENSATED key by returning compensation result (no automatic retry)', async () => {
      // First call: read-only check returns COMPENSATED for original key
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.COMPENSATED, activeOrderId: null });
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findById.mockResolvedValue(order);

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      // Should return COMPENSATED without retry
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(ordersRepository.findById).toHaveBeenCalledWith('order-1');
      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: ConfirmResultStatus.COMPENSATED, orderId: 'order-1', message: 'Stock compensation completed; order remains pending' });
    });

    it('marks FAILED in separate transaction when products call fails (durable FAILED state)', async () => {
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.adjustStock.mockRejectedValue(new ConflictException('Stock insuficiente'));
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(ConflictException);

      // Only key creation transaction; FAILED marking uses non-transactional updateMany; main transaction not reached
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      // recordAttemptStatus uses non-transactional prisma client
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'key-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.PENDING },
        data: { status: IdempotencyStatus.FAILED, activeOrderId: null },
      });
    });

    it('does not mark REQUIRES_COMPENSATION in separate transaction when order update fails after STOCK_DECREMENTED (background job handles reconciliation)', async () => {
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.adjustStock.mockResolvedValue(undefined);
      ordersRepository.updateStatusWithTx.mockRejectedValue(new BadRequestException('Concurrent status change'));
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).rejects.toThrow(BadRequestException);

      // STOCK_DECREMENTED is already recorded durably via non-transactional updateMany
      // Background job will handle compensation, no extra transaction here
      // Transactions: 1 for key creation, 1 for main = 2 total
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      // recordAttemptStatus uses non-transactional prisma client
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'key-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.PENDING },
        data: { status: IdempotencyStatus.STOCK_DECREMENTED },
      });
    });

    it('returns AMBIGUOUS on timeout (preserves timeout provenance)', async () => {
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.adjustStock.mockRejectedValue(new StockAdjustmentTimeoutError());
      mockTx.idempotencyKey.findUnique.mockResolvedValue(null);
      mockTx.idempotencyKey.create.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.PENDING, activeOrderId: 'order-1', id: 'attempt-1' });
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      expect(result).toMatchObject({
        status: ConfirmResultStatus.AMBIGUOUS,
        orderId: 'order-1',
        message: 'Stock adjustment timed out; outcome unknown - manual reconciliation required',
      });
      // recordAttemptStatus uses non-transactional prisma client
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'key-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.PENDING },
        data: { status: IdempotencyStatus.AMBIGUOUS },
      });
      expect(mockIdempotencyKey.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: IdempotencyStatus.FAILED }),
      }));
      expect(ordersRepository.updateStatusWithTx).not.toHaveBeenCalled();
      // AMBIGUOUS returns early without finalizeOrder; only key creation transaction = 1 total
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['timeout', Object.assign(new Error('TCP deadline exceeded'), { name: 'TimeoutError' }), 'Stock adjustment timed out; outcome unknown - manual reconciliation required'],
      ['connection reset', new Error('ECONNRESET'), 'Stock adjustment outcome unknown - manual reconciliation required'],
    ])('preserves an uncertain %s through the TCP adapter and blocks replay', async (_reason, rpcFailure, message) => {
      const order = orderRecord();
      const tcpClient = {
        send: jest.fn().mockReturnValue(throwError(() => rpcFailure)),
        close: jest.fn(),
      };
      service = new OrderConfirmationService(
        new PrismaOrderConfirmationRepository(prisma, ordersRepository),
        new TcpProductCatalogAdapter(tcpClient as unknown as ClientProxy),
        vendedorProfileResolver,
      );
      ordersRepository.findById.mockResolvedValue(order);
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.confirm(vendedorUser(), 'order-1', 'key-1')).resolves.toMatchObject({
        status: ConfirmResultStatus.AMBIGUOUS,
        message,
      });

      expect(tcpClient.send).toHaveBeenCalledTimes(1);
      // recordAttemptStatus uses non-transactional prisma client
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'key-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.PENDING },
        data: { status: IdempotencyStatus.AMBIGUOUS },
      });
      mockIdempotencyKey.findUnique.mockResolvedValue({
        id: 'key-id', key: 'key-1', orderId: 'order-1', vendedorId, status: IdempotencyStatus.AMBIGUOUS, activeOrderId: 'order-1',
      });
      await expect(service.confirm(vendedorUser(), 'order-1', 'key-1')).rejects.toThrow(ConflictException);
      expect(tcpClient.send).toHaveBeenCalledTimes(1);
      // AMBIGUOUS returns early without finalizeOrder; only key creation transaction = 1 total
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('does not label an orders DB timeout as an ambiguous stock adjustment', async () => {
      ordersRepository.findById.mockResolvedValue(orderRecord());
      ordersRepository.findByIdForUpdate.mockRejectedValue(new Error('TimeoutError: orders DB lock timed out'));

      await expect(service.confirm(vendedorUser(), 'order-1', 'key-1')).rejects.toThrow('orders DB lock timed out');

      expect(stockAdjustment.adjustStock).not.toHaveBeenCalled();
      expect(mockIdempotencyKey.updateMany).not.toHaveBeenCalled();
    });

    it('calls incrementStock with POSITIVE deltas for compensation', async () => {
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.REQUIRES_COMPENSATION, activeOrderId: 'order-1', id: 'attempt-1' });
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findById.mockResolvedValue(order);
      ordersRepository.findByIdForUpdate.mockResolvedValue(order);
      stockAdjustment.incrementStock.mockResolvedValue(undefined);
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      // incrementStock should be called with positive delta (increment)
      expect(stockAdjustment.incrementStock).toHaveBeenCalledWith(
        [{ productId: 'prod-1', delta: 3 }], // positive delta = increment
        vendedorUser({ userId: vendedorUserId }),
        'compensate-attempt-1'
      );
    });

    it('records COMPENSATION_AMBIGUOUS when compensation outcome is unknown instead of a confirmed rejection', async () => {
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.REQUIRES_COMPENSATION, activeOrderId: 'order-1', id: 'attempt-1' });
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findById.mockResolvedValue(order);
      stockAdjustment.incrementStock.mockRejectedValue(new StockAdjustmentTimeoutError());
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1');

      expect(result).toMatchObject({
        status: ConfirmResultStatus.COMPENSATION_AMBIGUOUS,
        orderId: 'order-1',
        message: 'Compensation outcome unknown; retry only with the original attempt key',
      });
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'key-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.COMPENSATING },
        data: { status: IdempotencyStatus.COMPENSATION_AMBIGUOUS },
      });
      expect(mockIdempotencyKey.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: IdempotencyStatus.REQUIRES_COMPENSATION }),
      }));
    });

    it.each([
      ['timeout', Object.assign(new Error('TCP deadline exceeded'), { name: 'TimeoutError' })],
      ['5xx response', { statusCode: 500, message: 'Server error' }],
      ['connection reset', new Error('ECONNRESET')],
    ])('records COMPENSATION_AMBIGUOUS, never a confirmed rejection, when compensation fails with an uncertain %s', async (_reason, rpcFailure) => {
      const tcpClient = {
        send: jest.fn().mockReturnValue(throwError(() => rpcFailure)),
        close: jest.fn(),
      };
      service = new OrderConfirmationService(
        new PrismaOrderConfirmationRepository(prisma, ordersRepository),
        new TcpProductCatalogAdapter(tcpClient as unknown as ClientProxy),
        vendedorProfileResolver,
      );
      mockIdempotencyKey.findUnique.mockResolvedValue({ key: 'key-1', orderId: 'order-1', vendedorId: vendedorId, status: IdempotencyStatus.REQUIRES_COMPENSATION, activeOrderId: 'order-1', id: 'attempt-1' });
      const order = orderRecord({ estado: OrderEstado.PENDIENTE, vendedorId, items: [orderItemRecord({ productoId: 'prod-1', cantidad: 3 })] });
      ordersRepository.findById.mockResolvedValue(order);
      mockIdempotencyKey.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.confirm(vendedorUser({ userId: vendedorUserId }), 'order-1', 'key-1')).resolves.toMatchObject({
        status: ConfirmResultStatus.COMPENSATION_AMBIGUOUS,
        orderId: 'order-1',
        message: 'Compensation outcome unknown; retry only with the original attempt key',
      });

      expect(tcpClient.send).toHaveBeenCalledTimes(1);
      expect(mockIdempotencyKey.updateMany).toHaveBeenCalledWith({
        where: { key: 'key-1', orderId: 'order-1', activeOrderId: 'order-1', status: IdempotencyStatus.COMPENSATING },
        data: { status: IdempotencyStatus.COMPENSATION_AMBIGUOUS },
      });
      expect(mockIdempotencyKey.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: IdempotencyStatus.REQUIRES_COMPENSATION }),
      }));
    });
  });
});

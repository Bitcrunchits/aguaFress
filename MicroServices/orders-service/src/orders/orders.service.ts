import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { OrderEstado, UserRole, type OrderListResponseV2, type PaginatedResponse } from '@agua/contracts';
import type { CartRecord } from '../cart/cart.repository';
import { CLOCK, type Clock } from '../common/clock.provider';
import { PRODUCT_CATALOG_TIMEOUT_MS, SCOPED_PRODUCT_CATALOG_PORT, type ProductSnapshot, type ScopedProductCatalogPort } from '../products/product-catalog.port';
import type { TcpAuthenticatedUser } from '../tcp/tcp-payload';
import { assertOrderTransition } from './order-state';
import { SCOPED_CLIENTE_PROFILE_RESOLVER_PORT, type ScopedClienteProfileResolverPort } from './cliente-profile-resolver.port';
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  ORDERS_REPOSITORY_PORT,
  ORDERS_REPOSITORY_V2_PORT,
  type OrderRecord,
  type OrdersRepository,
  type OrdersRepositoryV2,
  type PaginatedOrders,
} from './orders.repository';
import type { CreateOrderRequest, OrderResponse, OrderResponseV2 } from './orders.dto';
import { toOrderListResponseV2, toOrderResponse } from './orders.mapper';
import { VENDEDOR_PROFILE_RESOLVER_PORT, type VendedorProfileResolverPort } from './vendedor-profile-resolver.port';
import { VENDEDOR_PROFILE_NAMES_RESOLVER_PORT, type VendedorProfileNamesResolverPort } from './vendedor-profile-names-resolver.port';

type OrdersServiceRepository = Pick<OrdersRepository,
  | 'createFromCart'
  | 'findById'
  | 'findMany'
  | 'findManyForCliente'
  | 'findManyForVendedor'
  | 'findManyForVendedorCliente'
  | 'updateStatus'
>;

type OrdersServiceFilteredRepository = Pick<OrdersRepositoryV2,
  | 'findManyFiltered'
  | 'findManyForClienteFiltered'
  | 'findManyForVendedorFiltered'
  | 'findManyForVendedorClienteFiltered'
>;

@Injectable()
export class OrdersService {
  constructor(
    @Inject(ORDERS_REPOSITORY_PORT) private readonly ordersRepository: OrdersServiceRepository,
    @Inject(SCOPED_PRODUCT_CATALOG_PORT) private readonly productCatalog: ScopedProductCatalogPort,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(VENDEDOR_PROFILE_RESOLVER_PORT) private readonly vendedorProfileResolver: VendedorProfileResolverPort,
    @Inject(SCOPED_CLIENTE_PROFILE_RESOLVER_PORT) private readonly clienteProfileResolver: ScopedClienteProfileResolverPort,
    @Inject(VENDEDOR_PROFILE_NAMES_RESOLVER_PORT) private readonly vendedorProfileNamesResolver: VendedorProfileNamesResolverPort,
    @Inject(ORDERS_REPOSITORY_V2_PORT) private readonly ordersRepositoryV2: OrdersServiceFilteredRepository,
  ) {}

  async create(user: TcpAuthenticatedUser, request: CreateOrderRequest): Promise<OrderResponse> {
    this.assertCliente(user);
    const clienteUserId = user.userId;
    const catalogDeadline = Date.now() + PRODUCT_CATALOG_TIMEOUT_MS;
    const order = await this.ordersRepository.createFromCart({
      // Legacy repository input name: clienteId stores AUTH_USER.id, not CLIENTE.id.
      clienteId: clienteUserId,
      vendedorId: request.vendedorId,
      now: this.clock(),
      validateCartItems: (cart) => this.validateCartItems(cart, user, catalogDeadline),
      metodoPago: request.metodoPago,
      direccion: request.direccion,
      observaciones: request.observaciones,
    });

    return toOrderResponse(order);
  }

  async getById(user: TcpAuthenticatedUser, orderId: string): Promise<OrderResponseV2> {
    const order = await this.requireOrder(orderId);
    await this.assertCanRead(user, order);
    return this.toOrderResponseWithName(order, user);
  }

  async list(
    user: TcpAuthenticatedUser,
    page = 1,
    limit = DEFAULT_LIMIT,
    clienteUserId?: string,
    estado?: OrderEstado,
  ): Promise<PaginatedResponse<OrderListResponseV2>> {
    const safePage = normalizePage(page);
    const safeLimit = clampLimit(limit);

    let orders: readonly OrderRecord[];
    let total: number;

    if (user.role === UserRole.CLIENTE) {
      // clienteUserId filter is vendedor-only: a cliente always lists their own orders.
      const result = await this.listForCliente(user.userId, safePage, safeLimit, estado);
      orders = result.orders;
      total = result.total;
    } else if (user.role === UserRole.VENDEDOR) {
      const vendedorId = await this.resolveDomainVendedorId(user);
      const result = clienteUserId === undefined
        ? await this.listForVendedor(vendedorId, safePage, safeLimit, estado)
        : await this.listForVendedorCliente(vendedorId, clienteUserId, safePage, safeLimit, estado);
      orders = result.orders;
      total = result.total;
    } else if (user.role === UserRole.SUPER_ADMIN) {
      // clienteUserId filter is vendedor-only: super-admin always lists all orders.
      const result = await this.listAll(safePage, safeLimit, estado);
      orders = result.orders;
      total = result.total;
    } else {
      throw new ForbiddenException('Role cannot list orders');
    }

    const names = await this.resolveClienteNames(orders, user);
    const vendedorNames = await this.resolveVendedorNames(orders, user);

    return {
      data: orders.map((order) => toOrderListResponseV2(
        order,
        names.get(order.usuarioId)?.nombre,
        names.get(order.usuarioId)?.apellido,
        vendedorNames.get(order.vendedorId)?.nombre,
        vendedorNames.get(order.vendedorId)?.empresa,
      )),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit) || 0,
      },
    };
  }

  /** estado absent uses the original list contract; estado present uses the V2 filtered contract. */
  private listAll(page: number, limit: number, estado: OrderEstado | undefined): Promise<PaginatedOrders> {
    return estado === undefined
      ? this.ordersRepository.findMany(page, limit)
      : this.ordersRepositoryV2.findManyFiltered(page, limit, estado);
  }

  private listForCliente(clienteUserId: string, page: number, limit: number, estado: OrderEstado | undefined): Promise<PaginatedOrders> {
    return estado === undefined
      ? this.ordersRepository.findManyForCliente(clienteUserId, page, limit)
      : this.ordersRepositoryV2.findManyForClienteFiltered(clienteUserId, page, limit, estado);
  }

  private listForVendedor(vendedorId: string, page: number, limit: number, estado: OrderEstado | undefined): Promise<PaginatedOrders> {
    return estado === undefined
      ? this.ordersRepository.findManyForVendedor(vendedorId, page, limit)
      : this.ordersRepositoryV2.findManyForVendedorFiltered(vendedorId, page, limit, estado);
  }

  private listForVendedorCliente(
    vendedorId: string,
    clienteUserId: string,
    page: number,
    limit: number,
    estado: OrderEstado | undefined,
  ): Promise<PaginatedOrders> {
    return estado === undefined
      ? this.ordersRepository.findManyForVendedorCliente(vendedorId, clienteUserId, page, limit)
      : this.ordersRepositoryV2.findManyForVendedorClienteFiltered(vendedorId, clienteUserId, page, limit, estado);
  }

  /** @internal Use OrderConfirmationService.confirm() for PENDIENTE→CONFIRMADO with stock decrement. */
  async updateStatus(user: TcpAuthenticatedUser, orderId: string, next: OrderEstado, notes?: string): Promise<OrderResponse> {
    const order = await this.requireOrder(orderId);
    await this.assertLifecycleWriter(user, order);
    // Guard: PENDIENTE→CONFIRMADO must go through OrderConfirmationService.confirm() for stock decrement and idempotency.
    if (order.estado === OrderEstado.PENDIENTE && next === OrderEstado.CONFIRMADO) {
      throw new BadRequestException('Use OrderConfirmationService.confirm for stock decrement');
    }
    assertOrderTransition(order.estado, next);
    const updatedOrder = await this.ordersRepository.updateStatus(orderId, order.estado, next, notes);
    return toOrderResponse(updatedOrder);
  }

  cancel(user: TcpAuthenticatedUser, orderId: string, motivo?: string): Promise<OrderResponse> {
    return this.cancelOwnOrder(user, orderId, motivo);
  }

  private async validateCartItems(cart: CartRecord, user: TcpAuthenticatedUser, deadline: number): Promise<void> {
    for (const item of cart.items) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new ServiceUnavailableException('Product catalog validation timed out');
      const product = await this.productCatalog.getScopedSnapshot(item.productoId, user, remaining);
      this.assertAvailableProduct(product, cart.vendedorId, item.cantidad);
    }
    if (Date.now() >= deadline) throw new ServiceUnavailableException('Product catalog validation timed out');
  }

  private async requireOrder(orderId: string): Promise<OrderRecord> {
    const order = await this.ordersRepository.findById(orderId);
    if (order === null) {
      throw new NotFoundException('Order was not found');
    }

    return order;
  }

  private async toOrderResponseWithName(order: OrderRecord, user: TcpAuthenticatedUser): Promise<OrderResponseV2> {
    if (user.role === UserRole.CLIENTE) {
      return toOrderResponse(order);
    }

    const names = await this.resolveNamesForUser([order.usuarioId], user);
    const name = names.get(order.usuarioId);
    return {
      ...toOrderResponse(order),
      clienteNombre: name?.nombre,
      clienteApellido: name?.apellido,
    };
  }

  private resolveClienteNames(
    orders: readonly OrderRecord[],
    user: TcpAuthenticatedUser,
  ): Promise<ReadonlyMap<string, { nombre: string; apellido?: string }>> {
    if (orders.length === 0 || user.role === UserRole.CLIENTE) {
      return Promise.resolve(new Map());
    }

    const distinctUserIds = [...new Set(orders.map((order) => order.usuarioId))];
    return this.resolveNamesForUser(distinctUserIds, user);
  }

  /**
   * Resolves vendor display names by DOMAIN VENDEDOR.id for every role
   * (cliente included): nombre/empresa is public info already visible in the
   * provider selector, so it is not cartera-scoped.
   */
  private resolveVendedorNames(
    orders: readonly OrderRecord[],
    user: TcpAuthenticatedUser,
  ): Promise<ReadonlyMap<string, { nombre: string; empresa?: string }>> {
    if (orders.length === 0) {
      return Promise.resolve(new Map());
    }

    const distinctVendedorIds = [...new Set(orders.map((order) => order.vendedorId))];
    return this.vendedorProfileNamesResolver.resolveNamesByIds(distinctVendedorIds, user.role);
  }

  /**
   * Routes name resolution by role:
   * - VENDEDOR → scoped resolver (caller's real AUTH_USER.id, cartera-scoped).
   * - SUPER_ADMIN → unscoped resolver (usuario-service resolves every id; no vendor is resolved).
   */
  private resolveNamesForUser(
    authUserIds: readonly string[],
    user: TcpAuthenticatedUser,
  ): Promise<ReadonlyMap<string, { nombre: string; apellido?: string }>> {
    if (user.role === UserRole.VENDEDOR) {
      return this.clienteProfileResolver.resolveScopedNamesByAuthUserIds(authUserIds, user.role, user.userId);
    }

    return this.clienteProfileResolver.resolveNamesByAuthUserIds(authUserIds, user.role);
  }

  private async assertCanRead(user: TcpAuthenticatedUser, order: OrderRecord): Promise<void> {
    if (user.role === UserRole.CLIENTE && order.usuarioId === user.userId) {
      return;
    }

    if (await this.isVendedorDomainMatch(user, order)) {
      return;
    }

    if (user.role === UserRole.SUPER_ADMIN) {
      return;
    }

    throw new ForbiddenException('Order access denied');
  }

  private async cancelOwnOrder(user: TcpAuthenticatedUser, orderId: string, motivo?: string): Promise<OrderResponse> {
    const order = await this.requireOrder(orderId);
    this.assertClienteOwnsOrder(user, order);
    this.assertClienteCanCancel(order);
    const updatedOrder = await this.ordersRepository.updateStatus(orderId, order.estado, OrderEstado.CANCELADO, motivo);
    return toOrderResponse(updatedOrder);
  }

  private assertClienteCanCancel(order: OrderRecord): void {
    if (order.estado !== OrderEstado.PENDIENTE) {
      throw new ForbiddenException('Cliente can only cancel pending orders');
    }
  }

  private assertClienteOwnsOrder(user: TcpAuthenticatedUser, order: OrderRecord): void {
    if (user.role === UserRole.CLIENTE && order.usuarioId === user.userId) {
      return;
    }

    throw new ForbiddenException('Order cancellation access denied');
  }

  private async assertLifecycleWriter(user: TcpAuthenticatedUser, order: OrderRecord): Promise<void> {
    if (!await this.isVendedorDomainMatch(user, order)) {
      throw new ForbiddenException('Order lifecycle access denied');
    }
  }

  private async isVendedorDomainMatch(user: TcpAuthenticatedUser, order: OrderRecord): Promise<boolean> {
    if (user.role !== UserRole.VENDEDOR) {
      return false;
    }

    const vendedorId = await this.resolveDomainVendedorId(user);
    return order.vendedorId === vendedorId;
  }

  private resolveDomainVendedorId(user: TcpAuthenticatedUser): Promise<string> {
    return this.vendedorProfileResolver.resolveVendedorIdByAuthUserId(user.userId);
  }

  private assertCliente(user: TcpAuthenticatedUser): void {
    if (user.role !== UserRole.CLIENTE) {
      throw new ForbiddenException('Only clientes can create orders');
    }
  }

  private assertAvailableProduct(product: ProductSnapshot, vendedorId: string, quantity: number): void {
    if (!product.activo || !product.mostrarPrecio || product.stock < quantity || product.vendedorId !== vendedorId) {
      throw new ServiceUnavailableException('Product is unavailable');
    }
  }
}

function normalizePage(page: number): number {
  if (!Number.isInteger(page) || page < 1) {
    return 1;
  }

  return page;
}

function clampLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) {
    return DEFAULT_LIMIT;
  }

  return Math.min(limit, MAX_LIMIT);
}
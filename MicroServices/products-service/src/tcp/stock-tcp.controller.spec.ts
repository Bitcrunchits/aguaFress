import { Test, type TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { StockTcpController } from './stock-tcp.controller';
import { TcpPayloadAdapter } from './tcp-payload-adapter.service';
import { ProductStockService } from '../products/product-stock.service';
import { VENDEDOR_PROFILE_RESOLVER_PORT } from '../common/usuario-client/vendedor-profile-resolver.port';
import { VendedorTcpGuard } from './vendedor-tcp.guard';
import { StockAdjustmentOperation } from '@agua/contracts';
import type { TcpPayload } from './tcp-payload';

const PRODUCT_ID = 'cf4439a6-395e-4b52-b33e-82ccbb6f123f';
const AUTH_USER_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'; // sub del JWT — distinto del vendedorId real
const VENDEDOR_ID_REAL = '11111111-1111-4111-8111-111111111111'; // lo que devuelve el resolver
const OTRO_VENDEDOR_ID = '22222222-2222-4222-8222-222222222222'; // producto de otro vendedor

const mockProductStockService = {
  adjustStock: jest.fn(),
  adjustStockV2: jest.fn(),
};

const mockVendedorResolver = {
  resolveVendedorIdByAuthUserId: jest.fn(),
  resolveActiveVendedorIdByAuthUserId: jest.fn(),
};

function basePayload(overrides: Partial<TcpPayload> = {}): TcpPayload {
  return {
    requestId: 'req-1',
    body: {},
    query: {},
    params: { service: 'products', action: 'adjust_stock' },
    ...overrides,
  };
}

describe('StockTcpController (integración con TcpPayloadAdapter real)', () => {
  let controller: StockTcpController;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockVendedorResolver.resolveActiveVendedorIdByAuthUserId.mockResolvedValue(VENDEDOR_ID_REAL);

    const module: TestingModule = await Test.createTestingModule({
      controllers: [StockTcpController],
      providers: [
        TcpPayloadAdapter, // real, no mockeado: valida DTOs de verdad
        VendedorTcpGuard,
        { provide: ProductStockService, useValue: mockProductStockService },
        { provide: VENDEDOR_PROFILE_RESOLVER_PORT, useValue: mockVendedorResolver },
      ],
    }).compile();

    controller = module.get<StockTcpController>(StockTcpController);
  });

  // ─── ADJUST STOCK ────────────────────────────────────────────────

  // Nota: la autorización por rol vive en VendedorTcpGuard (ver
  // vendedor-tcp.guard.spec.ts y products-tcp.integration.spec.ts). Acá se
  // invoca el handler directamente, sin contexto de guard.
  describe('adjustStock — products.adjust_stock', () => {
    const validBody = {
      items: [{ productoId: PRODUCT_ID, cantidad: 2 }],
    };

    it('validates the body and delegates with the resolved active vendedorId', async () => {
      mockProductStockService.adjustStock.mockResolvedValue({
        items: [{ productoId: PRODUCT_ID, stock: 8 }],
      });

      const result = await controller.adjustStock(
        basePayload({
          user: { sub: AUTH_USER_ID, email: 'v@test.com', role: 'vendedor' },
          body: validBody,
        }),
      );

      expect(mockVendedorResolver.resolveActiveVendedorIdByAuthUserId).toHaveBeenCalledWith(AUTH_USER_ID);
      expect(mockProductStockService.adjustStock).toHaveBeenCalledWith(
        VENDEDOR_ID_REAL, // the JWT sub is never used as vendor identity
        expect.objectContaining({
          items: [expect.objectContaining({ productoId: PRODUCT_ID, cantidad: 2 })],
        }),
      );
      expect(result).toEqual({ items: [{ productoId: PRODUCT_ID, stock: 8 }] });
    });

    it('rejects empty items arrays', async () => {
      await expect(
        controller.adjustStock(
          basePayload({
            user: { sub: AUTH_USER_ID, email: 'v@test.com', role: 'vendedor' },
            body: { items: [] },
          }),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockProductStockService.adjustStock).not.toHaveBeenCalled();
    });

    it('rejects non-positive cantidad values', async () => {
      await expect(
        controller.adjustStock(
          basePayload({
            user: { sub: AUTH_USER_ID, email: 'v@test.com', role: 'vendedor' },
            body: { items: [{ productoId: PRODUCT_ID, cantidad: 0 }] },
          }),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockProductStockService.adjustStock).not.toHaveBeenCalled();
    });

    it('rejects unknown body properties (vendedorId is never accepted from the body)', async () => {
      await expect(
        controller.adjustStock(
          basePayload({
            user: { sub: AUTH_USER_ID, email: 'v@test.com', role: 'vendedor' },
            body: { ...validBody, vendedorId: OTRO_VENDEDOR_ID },
          }),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockProductStockService.adjustStock).not.toHaveBeenCalled();
    });

    it('rejects when the vendor is not active', async () => {
      mockVendedorResolver.resolveActiveVendedorIdByAuthUserId.mockRejectedValue(
        new ForbiddenException('inactive'),
      );

      await expect(
        controller.adjustStock(
          basePayload({
            user: { sub: AUTH_USER_ID, email: 'v@test.com', role: 'vendedor' },
            body: validBody,
          }),
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(mockProductStockService.adjustStock).not.toHaveBeenCalled();
    });
  });

  it('validates an idempotent V2 request and passes domain vendor identity to stock service', async () => {
    const body = {
      items: [{ productoId: PRODUCT_ID, cantidad: 2 }],
      idempotencyKey: 'order-1', operation: StockAdjustmentOperation.DECREMENT,
    };
    mockProductStockService.adjustStockV2.mockResolvedValue({ items: [{ productoId: PRODUCT_ID, stock: 8 }] });

    await expect(controller.adjustStockV2(basePayload({
      user: { sub: AUTH_USER_ID, email: 'v@test.com', role: 'vendedor' }, body,
    }))).resolves.toEqual({ items: [{ productoId: PRODUCT_ID, stock: 8 }] });

    expect(mockProductStockService.adjustStockV2).toHaveBeenCalledWith(VENDEDOR_ID_REAL, expect.objectContaining(body));
  });

  it('rejects V2 requests with missing keys or unexpected client-supplied vendor IDs', async () => {
    const user = { sub: AUTH_USER_ID, email: 'v@test.com', role: 'vendedor' };
    await expect(controller.adjustStockV2(basePayload({ user, body: {
      items: [{ productoId: PRODUCT_ID, cantidad: 2 }], operation: StockAdjustmentOperation.DECREMENT,
    } }))).rejects.toThrow(BadRequestException);
    await expect(controller.adjustStockV2(basePayload({ user, body: {
      items: [{ productoId: PRODUCT_ID, cantidad: 2 }], idempotencyKey: 'order-1',
      operation: StockAdjustmentOperation.DECREMENT, vendedorId: OTRO_VENDEDOR_ID,
    } }))).rejects.toThrow(BadRequestException);
    expect(mockProductStockService.adjustStockV2).not.toHaveBeenCalled();
  });
});

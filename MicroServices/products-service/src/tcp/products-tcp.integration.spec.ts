import { type INestMicroservice } from '@nestjs/common';
import {
  ClientProxy,
  ClientProxyFactory,
  Transport,
  type MicroserviceOptions,
} from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { createServer } from 'node:net';
import { firstValueFrom } from 'rxjs';
import { UserRole } from '@agua/contracts';
import { RpcExceptionFilter } from '../common/filters/rpc-exception.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import {
  VENDEDOR_PROFILE_RESOLVER_PORT,
  type VendedorProfileResolverPort,
} from '../common/usuario-client/vendedor-profile-resolver.port';
import { ProductStockService } from '../products/product-stock.service';
import { StockTcpController } from './stock-tcp.controller';
import { TcpPayloadAdapter } from './tcp-payload-adapter.service';
import { VendedorTcpGuard } from './vendedor-tcp.guard';
import type { TcpPayload } from './tcp-payload';

jest.setTimeout(10000);

const PRODUCT_ID = 'cf4439a6-395e-4b52-b33e-82ccbb6f123f';
const AUTH_USER_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
const VENDEDOR_ID_REAL = '11111111-1111-4111-8111-111111111111';
const ADJUSTED_STOCK = 8;

interface ProductoTxMock {
  producto: {
    updateMany: jest.Mock;
    findUnique: jest.Mock;
  };
}

interface PrismaTransactionMock {
  $transaction: jest.Mock;
}

function getFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close();
        reject(new Error('Could not allocate a loopback port'));
        return;
      }

      const { port } = address;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function extractErrorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }

  const record = error as Record<string, unknown>;
  const nested = record.error;
  const payload =
    typeof nested === 'object' && nested !== null
      ? (nested as Record<string, unknown>)
      : record;
  const statusCode = payload.statusCode;

  return typeof statusCode === 'number' ? statusCode : undefined;
}

function extractErrorMessage(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const { message } = error as { message: unknown };
    if (typeof message === 'string') {
      return message;
    }
    if (Array.isArray(message)) {
      return message.join('; ');
    }
  }

  return error instanceof Error ? error.message : undefined;
}

function adjustStockPayload(user: TcpPayload['user']): TcpPayload {
  return {
    requestId: 'adjust-stock-integration-1',
    body: { items: [{ productoId: PRODUCT_ID, cantidad: 2 }] },
    user,
  };
}

describe('products.adjust_stock over Nest TCP', () => {
  let app: INestMicroservice;
  let client: ClientProxy;
  let mockTx: ProductoTxMock;
  let mockPrisma: PrismaTransactionMock;
  let mockVendedorResolver: VendedorProfileResolverPort & {
    resolveVendedorIdByAuthUserId: jest.Mock;
    resolveActiveVendedorIdByAuthUserId: jest.Mock;
  };

  beforeAll(async () => {
    mockTx = {
      producto: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ stock: ADJUSTED_STOCK }),
      },
    };
    mockPrisma = {
      $transaction: jest.fn((cb: (tx: ProductoTxMock) => unknown) => cb(mockTx)),
    };
    mockVendedorResolver = {
      resolveVendedorIdByAuthUserId: jest.fn().mockResolvedValue(VENDEDOR_ID_REAL),
      resolveActiveVendedorIdByAuthUserId: jest.fn().mockResolvedValue(VENDEDOR_ID_REAL),
    };

    const moduleFixture = await Test.createTestingModule({
      controllers: [StockTcpController],
      providers: [
        TcpPayloadAdapter,
        VendedorTcpGuard,
        ProductStockService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: VENDEDOR_PROFILE_RESOLVER_PORT, useValue: mockVendedorResolver },
      ],
    }).compile();

    const port = await getFreeLoopbackPort();
    app = moduleFixture.createNestMicroservice<MicroserviceOptions>({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port },
    });
    app.useGlobalFilters(new RpcExceptionFilter());
    await app.listen();

    client = ClientProxyFactory.create({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port },
    });
    await client.connect();
  });

  afterAll(async () => {
    client?.close();
    await app?.close();
  });

  beforeEach(() => {
    mockTx.producto.updateMany.mockClear();
    mockTx.producto.findUnique.mockClear();
    mockVendedorResolver.resolveActiveVendedorIdByAuthUserId.mockClear();
  });

  it('adjusts stock for a vendedor and returns the service result over the transport', async () => {
    const response = await firstValueFrom(
      client.send<{ items: { productoId: string; stock: number }[] }>(
        'products.adjust_stock',
        adjustStockPayload({
          sub: AUTH_USER_ID,
          email: 'vendor@example.com',
          role: UserRole.VENDEDOR,
        }),
      ),
    );

    expect(response).toEqual({ items: [{ productoId: PRODUCT_ID, stock: ADJUSTED_STOCK }] });
    expect(mockVendedorResolver.resolveActiveVendedorIdByAuthUserId).toHaveBeenCalledWith(
      AUTH_USER_ID,
    );
    expect(mockTx.producto.updateMany).toHaveBeenCalledWith({
      where: { id: PRODUCT_ID, vendedorId: VENDEDOR_ID_REAL, stock: { gte: 2 } },
      data: { stock: { decrement: 2 } },
    });
  });

  it('rejects a cliente through the transport without touching stock', async () => {
    const rejection = await firstValueFrom(
      client.send(
        'products.adjust_stock',
        adjustStockPayload({
          sub: AUTH_USER_ID,
          email: 'client@example.com',
          role: UserRole.CLIENTE,
        }),
      ),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(extractErrorStatus(rejection)).toBe(403);
    expect(extractErrorMessage(rejection)).toBe('Insufficient role for TCP handler');
    expect(mockTx.producto.updateMany).not.toHaveBeenCalled();
  });
});

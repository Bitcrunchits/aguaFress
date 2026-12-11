import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@agua/contracts';
import { TcpPayloadAdapter } from './tcp-payload-adapter.service';
import { VendedorTcpGuard } from './vendedor-tcp.guard';
import type { TcpPayload } from './tcp-payload';

const AUTH_USER_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

function rpcContext(payload: TcpPayload): ExecutionContext {
  return {
    switchToRpc: () => ({
      getData: () => payload,
    }),
  } as unknown as ExecutionContext;
}

function payloadFor(role?: UserRole): TcpPayload {
  return {
    requestId: 'guard-test-1',
    body: { items: [{ productoId: 'cf4439a6-395e-4b52-b33e-82ccbb6f123f', cantidad: 1 }] },
    ...(role
      ? { user: { sub: AUTH_USER_ID, email: 'user@example.com', role } }
      : {}),
  };
}

describe('VendedorTcpGuard', () => {
  let guard: VendedorTcpGuard;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [TcpPayloadAdapter, VendedorTcpGuard],
    }).compile();

    guard = module.get<VendedorTcpGuard>(VendedorTcpGuard);
  });

  it('allows a vendedor payload', () => {
    expect(guard.canActivate(rpcContext(payloadFor(UserRole.VENDEDOR)))).toBe(true);
  });

  it('rejects a cliente payload with ForbiddenException', () => {
    expect(() => guard.canActivate(rpcContext(payloadFor(UserRole.CLIENTE)))).toThrow(
      ForbiddenException,
    );
  });

  it('rejects a super_admin payload with ForbiddenException', () => {
    expect(() => guard.canActivate(rpcContext(payloadFor(UserRole.SUPER_ADMIN)))).toThrow(
      ForbiddenException,
    );
  });

  it('rejects a payload without an authenticated user with UnauthorizedException', () => {
    expect(() => guard.canActivate(rpcContext(payloadFor()))).toThrow(UnauthorizedException);
  });
});

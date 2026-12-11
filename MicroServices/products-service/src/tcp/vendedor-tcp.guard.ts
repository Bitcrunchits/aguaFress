import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { UserRole } from '@agua/contracts';
import { TcpPayloadAdapter } from './tcp-payload-adapter.service';
import type { TcpPayload } from './tcp-payload';

/**
 * Enforces UserRole.VENDEDOR for TCP handlers.
 *
 * Role checks belong in a guard (Nest authorization mechanism), not inline
 * in controller handlers. Missing authentication still propagates as
 * UnauthorizedException; a different role propagates as ForbiddenException.
 */
@Injectable()
export class VendedorTcpGuard implements CanActivate {
  constructor(private readonly payloadAdapter: TcpPayloadAdapter) {}

  canActivate(context: ExecutionContext): boolean {
    const payload = context.switchToRpc().getData<TcpPayload>();
    this.payloadAdapter.requireRole(payload, UserRole.VENDEDOR);
    return true;
  }
}

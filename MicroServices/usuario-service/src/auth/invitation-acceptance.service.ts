import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, VendedorEstado, type AcceptInvitationResponse } from '@agua/contracts';
import { PrismaService } from '../common/prisma/prisma.service';
import {
  findClienteProviders,
  upsertCarteraRelation,
} from '../clientes/cartera-providers';
import type { AcceptInvitationDto } from './dto/accept-invitation.dto';

/**
 * Aceptación de una invitación genérica por parte de un cliente YA registrado
 * (rol `cliente`, autenticado).
 *
 * Reemplaza el flujo `auth.registerViaLink` -> `createClienteUser`, que falla
 * con `UNIQUE(email)` cuando el invitado ya tiene cuenta.
 *
 * Reglas (S2/S3/S4):
 *  - valida link (existe, activo, no vencido) y vendedor habilitado;
 *  - resuelve el perfil CLIENTE desde el JWT (`auth_user_id`), nunca del body;
 *  - en UNA `$transaction`: claim atómico del link (single-use), upsert de
 *    cartera (primitiva compartida con `ClientesService.addProvider`),
 *    auditoría y lectura de la lista actualizada de proveedores;
 *  - no toca password, perfil, `Cliente.id` ni `Cliente.vendedor_id`.
 */
@Injectable()
export class InvitationAcceptanceService {
  constructor(private readonly prisma: PrismaService) {}

  async acceptInvitation(
    userId: string,
    dto: AcceptInvitationDto,
  ): Promise<AcceptInvitationResponse> {
    const link = await this.prisma.linkInvitacion.findUnique({
      where: { token: dto.token },
      select: { id: true, activo: true, expires_at: true, vendedor_id: true },
    });

    if (!link) {
      throw new NotFoundException('Token de invitación inválido');
    }

    if (!link.activo) {
      throw new BadRequestException('El link de invitación ya fue utilizado');
    }

    if (link.expires_at < new Date()) {
      throw new BadRequestException('El link de invitación expiró');
    }

    const vendedor = await this.prisma.vendedor.findUnique({
      where: { id: link.vendedor_id },
      select: { id: true, estado: true },
    });

    if (!vendedor) {
      throw new NotFoundException('Perfil de vendedor no encontrado');
    }

    if (vendedor.estado !== VendedorEstado.ACTIVO) {
      throw new ForbiddenException('El vendedor no está habilitado');
    }

    const cliente = await this.prisma.cliente.findUnique({
      where: { auth_user_id: userId },
      select: { id: true },
    });

    if (!cliente) {
      throw new NotFoundException('Perfil de cliente no encontrado');
    }

    return this.prisma.$transaction(async (tx) => {
      // Claim atómico del link: bajo concurrencia solo un request obtiene count = 1.
      const consumed = await tx.linkInvitacion.updateMany({
        where: { id: link.id, activo: true },
        data: { activo: false },
      });

      if (consumed.count === 0) {
        throw new BadRequestException('El link de invitación ya fue utilizado');
      }

      await upsertCarteraRelation(tx, link.vendedor_id, cliente.id);

      await tx.auditLog.create({
        data: {
          usuario_id: userId,
          accion: AuditAction.CLIENTE_UPDATED,
          target_id: cliente.id,
          detalle: { vendedorId: link.vendedor_id, linkId: link.id },
        },
      });

      return findClienteProviders(tx, userId);
    });
  }
}

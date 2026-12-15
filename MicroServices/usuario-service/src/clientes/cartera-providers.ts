import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma';
import type { ClienteProviderResponse, ClienteProvidersResponse } from '@agua/contracts';

/**
 * Shared RELACION_CARTERA primitives.
 *
 * Kept as plain functions over a Prisma client (root client or `tx`) so every
 * caller — `ClientesService.addProvider`, `ClientesService.reassign` and the
 * client-side invitation acceptance — shares ONE upsert/list implementation and
 * can compose it inside its own `$transaction`.
 */

export const PROVIDER_SELECT = {
  id: true,
  nombre: true,
  apellido: true,
  empresa: true,
  logo: true,
  telefono: true,
  ciudad_default: true,
};

export interface ProviderSource {
  vendedor_id: string;
  vendedor: {
    id: string;
    nombre: string;
    apellido: string;
    empresa: string | null;
    logo: string | null;
    telefono: string;
    ciudad_default: string;
  };
}

/**
 * Cartera upsert primitive: creates the relation when missing and reactivates
 * an inactive one (`activo: true`), never duplicating under the composite
 * unique `(vendedor_id, cliente_id)`.
 */
export async function upsertCarteraRelation(
  client: Prisma.TransactionClient,
  vendedorId: string,
  clienteId: string,
): Promise<void> {
  await client.cartera.upsert({
    where: {
      vendedor_id_cliente_id: {
        vendedor_id: vendedorId,
        cliente_id: clienteId,
      },
    },
    create: { vendedor_id: vendedorId, cliente_id: clienteId, activo: true },
    update: { activo: true },
  });
}

export function toProviderResponse(
  relation: ProviderSource,
  defaultVendedorId: string,
): ClienteProviderResponse {
  return {
    id: relation.vendedor.id,
    nombre: relation.vendedor.nombre,
    apellido: relation.vendedor.apellido || undefined,
    empresa: relation.vendedor.empresa ?? undefined,
    logo: relation.vendedor.logo ?? undefined,
    telefono: relation.vendedor.telefono || undefined,
    ciudad: relation.vendedor.ciudad_default || undefined,
    isDefault: relation.vendedor_id === defaultVendedorId,
  };
}

/** Active provider list for a cliente profile, keyed by AUTH_USER.id. */
export async function findClienteProviders(
  client: Prisma.TransactionClient,
  userId: string,
): Promise<ClienteProvidersResponse> {
  const cliente = await client.cliente.findUnique({
    where: { auth_user_id: userId },
    select: {
      id: true,
      vendedor_id: true,
      cartera: {
        where: { activo: true },
        orderBy: { created_at: 'asc' },
        include: { vendedor: { select: PROVIDER_SELECT } },
      },
    },
  });

  if (!cliente) {
    throw new NotFoundException('Cliente not found');
  }

  const providers = cliente.cartera.map((relation) =>
    toProviderResponse(relation, cliente.vendedor_id),
  );
  const defaultIsActive = providers.some((provider) => provider.id === cliente.vendedor_id);

  return {
    providers,
    defaultVendedorId: defaultIsActive ? cliente.vendedor_id : undefined,
    requiresSelection: providers.length > 1,
  };
}

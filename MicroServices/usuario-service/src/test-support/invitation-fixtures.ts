import { randomUUID } from 'node:crypto';
import { UserRole, VendedorEstado } from '@agua/contracts';
import type { PrismaService } from '../common/prisma/prisma.service';

export interface TestVendorFixture {
  readonly authUserId: string;
  readonly vendedorId: string;
  readonly email: string;
}

export interface TestClienteFixture {
  readonly authUserId: string;
  readonly clienteId: string;
  readonly vendedorId: string;
  readonly email: string;
  readonly password: string;
}

export interface TestLinkFixture {
  readonly id: string;
  readonly token: string;
  readonly vendedorId: string;
}

export interface CreateTestVendorOptions {
  readonly estado?: VendedorEstado;
  readonly nombre?: string;
  readonly empresa?: string;
}

/** Creates a run-scoped AUTH_USER (role vendedor) + VENDEDOR profile. */
export async function createTestVendor(
  prisma: PrismaService,
  options: CreateTestVendorOptions = {},
): Promise<TestVendorFixture> {
  const email = `vendor-${randomUUID()}@test.local`;
  const authUser = await prisma.authUser.create({
    data: {
      email,
      password: 'unused-vendor-password-hash',
      role: UserRole.VENDEDOR,
      is_active: true,
      is_verified: true,
    },
    select: { id: true },
  });

  const vendedor = await prisma.vendedor.create({
    data: {
      auth_user_id: authUser.id,
      nombre: options.nombre ?? 'Proveedor Test',
      apellido: 'Apellido',
      telefono: '1100000000',
      empresa: options.empresa ?? `Empresa ${authUser.id.slice(0, 8)}`,
      ciudad_default: 'CABA',
      estado: options.estado ?? VendedorEstado.ACTIVO,
    },
    select: { id: true },
  });

  return { authUserId: authUser.id, vendedorId: vendedor.id, email };
}

export interface CreateTestClienteOptions {
  readonly vendedorId: string;
  readonly nombre?: string;
}

/** Creates a run-scoped AUTH_USER (role cliente) + CLIENTE profile. */
export async function createTestCliente(
  prisma: PrismaService,
  options: CreateTestClienteOptions,
): Promise<TestClienteFixture> {
  const email = `cliente-${randomUUID()}@test.local`;
  const password = `hash-${randomUUID()}`;

  const authUser = await prisma.authUser.create({
    data: {
      email,
      password,
      role: UserRole.CLIENTE,
      is_active: true,
      is_verified: true,
    },
    select: { id: true },
  });

  const cliente = await prisma.cliente.create({
    data: {
      auth_user_id: authUser.id,
      vendedor_id: options.vendedorId,
      nombre: options.nombre ?? 'Cliente Existente',
      apellido: 'Apellido',
      dni: '30111222',
      telefono: '1155550000',
      direccion_calle: 'Av. Siempre Viva',
      direccion_numero: '742',
      direccion_ciudad: 'CABA',
      direccion_provincia: 'Buenos Aires',
    },
    select: { id: true },
  });

  return {
    authUserId: authUser.id,
    clienteId: cliente.id,
    vendedorId: options.vendedorId,
    email,
    password,
  };
}

export interface CreateTestLinkOptions {
  readonly vendedorId: string;
  readonly activo?: boolean;
  readonly expiresAt?: Date;
}

/** Creates a generic vendor invitation link with a run-scoped token. */
export async function createTestLink(
  prisma: PrismaService,
  options: CreateTestLinkOptions,
): Promise<TestLinkFixture> {
  const token = `tok-${randomUUID()}`;
  const link = await prisma.linkInvitacion.create({
    data: {
      vendedor_id: options.vendedorId,
      token,
      activo: options.activo ?? true,
      expires_at: options.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
    select: { id: true },
  });

  return { id: link.id, token, vendedorId: options.vendedorId };
}

export async function seedCarteraRelation(
  prisma: PrismaService,
  input: { readonly vendedorId: string; readonly clienteId: string; readonly activo: boolean },
): Promise<{ readonly id: string }> {
  return prisma.cartera.create({
    data: {
      vendedor_id: input.vendedorId,
      cliente_id: input.clienteId,
      activo: input.activo,
    },
    select: { id: true },
  });
}

export interface RunFixtureRegistry {
  readonly authUserIds: string[];
  readonly vendedorIds: string[];
  readonly clienteIds: string[];
  readonly linkIds: string[];
}

export function createFixtureRegistry(): RunFixtureRegistry {
  return { authUserIds: [], vendedorIds: [], clienteIds: [], linkIds: [] };
}

export function trackVendor(registry: RunFixtureRegistry, vendor: TestVendorFixture): void {
  registry.authUserIds.push(vendor.authUserId);
  registry.vendedorIds.push(vendor.vendedorId);
}

export function trackCliente(registry: RunFixtureRegistry, cliente: TestClienteFixture): void {
  registry.authUserIds.push(cliente.authUserId);
  registry.clienteIds.push(cliente.clienteId);
}

export function trackLink(registry: RunFixtureRegistry, link: TestLinkFixture): void {
  registry.linkIds.push(link.id);
}

/** Removes only the rows created by this run, never any pre-existing data. */
export async function cleanupRunFixtures(
  prisma: PrismaService,
  registry: RunFixtureRegistry,
): Promise<void> {
  const { authUserIds, clienteIds, linkIds, vendedorIds } = registry;

  if (authUserIds.length || clienteIds.length) {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          ...(authUserIds.length ? [{ usuario_id: { in: [...authUserIds] } }] : []),
          ...(clienteIds.length ? [{ target_id: { in: [...clienteIds] } }] : []),
        ],
      },
    });
  }

  if (clienteIds.length || vendedorIds.length) {
    await prisma.cartera.deleteMany({
      where: {
        OR: [
          ...(clienteIds.length ? [{ cliente_id: { in: [...clienteIds] } }] : []),
          ...(vendedorIds.length ? [{ vendedor_id: { in: [...vendedorIds] } }] : []),
        ],
      },
    });
  }

  if (linkIds.length) {
    await prisma.linkInvitacion.deleteMany({ where: { id: { in: [...linkIds] } } });
  }
  if (clienteIds.length) {
    await prisma.cliente.deleteMany({ where: { id: { in: [...clienteIds] } } });
  }
  if (vendedorIds.length) {
    await prisma.vendedor.deleteMany({ where: { id: { in: [...vendedorIds] } } });
  }
  if (authUserIds.length) {
    await prisma.authUser.deleteMany({ where: { id: { in: [...authUserIds] } } });
  }
}

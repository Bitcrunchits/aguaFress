import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuditAction, UserRole, VendedorEstado } from '@agua/contracts';
import { PrismaService } from './common/prisma/prisma.service';
import { InvitationAcceptanceService } from './auth/invitation-acceptance.service';
import { InvitationAcceptanceTcpController } from './auth/invitation-acceptance.controller';
import { TcpPayloadAdapter } from './tcp/tcp-payload-adapter.service';
import type { TcpPayload } from './tcp/tcp-payload';
import { findClienteProviders } from './clientes/cartera-providers';
import {
  configureUsuarioTestDatabase,
  isDisposableDatabaseTarget,
} from './test-support/test-database';
import {
  cleanupRunFixtures,
  createFixtureRegistry,
  createTestCliente,
  createTestLink,
  createTestVendor,
  seedCarteraRelation,
  trackCliente,
  trackLink,
  trackVendor,
  type RunFixtureRegistry,
} from './test-support/invitation-fixtures';
import {
  InducedTransactionFailure,
  withCallCounts,
  withInducedAuditFailure,
} from './test-support/prisma-interceptors';

jest.setTimeout(60000);

const RUN_REAL_DB_TESTS = process.env.RUN_REAL_DB_TESTS === '1';
// Guarded twice: explicit opt-in AND an explicit URL targeting the disposable DB.
const describeRealDb =
  RUN_REAL_DB_TESTS && isDisposableDatabaseTarget(process.env) ? describe : describe.skip;

interface AcceptedFixture {
  readonly userId: string;
  readonly clienteId: string;
  readonly token: string;
  readonly linkId: string;
  readonly vendedorId: string;
  readonly defaultVendedorId: string;
}

describeRealDb('auth.accept_invitation — disposable real PostgreSQL verification (S6)', () => {
  let prisma: PrismaService;
  let service: InvitationAcceptanceService;
  let controller: InvitationAcceptanceTcpController;
  let moduleRef: { close(): Promise<void> } | undefined;
  const registry: RunFixtureRegistry = createFixtureRegistry();
  let accepted: AcceptedFixture | undefined;

  async function readState(
    userId: string,
    clienteId: string,
    vendedorId: string,
    linkId: string,
  ) {
    const [link, relations, auditCount, providers] = await Promise.all([
      prisma.linkInvitacion.findUnique({ where: { id: linkId }, select: { activo: true } }),
      prisma.cartera.findMany({ where: { cliente_id: clienteId, vendedor_id: vendedorId } }),
      prisma.auditLog.count({ where: { usuario_id: userId, target_id: clienteId } }),
      findClienteProviders(prisma, userId),
    ]);

    return {
      linkActive: link?.activo ?? null,
      relations,
      auditCount,
      providerIds: providers.providers.map((provider) => provider.id),
    };
  }

  beforeAll(async () => {
    configureUsuarioTestDatabase();

    const testingModule = await Test.createTestingModule({
      controllers: [InvitationAcceptanceTcpController],
      providers: [PrismaService, InvitationAcceptanceService, TcpPayloadAdapter],
    }).compile();

    await testingModule.init();
    moduleRef = testingModule;
    prisma = testingModule.get(PrismaService);
    service = testingModule.get(InvitationAcceptanceService);
    controller = testingModule.get(InvitationAcceptanceTcpController);
  });

  afterAll(async () => {
    if (prisma) {
      await cleanupRunFixtures(prisma, registry);
    }
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  // ─── S6.a — successful acceptance ──────────────────────────────

  it('S6.a acepta un link válido: cartera activa, link consumido, proveedores actualizados, auditoría, datos intactos', async () => {
    const defaultVendor = await createTestVendor(prisma, { nombre: 'Proveedor Default' });
    trackVendor(registry, defaultVendor);
    const invitingVendor = await createTestVendor(prisma, { nombre: 'Proveedor Nuevo' });
    trackVendor(registry, invitingVendor);
    const cliente = await createTestCliente(prisma, { vendedorId: defaultVendor.vendedorId });
    trackCliente(registry, cliente);
    const link = await createTestLink(prisma, { vendedorId: invitingVendor.vendedorId });
    trackLink(registry, link);
    const defaultRelation = await seedCarteraRelation(prisma, {
      vendedorId: defaultVendor.vendedorId,
      clienteId: cliente.clienteId,
      activo: true,
    });

    const authUserBefore = await prisma.authUser.findUnique({ where: { id: cliente.authUserId } });
    const clienteBefore = await prisma.cliente.findUnique({ where: { id: cliente.clienteId } });

    const result = await service.acceptInvitation(cliente.authUserId, { token: link.token });

    // Updated provider list (default vendor first — cartera orderBy created_at asc).
    expect(result.providers.map((provider) => provider.id)).toEqual([
      defaultVendor.vendedorId,
      invitingVendor.vendedorId,
    ]);
    expect(result.providers[0]).toMatchObject({
      id: defaultVendor.vendedorId,
      nombre: 'Proveedor Default',
      isDefault: true,
    });
    expect(result.providers[1]).toMatchObject({
      id: invitingVendor.vendedorId,
      nombre: 'Proveedor Nuevo',
      isDefault: false,
    });
    expect(result.defaultVendedorId).toBe(defaultVendor.vendedorId);
    expect(result.requiresSelection).toBe(true);

    // Cartera: exactly one row per vendor, both active.
    const relations = await prisma.cartera.findMany({ where: { cliente_id: cliente.clienteId } });
    expect(relations).toHaveLength(2);
    expect(relations.find((relation) => relation.id === defaultRelation.id)).toMatchObject({
      activo: true,
    });
    expect(
      relations.filter((relation) => relation.vendedor_id === invitingVendor.vendedorId),
    ).toHaveLength(1);
    expect(
      relations.find((relation) => relation.vendedor_id === invitingVendor.vendedorId),
    ).toMatchObject({ activo: true });

    // Link consumed (single-use).
    const linkAfter = await prisma.linkInvitacion.findUnique({ where: { id: link.id } });
    expect(linkAfter?.activo).toBe(false);

    // Audit row written inside the same transaction.
    const audits = await prisma.auditLog.findMany({
      where: { usuario_id: cliente.authUserId, target_id: cliente.clienteId },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      usuario_id: cliente.authUserId,
      target_id: cliente.clienteId,
      accion: AuditAction.CLIENTE_UPDATED,
    });
    expect(audits[0].detalle).toEqual({
      vendedorId: invitingVendor.vendedorId,
      linkId: link.id,
    });

    // S4: credentials, profile, CLIENTE.id and Cliente.vendedor_id untouched.
    const authUserAfter = await prisma.authUser.findUnique({ where: { id: cliente.authUserId } });
    const clienteAfter = await prisma.cliente.findUnique({ where: { id: cliente.clienteId } });
    expect(authUserAfter).toEqual(authUserBefore);
    expect(clienteAfter).toEqual(clienteBefore);
    expect(clienteAfter?.id).toBe(cliente.clienteId);
    expect(clienteAfter?.vendedor_id).toBe(defaultVendor.vendedorId);
    expect(authUserAfter?.password).toBe(cliente.password);

    accepted = {
      userId: cliente.authUserId,
      clienteId: cliente.clienteId,
      token: link.token,
      linkId: link.id,
      vendedorId: invitingVendor.vendedorId,
      defaultVendedorId: defaultVendor.vendedorId,
    };
  });

  // ─── S6.b — reactivation without duplication ───────────────────

  it('S6.b reactiva una relación de cartera inactiva sin duplicar filas', async () => {
    const defaultVendor = await createTestVendor(prisma, { nombre: 'Proveedor Default B' });
    trackVendor(registry, defaultVendor);
    const invitingVendor = await createTestVendor(prisma, { nombre: 'Proveedor Reactivado' });
    trackVendor(registry, invitingVendor);
    const cliente = await createTestCliente(prisma, { vendedorId: defaultVendor.vendedorId });
    trackCliente(registry, cliente);
    const link = await createTestLink(prisma, { vendedorId: invitingVendor.vendedorId });
    trackLink(registry, link);
    const inactiveRelation = await seedCarteraRelation(prisma, {
      vendedorId: invitingVendor.vendedorId,
      clienteId: cliente.clienteId,
      activo: false,
    });

    const result = await service.acceptInvitation(cliente.authUserId, { token: link.token });

    const relations = await prisma.cartera.findMany({
      where: { cliente_id: cliente.clienteId, vendedor_id: invitingVendor.vendedorId },
    });
    expect(relations).toHaveLength(1);
    expect(relations[0]).toMatchObject({ id: inactiveRelation.id, activo: true });
    expect(result.providers.map((provider) => provider.id)).toEqual([invitingVendor.vendedorId]);
    expect(result.defaultVendedorId).toBeUndefined();
    expect(result.requiresSelection).toBe(false);
  });

  // ─── S6.c — controlled rejections ──────────────────────────────

  it('S6.c rechaza un token desconocido sin consumir nada', async () => {
    const defaultVendor = await createTestVendor(prisma);
    trackVendor(registry, defaultVendor);
    const invitingVendor = await createTestVendor(prisma);
    trackVendor(registry, invitingVendor);
    const cliente = await createTestCliente(prisma, { vendedorId: defaultVendor.vendedorId });
    trackCliente(registry, cliente);
    const link = await createTestLink(prisma, { vendedorId: invitingVendor.vendedorId });
    trackLink(registry, link);

    await expect(
      service.acceptInvitation(cliente.authUserId, { token: `unknown-${link.id}` }),
    ).rejects.toThrow(new NotFoundException('Token de invitación inválido'));

    const state = await readState(
      cliente.authUserId,
      cliente.clienteId,
      invitingVendor.vendedorId,
      link.id,
    );
    expect(state.linkActive).toBe(true);
    expect(state.relations).toHaveLength(0);
    expect(state.auditCount).toBe(0);
    expect(state.providerIds).toEqual([]);
  });

  it('S6.c rechaza el segundo accept real del mismo token ya consumido (double-accept)', async () => {
    if (!accepted) {
      throw new Error('scenario S6.a did not produce the accepted fixture');
    }

    await expect(
      service.acceptInvitation(accepted.userId, { token: accepted.token }),
    ).rejects.toThrow(new BadRequestException('El link de invitación ya fue utilizado'));

    const state = await readState(
      accepted.userId,
      accepted.clienteId,
      accepted.vendedorId,
      accepted.linkId,
    );
    expect(state.linkActive).toBe(false);
    expect(state.relations).toHaveLength(1);
    expect(state.auditCount).toBe(1);
    expect(state.providerIds).toEqual([accepted.defaultVendedorId, accepted.vendedorId]);
  });

  it('S6.c rechaza un link vencido sin consumirlo', async () => {
    const vendor = await createTestVendor(prisma);
    trackVendor(registry, vendor);
    const cliente = await createTestCliente(prisma, { vendedorId: vendor.vendedorId });
    trackCliente(registry, cliente);
    const link = await createTestLink(prisma, {
      vendedorId: vendor.vendedorId,
      expiresAt: new Date(Date.now() - 60 * 60 * 1000),
    });
    trackLink(registry, link);

    await expect(
      service.acceptInvitation(cliente.authUserId, { token: link.token }),
    ).rejects.toThrow(new BadRequestException('El link de invitación expiró'));

    const state = await readState(
      cliente.authUserId,
      cliente.clienteId,
      vendor.vendedorId,
      link.id,
    );
    expect(state.linkActive).toBe(true);
    expect(state.relations).toHaveLength(0);
    expect(state.auditCount).toBe(0);
  });

  it.each([VendedorEstado.INACTIVO, VendedorEstado.BLOQUEADO, VendedorEstado.PENDIENTE])(
    'S6.c rechaza un vendedor no habilitado (%s) sin consumir el link',
    async (estado) => {
      const defaultVendor = await createTestVendor(prisma);
      trackVendor(registry, defaultVendor);
      const disabledVendor = await createTestVendor(prisma, { estado });
      trackVendor(registry, disabledVendor);
      const cliente = await createTestCliente(prisma, { vendedorId: defaultVendor.vendedorId });
      trackCliente(registry, cliente);
      const link = await createTestLink(prisma, { vendedorId: disabledVendor.vendedorId });
      trackLink(registry, link);

      await expect(
        service.acceptInvitation(cliente.authUserId, { token: link.token }),
      ).rejects.toThrow(new ForbiddenException('El vendedor no está habilitado'));

      const state = await readState(
        cliente.authUserId,
        cliente.clienteId,
        disabledVendor.vendedorId,
        link.id,
      );
      expect(state.linkActive).toBe(true);
      expect(state.relations).toHaveLength(0);
      expect(state.auditCount).toBe(0);
    },
  );

  it('S6.c rechaza un JWT de cliente sin perfil CLIENTE', async () => {
    const vendor = await createTestVendor(prisma);
    trackVendor(registry, vendor);
    const link = await createTestLink(prisma, { vendedorId: vendor.vendedorId });
    trackLink(registry, link);

    const orphan = await prisma.authUser.create({
      data: {
        email: `orphan-${link.id}@test.local`,
        password: 'hash-orphan',
        role: UserRole.CLIENTE,
      },
      select: { id: true },
    });
    registry.authUserIds.push(orphan.id);

    await expect(service.acceptInvitation(orphan.id, { token: link.token })).rejects.toThrow(
      new NotFoundException('Perfil de cliente no encontrado'),
    );

    const linkAfter = await prisma.linkInvitacion.findUnique({ where: { id: link.id } });
    expect(linkAfter?.activo).toBe(true);
    expect(await prisma.cartera.count({ where: { vendedor_id: vendor.vendedorId } })).toBe(0);
    expect(
      await prisma.auditLog.count({ where: { usuario_id: orphan.id } }),
    ).toBe(0);
  });

  it('S6.c rechaza payload sin JWT, sin identidad y con rol distinto de cliente sin consumir el link', async () => {
    const vendor = await createTestVendor(prisma);
    trackVendor(registry, vendor);
    const cliente = await createTestCliente(prisma, { vendedorId: vendor.vendedorId });
    trackCliente(registry, cliente);
    const link = await createTestLink(prisma, { vendedorId: vendor.vendedorId });
    trackLink(registry, link);

    const withoutUser: TcpPayload = { body: { token: link.token }, requestId: 'req-no-user' };
    await expect(controller.acceptInvitation(withoutUser)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const withoutSubject: TcpPayload = {
      body: { token: link.token },
      user: { email: cliente.email, role: UserRole.CLIENTE },
      requestId: 'req-no-sub',
    };
    await expect(controller.acceptInvitation(withoutSubject)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    for (const role of [UserRole.VENDEDOR, UserRole.SUPER_ADMIN]) {
      const payload: TcpPayload = {
        body: { token: link.token },
        user: { sub: cliente.authUserId, email: cliente.email, role },
        requestId: `req-${role}`,
      };
      await expect(controller.acceptInvitation(payload)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }

    const state = await readState(
      cliente.authUserId,
      cliente.clienteId,
      vendor.vendedorId,
      link.id,
    );
    expect(state.linkActive).toBe(true);
    expect(state.relations).toHaveLength(0);
    expect(state.auditCount).toBe(0);
  });

  // ─── S6.d — real concurrent double-accept ──────────────────────

  it('S6.d doble accept concurrente: un éxito, un rechazo controlado, una cartera, un audit', async () => {
    const defaultVendor = await createTestVendor(prisma);
    trackVendor(registry, defaultVendor);
    const invitingVendor = await createTestVendor(prisma);
    trackVendor(registry, invitingVendor);
    const cliente = await createTestCliente(prisma, { vendedorId: defaultVendor.vendedorId });
    trackCliente(registry, cliente);
    const link = await createTestLink(prisma, { vendedorId: invitingVendor.vendedorId });
    trackLink(registry, link);
    await seedCarteraRelation(prisma, {
      vendedorId: defaultVendor.vendedorId,
      clienteId: cliente.clienteId,
      activo: true,
    });

    const results = await Promise.allSettled([
      service.acceptInvitation(cliente.authUserId, { token: link.token }),
      service.acceptInvitation(cliente.authUserId, { token: link.token }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const rejection = (rejected[0] as PromiseRejectedResult).reason;
    expect(rejection).toBeInstanceOf(BadRequestException);
    expect((rejection as Error).message).toBe('El link de invitación ya fue utilizado');

    const state = await readState(
      cliente.authUserId,
      cliente.clienteId,
      invitingVendor.vendedorId,
      link.id,
    );
    expect(state.linkActive).toBe(false);
    expect(state.relations).toHaveLength(1);
    expect(state.relations[0]).toMatchObject({ activo: true });
    expect(state.auditCount).toBe(1);
    expect(state.providerIds).toEqual([
      defaultVendor.vendedorId,
      invitingVendor.vendedorId,
    ]);
  });

  // ─── S6.e — rollback on induced transaction failure ────────────

  it('S6.e revierte link, cartera y auditoría cuando falla la transacción', async () => {
    const defaultVendor = await createTestVendor(prisma);
    trackVendor(registry, defaultVendor);
    const invitingVendor = await createTestVendor(prisma);
    trackVendor(registry, invitingVendor);
    const cliente = await createTestCliente(prisma, { vendedorId: defaultVendor.vendedorId });
    trackCliente(registry, cliente);
    const link = await createTestLink(prisma, { vendedorId: invitingVendor.vendedorId });
    trackLink(registry, link);

    const failingService = new InvitationAcceptanceService(withInducedAuditFailure(prisma));

    await expect(
      failingService.acceptInvitation(cliente.authUserId, { token: link.token }),
    ).rejects.toBeInstanceOf(InducedTransactionFailure);

    const state = await readState(
      cliente.authUserId,
      cliente.clienteId,
      invitingVendor.vendedorId,
      link.id,
    );
    expect(state.linkActive).toBe(true);
    expect(state.relations).toHaveLength(0);
    expect(state.auditCount).toBe(0);
    expect(state.providerIds).toEqual([]);
  });

  // ─── S6.f — timeout semantics and reconciliation ───────────────

  it('S6.f no reintenta internamente: un accept = una transacción y un único claim del link', async () => {
    const defaultVendor = await createTestVendor(prisma);
    trackVendor(registry, defaultVendor);
    const invitingVendor = await createTestVendor(prisma);
    trackVendor(registry, invitingVendor);
    const cliente = await createTestCliente(prisma, { vendedorId: defaultVendor.vendedorId });
    trackCliente(registry, cliente);
    const link = await createTestLink(prisma, { vendedorId: invitingVendor.vendedorId });
    trackLink(registry, link);
    await seedCarteraRelation(prisma, {
      vendedorId: defaultVendor.vendedorId,
      clienteId: cliente.clienteId,
      activo: true,
    });

    const { client, counts } = withCallCounts(prisma);
    const countedService = new InvitationAcceptanceService(client);

    // Simulated gateway timeout: the caller stops waiting at 0ms while the RPC
    // keeps running server-side and lands exactly once.
    const dispatch = countedService.acceptInvitation(cliente.authUserId, { token: link.token });
    const settledWithinClientTimeout = await Promise.race([
      dispatch.then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);
    expect([true, false]).toContain(settledWithinClientTimeout);
    await dispatch;

    // Single dispatch shape: no internal retry loop.
    expect(counts.transactions).toBe(1);
    expect(counts.linkReads).toBe(1);
    expect(counts.linkClaims).toBe(1);
    expect(counts.carteraUpserts).toBe(1);
    expect(counts.auditCreates).toBe(1);

    // Reconciliation via provider list: consumed state is observable.
    const reconciled = await findClienteProviders(prisma, cliente.authUserId);
    expect(reconciled.providers.map((provider) => provider.id)).toEqual([
      defaultVendor.vendedorId,
      invitingVendor.vendedorId,
    ]);

    // A late retry is rejected without any further transaction.
    await expect(
      countedService.acceptInvitation(cliente.authUserId, { token: link.token }),
    ).rejects.toThrow(new BadRequestException('El link de invitación ya fue utilizado'));
    expect(counts.transactions).toBe(1);
  });

  it('S6.f la reconciliación por lista de proveedores distingue el estado no consumido', async () => {
    const defaultVendor = await createTestVendor(prisma);
    trackVendor(registry, defaultVendor);
    const invitingVendor = await createTestVendor(prisma);
    trackVendor(registry, invitingVendor);
    const cliente = await createTestCliente(prisma, { vendedorId: defaultVendor.vendedorId });
    trackCliente(registry, cliente);
    const link = await createTestLink(prisma, { vendedorId: invitingVendor.vendedorId });
    trackLink(registry, link);
    await seedCarteraRelation(prisma, {
      vendedorId: defaultVendor.vendedorId,
      clienteId: cliente.clienteId,
      activo: true,
    });
    // Failed attempt (rolled back) leaves the link usable.
    const failingService = new InvitationAcceptanceService(withInducedAuditFailure(prisma));
    await expect(
      failingService.acceptInvitation(cliente.authUserId, { token: link.token }),
    ).rejects.toBeInstanceOf(InducedTransactionFailure);

    const beforeRetry = await findClienteProviders(prisma, cliente.authUserId);
    expect(beforeRetry.providers.map((provider) => provider.id)).toEqual([
      defaultVendor.vendedorId,
    ]);
    const linkBeforeRetry = await prisma.linkInvitacion.findUnique({ where: { id: link.id } });
    expect(linkBeforeRetry?.activo).toBe(true);

    // Reconciliation says "not consumed" → the same token can be retried.
    const { client, counts } = withCallCounts(prisma);
    const countedService = new InvitationAcceptanceService(client);
    const result = await countedService.acceptInvitation(cliente.authUserId, {
      token: link.token,
    });
    expect(counts.transactions).toBe(1);
    expect(result.providers.map((provider) => provider.id)).toEqual([
      defaultVendor.vendedorId,
      invitingVendor.vendedorId,
    ]);

    const afterRetry = await readState(
      cliente.authUserId,
      cliente.clienteId,
      invitingVendor.vendedorId,
      link.id,
    );
    expect(afterRetry.linkActive).toBe(false);
    expect(afterRetry.relations).toHaveLength(1);
    expect(afterRetry.auditCount).toBe(1);
  });
});

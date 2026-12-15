import { Test, type TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AuditAction, VendedorEstado } from '@agua/contracts';
import { PrismaService } from '../common/prisma/prisma.service';
import { InvitationAcceptanceService } from './invitation-acceptance.service';

const mockTx = {
  cartera: { upsert: jest.fn(), create: jest.fn() },
  linkInvitacion: { updateMany: jest.fn(), update: jest.fn() },
  cliente: { findUnique: jest.fn(), update: jest.fn() },
  auditLog: { create: jest.fn() },
};

const mockPrisma = {
  linkInvitacion: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  vendedor: { findUnique: jest.fn() },
  cliente: { findUnique: jest.fn(), update: jest.fn(), upsert: jest.fn() },
  authUser: { update: jest.fn() },
  cartera: { upsert: jest.fn(), create: jest.fn() },
  auditLog: { create: jest.fn() },
  $transaction: jest.fn(),
};

const FUTURE = new Date(Date.now() + 60 * 60 * 1000);
const PAST = new Date(Date.now() - 60 * 60 * 1000);

const PROVIDER_V1 = {
  id: 'v-1',
  nombre: 'Proveedor Uno',
  apellido: 'Norte',
  empresa: 'Agua Norte',
  logo: null,
  telefono: '111',
  ciudad_default: 'CABA',
};

const PROVIDER_V2 = {
  id: 'v-2',
  nombre: 'Proveedor Dos',
  apellido: '',
  empresa: null,
  logo: 'logo.png',
  telefono: '',
  ciudad_default: 'La Plata',
};

const activeLink = () => ({
  id: 'link-1',
  activo: true,
  expires_at: FUTURE,
  vendedor_id: 'v-2',
});

describe('InvitationAcceptanceService', () => {
  let service: InvitationAcceptanceService;

  beforeEach(async () => {
    jest.clearAllMocks();

    mockPrisma.$transaction.mockImplementation(
      (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvitationAcceptanceService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<InvitationAcceptanceService>(InvitationAcceptanceService);
  });

  // ─── S2 happy path ─────────────────────────────────────────────

  it('S2: acepta la invitación de un cliente existente y devuelve la lista de proveedores actualizada', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
    mockPrisma.vendedor.findUnique.mockResolvedValue({ id: 'v-2', estado: VendedorEstado.ACTIVO });
    mockPrisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1' });
    mockTx.cliente.findUnique.mockResolvedValue({
      id: 'cliente-1',
      vendedor_id: 'v-1',
      cartera: [
        { vendedor_id: 'v-1', vendedor: PROVIDER_V1 },
        { vendedor_id: 'v-2', vendedor: PROVIDER_V2 },
      ],
    });
    mockTx.linkInvitacion.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.acceptInvitation('user-1', { token: 'tok-abc' });

    expect(mockPrisma.linkInvitacion.findUnique).toHaveBeenCalledWith({
      where: { token: 'tok-abc' },
      select: { id: true, activo: true, expires_at: true, vendedor_id: true },
    });
    expect(mockPrisma.vendedor.findUnique).toHaveBeenCalledWith({
      where: { id: 'v-2' },
      select: { id: true, estado: true },
    });
    expect(mockPrisma.cliente.findUnique).toHaveBeenCalledWith({
      where: { auth_user_id: 'user-1' },
      select: { id: true },
    });

    expect(result.providers).toHaveLength(2);
    expect(result.providers[0]).toMatchObject({ id: 'v-1', nombre: 'Proveedor Uno', isDefault: true });
    expect(result.providers[1]).toMatchObject({ id: 'v-2', nombre: 'Proveedor Dos', isDefault: false });
    expect(result.defaultVendedorId).toBe('v-1');
    expect(result.requiresSelection).toBe(true);
  });

  it('S2: hace upsert de la relación de cartera, consume el link y audita dentro de una única $transaction', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
    mockPrisma.vendedor.findUnique.mockResolvedValue({ id: 'v-2', estado: VendedorEstado.ACTIVO });
    mockPrisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1' });
    mockTx.cliente.findUnique.mockResolvedValue({
      id: 'cliente-1',
      vendedor_id: 'v-1',
      cartera: [
        { vendedor_id: 'v-1', vendedor: PROVIDER_V1 },
        { vendedor_id: 'v-2', vendedor: PROVIDER_V2 },
      ],
    });
    mockTx.linkInvitacion.updateMany.mockResolvedValue({ count: 1 });

    await service.acceptInvitation('user-1', { token: 'tok-abc' });

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$transaction).toHaveBeenCalledWith(expect.any(Function));

    // cartera upsert reutiliza la primitiva de addProvider (unique compuesto + activo)
    expect(mockTx.cartera.upsert).toHaveBeenCalledWith({
      where: { vendedor_id_cliente_id: { vendedor_id: 'v-2', cliente_id: 'cliente-1' } },
      create: { vendedor_id: 'v-2', cliente_id: 'cliente-1', activo: true },
      update: { activo: true },
    });

    // consumo single-use atómico del link
    expect(mockTx.linkInvitacion.updateMany).toHaveBeenCalledWith({
      where: { id: 'link-1', activo: true },
      data: { activo: false },
    });

    // auditoría con el patrón existente, dentro de la transacción
    expect(mockTx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        usuario_id: 'user-1',
        accion: AuditAction.CLIENTE_UPDATED,
        target_id: 'cliente-1',
        detalle: { vendedorId: 'v-2', linkId: 'link-1' },
      }),
    });

    // la lista de proveedores se lee dentro de la transacción
    expect(mockTx.cliente.findUnique).toHaveBeenCalledWith({
      where: { auth_user_id: 'user-1' },
      select: expect.objectContaining({
        id: true,
        vendedor_id: true,
        cartera: expect.objectContaining({ where: { activo: true } }),
      }),
    });
  });

  it('S2: no escribe estado compartido fuera de la transacción', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
    mockPrisma.vendedor.findUnique.mockResolvedValue({ id: 'v-2', estado: VendedorEstado.ACTIVO });
    mockPrisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1' });
    mockTx.cliente.findUnique.mockResolvedValue({
      id: 'cliente-1',
      vendedor_id: 'v-1',
      cartera: [{ vendedor_id: 'v-2', vendedor: PROVIDER_V2 }],
    });
    mockTx.linkInvitacion.updateMany.mockResolvedValue({ count: 1 });

    await service.acceptInvitation('user-1', { token: 'tok-abc' });

    expect(mockPrisma.cartera.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.cartera.create).not.toHaveBeenCalled();
    expect(mockPrisma.linkInvitacion.update).not.toHaveBeenCalled();
    expect(mockPrisma.linkInvitacion.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.auditLog.create).not.toHaveBeenCalled();
  });

  // ─── S3: validaciones del link ─────────────────────────────────

  it('S3: rechaza token desconocido sin abrir transacción', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(null);

    await expect(service.acceptInvitation('user-1', { token: 'nope' })).rejects.toThrow(
      new NotFoundException('Token de invitación inválido'),
    );
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.vendedor.findUnique).not.toHaveBeenCalled();
  });

  it('S3: rechaza link ya consumido sin abrir transacción', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue({ ...activeLink(), activo: false });

    await expect(service.acceptInvitation('user-1', { token: 'tok-abc' })).rejects.toThrow(
      new BadRequestException('El link de invitación ya fue utilizado'),
    );
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('S3: rechaza link vencido sin abrir transacción', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue({ ...activeLink(), expires_at: PAST });

    await expect(service.acceptInvitation('user-1', { token: 'tok-abc' })).rejects.toThrow(
      new BadRequestException('El link de invitación expiró'),
    );
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('S3: rechaza vendedor inexistente', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
    mockPrisma.vendedor.findUnique.mockResolvedValue(null);

    await expect(service.acceptInvitation('user-1', { token: 'tok-abc' })).rejects.toThrow(
      new NotFoundException('Perfil de vendedor no encontrado'),
    );
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([VendedorEstado.INACTIVO, VendedorEstado.BLOQUEADO, VendedorEstado.PENDIENTE])(
    'S3: rechaza vendedor no habilitado (estado %s)',
    async (estado) => {
      mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
      mockPrisma.vendedor.findUnique.mockResolvedValue({ id: 'v-2', estado });

      await expect(service.acceptInvitation('user-1', { token: 'tok-abc' })).rejects.toThrow(
        new ForbiddenException('El vendedor no está habilitado'),
      );
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('S3: rechaza usuario sin perfil CLIENTE', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
    mockPrisma.vendedor.findUnique.mockResolvedValue({ id: 'v-2', estado: VendedorEstado.ACTIVO });
    mockPrisma.cliente.findUnique.mockResolvedValue(null);

    await expect(service.acceptInvitation('user-1', { token: 'tok-abc' })).rejects.toThrow(
      new NotFoundException('Perfil de cliente no encontrado'),
    );
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  // ─── S3: relación de cartera ───────────────────────────────────

  it('S3: reactiva una relación de cartera inactiva sin duplicarla', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
    mockPrisma.vendedor.findUnique.mockResolvedValue({ id: 'v-2', estado: VendedorEstado.ACTIVO });
    mockPrisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1' });
    mockTx.cliente.findUnique.mockResolvedValue({
      id: 'cliente-1',
      vendedor_id: 'v-1',
      cartera: [{ vendedor_id: 'v-2', vendedor: PROVIDER_V2 }],
    });
    mockTx.linkInvitacion.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.acceptInvitation('user-1', { token: 'tok-abc' });

    expect(mockTx.cartera.upsert).toHaveBeenCalledTimes(1);
    expect(mockTx.cartera.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { activo: true } }),
    );
    expect(mockTx.cartera.create).not.toHaveBeenCalled();
    expect(result.providers.map((p) => p.id)).toEqual(['v-2']);
  });

  it('S3: no duplica la relación cuando ya está activa', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
    mockPrisma.vendedor.findUnique.mockResolvedValue({ id: 'v-2', estado: VendedorEstado.ACTIVO });
    mockPrisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1' });
    mockTx.cliente.findUnique.mockResolvedValue({
      id: 'cliente-1',
      vendedor_id: 'v-1',
      cartera: [
        { vendedor_id: 'v-1', vendedor: PROVIDER_V1 },
        { vendedor_id: 'v-2', vendedor: PROVIDER_V2 },
      ],
    });
    mockTx.linkInvitacion.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.acceptInvitation('user-1', { token: 'tok-abc' });

    expect(mockTx.cartera.upsert).toHaveBeenCalledTimes(1);
    expect(mockTx.cartera.create).not.toHaveBeenCalled();
    expect(result.providers.filter((p) => p.id === 'v-2')).toHaveLength(1);
    expect(result.providers).toHaveLength(2);
  });

  // ─── S3: concurrencia ──────────────────────────────────────────

  it('S3: rechaza el request perdedor cuando otro ya consumió el link (concurrencia)', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
    mockPrisma.vendedor.findUnique.mockResolvedValue({ id: 'v-2', estado: VendedorEstado.ACTIVO });
    mockPrisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1' });
    mockTx.linkInvitacion.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.acceptInvitation('user-1', { token: 'tok-abc' })).rejects.toThrow(
      new BadRequestException('El link de invitación ya fue utilizado'),
    );
    expect(mockTx.cartera.upsert).not.toHaveBeenCalled();
    expect(mockTx.auditLog.create).not.toHaveBeenCalled();
  });

  // ─── S4: campos intocables ─────────────────────────────────────

  it('S4: no modifica password, perfil, Cliente.id ni Cliente.vendedor_id', async () => {
    mockPrisma.linkInvitacion.findUnique.mockResolvedValue(activeLink());
    mockPrisma.vendedor.findUnique.mockResolvedValue({ id: 'v-2', estado: VendedorEstado.ACTIVO });
    mockPrisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1' });
    mockTx.cliente.findUnique.mockResolvedValue({
      id: 'cliente-1',
      vendedor_id: 'v-1',
      cartera: [{ vendedor_id: 'v-2', vendedor: PROVIDER_V2 }],
    });
    mockTx.linkInvitacion.updateMany.mockResolvedValue({ count: 1 });

    await service.acceptInvitation('user-1', { token: 'tok-abc' });

    // el lookup de perfil solo lee el id — nunca vendedor_id ni campos de perfil
    expect(mockPrisma.cliente.findUnique).toHaveBeenCalledWith({
      where: { auth_user_id: 'user-1' },
      select: { id: true },
    });
    expect(mockPrisma.cliente.update).not.toHaveBeenCalled();
    expect(mockPrisma.cliente.upsert).not.toHaveBeenCalled();
    expect(mockTx.cliente.update).not.toHaveBeenCalled();
    expect(mockPrisma.authUser.update).not.toHaveBeenCalled();
    // el vendedor por defecto sigue siendo el original en la respuesta
    expect(mockTx.cliente.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { auth_user_id: 'user-1' } }),
    );
  });
});

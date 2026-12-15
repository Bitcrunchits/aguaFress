import { Test, type TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { InvitationAcceptanceService } from './invitation-acceptance.service';
import { InvitationAcceptanceTcpController } from './invitation-acceptance.controller';
import { TcpPayloadAdapter } from '../tcp/tcp-payload-adapter.service';
import type { TcpPayload } from '../tcp/tcp-payload';

const mockService = {
  acceptInvitation: jest.fn(),
};

const clientePayload = (body: unknown): TcpPayload => ({
  body,
  user: { sub: 'user-1', email: 'cliente@test.com', role: 'cliente' },
  requestId: 'request-1',
});

describe('InvitationAcceptanceTcpController', () => {
  let controller: InvitationAcceptanceTcpController;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [InvitationAcceptanceTcpController],
      providers: [
        TcpPayloadAdapter,
        { provide: InvitationAcceptanceService, useValue: mockService },
      ],
    }).compile();

    controller = module.get<InvitationAcceptanceTcpController>(InvitationAcceptanceTcpController);
  });

  it('auth.accept_invitation delega al servicio con el userId del JWT y el token del body', async () => {
    const expected = { providers: [], requiresSelection: false };
    mockService.acceptInvitation.mockResolvedValue(expected);

    const result = await controller.acceptInvitation(clientePayload({ token: 'tok-abc' }));

    expect(mockService.acceptInvitation).toHaveBeenCalledWith('user-1', { token: 'tok-abc' });
    expect(result).toEqual(expected);
  });

  it('rechaza roles distintos de cliente', async () => {
    const payload: TcpPayload = {
      body: { token: 'tok-abc' },
      user: { sub: 'user-1', email: 'vendedor@test.com', role: 'vendedor' },
      requestId: 'request-1',
    };

    await expect(controller.acceptInvitation(payload)).rejects.toBeInstanceOf(ForbiddenException);
    expect(mockService.acceptInvitation).not.toHaveBeenCalled();
  });

  it('rechaza payload sin usuario autenticado', async () => {
    await expect(
      controller.acceptInvitation({ body: { token: 'tok-abc' }, requestId: 'request-1' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rechaza identidad en el body (userId prohibido)', async () => {
    await expect(
      controller.acceptInvitation(clientePayload({ token: 'tok-abc', userId: 'user-2' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mockService.acceptInvitation).not.toHaveBeenCalled();
  });

  it('rechaza body sin token', async () => {
    await expect(controller.acceptInvitation(clientePayload({}))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(mockService.acceptInvitation).not.toHaveBeenCalled();
  });
});

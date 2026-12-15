import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { UserRole } from '@agua/contracts';
import { Public } from './decorators/public.decorator';
import { AcceptInvitationDto } from './dto/accept-invitation.dto';
import { InvitationAcceptanceService } from './invitation-acceptance.service';
import { TcpPayloadAdapter } from '../tcp/tcp-payload-adapter.service';
import type { TcpPayload } from '../tcp/tcp-payload';

@Controller()
@Public()
export class InvitationAcceptanceTcpController {
  constructor(
    private readonly invitationAcceptanceService: InvitationAcceptanceService,
    private readonly payloadAdapter: TcpPayloadAdapter,
  ) {}

  @MessagePattern('auth.accept_invitation')
  async acceptInvitation(@Payload() payload: TcpPayload) {
    this.payloadAdapter.requireRole(payload, UserRole.CLIENTE);
    const userId = this.payloadAdapter.userId(payload);
    const dto = await this.payloadAdapter.body(payload, AcceptInvitationDto);
    return this.invitationAcceptanceService.acceptInvitation(userId, dto);
  }
}

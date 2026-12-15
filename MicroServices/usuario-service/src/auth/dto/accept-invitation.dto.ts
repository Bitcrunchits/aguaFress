import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import type { AcceptInvitationRequest } from '@agua/contracts';

/**
 * Body del endpoint TCP `auth.accept_invitation`.
 *
 * Solo acepta el token del link: la identidad (`userId`/`role`) viene del JWT.
 * Gracias al `ValidationPipe` con `forbidNonWhitelisted: true`, un `userId` o
 * `email` en el body es rechazado con 400.
 */
export class AcceptInvitationDto implements AcceptInvitationRequest {
  @ApiProperty({ description: 'Token del link de invitación genérico del vendedor' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  token!: string;
}

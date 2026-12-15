import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';
import { JwtStrategy } from './jwt.strategy';
import { RolesGuard } from './guards/roles.guard';
import { InvitationAcceptanceService } from './invitation-acceptance.service';
import { InvitationAcceptanceTcpController } from './invitation-acceptance.controller';
import { TcpPayloadAdapter } from '../tcp/tcp-payload-adapter.service';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('jwt.secret'),
        signOptions: {
          expiresIn: configService.get<string>('jwt.expiresIn', '1d'),
        },
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [InvitationAcceptanceTcpController],
  providers: [
    AuthService,
    TokenService,
    JwtStrategy,
    RolesGuard,
    InvitationAcceptanceService,
    TcpPayloadAdapter,
  ],
  exports: [AuthService, JwtStrategy, PassportModule, RolesGuard, InvitationAcceptanceService],
})
export class AuthModule {}

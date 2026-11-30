import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PushController } from './push.controller';
import { PushService } from './push.service';

/** Notificacao no celular (Web Push, 30/11/2026). O envio dos alertas roda no worker (web-push.ts). */
@Module({
  imports: [AuthModule],
  controllers: [PushController],
  providers: [PushService],
})
export class PushModule {}

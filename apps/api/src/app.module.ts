import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { Public } from './auth/guards';
import { ChatModule } from './chat/chat.module';
import { AccountModule } from './account/account.module';
import { ConnectsModule } from './connects/connects.module';
import { MailModule } from './mail/mail.service';
import { MatchingModule } from './matching/matching.module';
import { ModerationModule } from './moderation/moderation.module';
import { NotificationsModule } from './notifications/notifications.service';
import { PhotosModule } from './photos/photos.module';
import { PrismaModule } from './prisma/prisma.service';
import { ProfilesModule } from './profiles/profiles.module';
import { TranslationModule } from './translation/translation.module';
import { RealtimeModule } from './realtime/realtime.service';
import { StorageModule } from './storage/storage.service';
import { TelegramModule } from './telegram/telegram.service';
import { BlocksModule } from './blocks/blocks.module';
import { WaliModule } from './wali/wali.module';

@Controller()
class HealthController {
  @Public()
  @Get('health')
  health() {
    return { ok: true };
  }
}

@Module({
  imports: [
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    // Zamanlanmış işler (sessizlik hatırlatmaları, dürtmeler) tek kopyada çalışır: asıl API Hetzner'de.
    // Render'daki eski kopya yalnızca eski botun yönlendirmesi için açık kalır (Render RENDER=true verir).
    ...(process.env.RENDER === 'true' ? [] : [ScheduleModule.forRoot()]),
    PrismaModule,
    RealtimeModule,
    TelegramModule,
    StorageModule,
    NotificationsModule,
    MailModule,
    ModerationModule,
    AuthModule,
    ConnectsModule,
    AccountModule,
    PhotosModule,
    ProfilesModule,
    MatchingModule,
    ChatModule,
    TranslationModule,
    WaliModule,
    AdminModule,
    BlocksModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}

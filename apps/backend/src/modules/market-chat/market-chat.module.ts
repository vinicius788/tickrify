import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { CalendarModule } from '../calendar/calendar.module';
import { TicksModule } from '../ticks/ticks.module';
import { MarketChatController } from './market-chat.controller';
import { MarketChatService } from './market-chat.service';

/** Market chat: cripto spot pelas velas da Binance, conversa pelo Haiku. */
@Module({
  imports: [AiModule, TicksModule, CalendarModule],
  controllers: [MarketChatController],
  providers: [MarketChatService],
})
export class MarketChatModule {}

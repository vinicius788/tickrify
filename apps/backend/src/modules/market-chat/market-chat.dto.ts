import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { CHAT_LANGUAGES, MARKET_CHAT_RULES } from './market-chat.service';

/** Uma linha do historico que o navegador guarda (sem banco). */
export class MarketChatTurnDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string;
}

/** Ultimas mensagens (no maximo 10) e o idioma do app. A ultima tem de ser do usuario. */
export class MarketChatDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MARKET_CHAT_RULES.maxHistory)
  @ValidateNested({ each: true })
  @Type(() => MarketChatTurnDto)
  messages!: MarketChatTurnDto[];

  @IsIn(Object.keys(CHAT_LANGUAGES))
  lang!: keyof typeof CHAT_LANGUAGES;
}

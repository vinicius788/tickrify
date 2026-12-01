import { Type } from 'class-transformer';
import { IsDefined, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { PUSH_RULES } from '../web-push';

/**
 * Inscricao de notificacao como o navegador entrega (`PushSubscription.toJSON()`).
 * Decorator em TODO campo (ValidationPipe com `forbidNonWhitelisted`); o host e
 * as chaves sao conferidos de novo no servico (`isAllowedPushEndpoint`).
 */
const BASE64URL = /^[A-Za-z0-9_-]+=*$/;

export class PushKeysDto {
  @IsString()
  @MaxLength(128)
  @Matches(BASE64URL)
  p256dh!: string;

  @IsString()
  @MaxLength(64)
  @Matches(BASE64URL)
  auth!: string;
}

export class PushSubscribeDto {
  @IsString()
  @MaxLength(PUSH_RULES.maxEndpointLength)
  endpoint!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => PushKeysDto)
  keys!: PushKeysDto;
}

export class PushUnsubscribeDto {
  @IsString()
  @MaxLength(PUSH_RULES.maxEndpointLength)
  endpoint!: string;
}

/** Id de analise (cuid). Nada alem do id: dono e status sao conferidos no servico. */
export const ANALYSIS_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export class AnalysisReadyDto {
  @IsString()
  @Matches(ANALYSIS_ID_PATTERN)
  analysisId!: string;
}

import { ArrayMaxSize, ArrayMinSize, IsArray, IsEmail, IsIn, IsOptional } from 'class-validator';
import { FOUNDER_MAX_PER_SEND, FOUNDER_QUEUE_MAX, FOUNDER_REMINDER_STAGES } from '../../mail/founder-campaign';

/**
 * Disparo da campanha Founding Member. SEM `confirm: "SEND"` a chamada e uma
 * simulacao (so conta quem receberia): um POST por engano nao envia nada.
 * Decorator em TODO campo (ValidationPipe com `forbidNonWhitelisted`).
 */
export class FounderSendDto {
  @IsOptional()
  @IsIn(['SEND'])
  confirm?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FOUNDER_MAX_PER_SEND)
  @IsEmail({}, { each: true })
  emails!: string[];
}

/** Lembrete da campanha (`reminder` ou `last_call`). Sem `confirm: "SEND"` e simulacao. */
export class FounderReminderDto {
  @IsOptional()
  @IsIn(['SEND'])
  confirm?: string;

  @IsIn([...FOUNDER_REMINDER_STAGES])
  stage!: string;
}

/** Fila do piloto automatico: ate 200 e-mails por chamada; repetidos sao ignorados. */
export class FounderQueueDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FOUNDER_QUEUE_MAX)
  @IsEmail({}, { each: true })
  emails!: string[];
}

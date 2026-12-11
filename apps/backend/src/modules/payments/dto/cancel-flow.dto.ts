import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { CANCEL_REASONS, type CancelReason } from '../stripe.service';

/** Passo do fluxo de cancelamento que nao mexe na cobranca. */
export class CancelFlowStepDto {
  @IsIn(['started', 'reason'])
  step!: 'started' | 'reason';

  @IsOptional()
  @IsIn([...CANCEL_REASONS])
  reason?: CancelReason;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

/** Confirmar o cancelamento (sempre no fim do periodo pago). Motivo obrigatorio. */
export class CancelSubscriptionDto {
  @IsIn([...CANCEL_REASONS])
  reason!: CancelReason;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

/** Pausa ou troca para o semanal no lugar de cancelar. */
export class RetentionOfferDto {
  @IsIn(['cancel_flow', 'payment_failed'])
  source!: 'cancel_flow' | 'payment_failed';

  @IsOptional()
  @IsIn([...CANCEL_REASONS])
  reason?: CancelReason;
}

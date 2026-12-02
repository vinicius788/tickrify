import { IsIn, IsString, Matches, MaxLength } from 'class-validator';

/** Velas do "Analisar pelo grafico" (02/12/2026). Campos fechados, nada de texto livre. */
export const CHART_TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h'] as const;

export class ChartCandlesQueryDto {
  @IsString()
  @MaxLength(20)
  @Matches(/^[A-Za-z0-9./+-]+$/)
  symbol!: string;

  @IsIn([...CHART_TIMEFRAMES])
  timeframe!: (typeof CHART_TIMEFRAMES)[number];
}

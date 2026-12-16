/**
 * Ferramentas do Market chat: o modelo so pede, o codigo calcula. Cada resultado
 * volta ao modelo em JSON e tambem ao navegador (o card de avaliacao).
 */
import { BinanceSpot } from './binance-spot';
import {
  MARKET_CHAT_SYMBOLS,
  MARKET_CHAT_TIMEFRAMES,
  evaluate,
  overview,
  positionSize,
  type ChatSymbol,
  type ChatTimeframe,
} from './market-read';

export type AgendaEvent = { titulo: string; moeda: string; em_minutos: number; previsto: string | null; anterior: string | null };
export type AgendaSource = (hours: number) => Promise<{ eventos: AgendaEvent[]; fonte_instavel: boolean }>;

export const TOOL_DEFINITIONS = [
  {
    name: 'visao_geral',
    description:
      'Resumo do ativo: preco, variacao e faixa (maxima/minima) de hoje (desde 00:00 UTC), da semana (desde segunda 00:00 UTC) e do mes (desde o dia 1), tendencia no 4h, 1d e 1w, e regime de volatilidade. Use para perguntas gerais ("como esta", "resumo do dia/semana/mes").',
    input_schema: {
      type: 'object',
      properties: { ativo: { type: 'string', enum: [...MARKET_CHAT_SYMBOLS] } },
      required: ['ativo'],
    },
  },
  {
    name: 'avaliacao',
    description:
      'Avaliacao de um tempo grafico: tendencia nesse tempo, ATR, os 4 niveis mais proximos com distancia em % e em ATR, e a posicao do preco na faixa do dia.',
    input_schema: {
      type: 'object',
      properties: {
        ativo: { type: 'string', enum: [...MARKET_CHAT_SYMBOLS] },
        tempo_grafico: { type: 'string', enum: [...MARKET_CHAT_TIMEFRAMES], description: '1d = diario/daily, 1w = semanal/weekly. Sem tempo na pergunta: 1h.' },
      },
      required: ['ativo', 'tempo_grafico'],
    },
  },
  {
    name: 'agenda',
    description: 'Eventos economicos de alto impacto em USD nas proximas horas (mexem com cripto via dolar).',
    input_schema: {
      type: 'object',
      properties: { horas: { type: 'integer', minimum: 1, maximum: 72 } },
      required: [],
    },
  },
  {
    name: 'lote',
    description: 'Tamanho da posicao para arriscar uma % da conta entre a entrada e o stop que o usuario informou.',
    input_schema: {
      type: 'object',
      properties: {
        ativo: { type: 'string' },
        entrada: { type: 'number' },
        stop: { type: 'number' },
        conta: { type: 'number' },
        risco_pct: { type: 'number' },
      },
      required: ['ativo', 'entrada', 'stop', 'conta', 'risco_pct'],
    },
  },
] as const;

export type ToolName = (typeof TOOL_DEFINITIONS)[number]['name'];

const isSymbol = (v: unknown): v is ChatSymbol => typeof v === 'string' && (MARKET_CHAT_SYMBOLS as readonly string[]).includes(v);
const isTf = (v: unknown): v is ChatTimeframe => typeof v === 'string' && (MARKET_CHAT_TIMEFRAMES as readonly string[]).includes(v);

export class MarketTools {
  constructor(
    private readonly candles: BinanceSpot,
    private readonly agendaSource: AgendaSource,
    private readonly now: () => number = Date.now,
  ) {}

  /** Esquenta o cache com o que a pergunta provavelmente vai pedir, em paralelo com o modelo. */
  prefetch(symbol: ChatSymbol, timeframe: ChatTimeframe): void {
    const tfs = new Set<ChatTimeframe>(['15m', '4h', '1d', '1w', timeframe]);
    for (const tf of tfs) this.candles.bars(symbol, tf).catch(() => undefined);
  }

  /**
   * Aba aberta: enche o cache dos 6 ativos no tempo padrao (1h) e no 1d antes da 1a
   * pergunta. No maximo 3 pedidos a Binance ao mesmo tempo; falha e ignorada.
   * Devolve quantos pares (ativo, tempo) ficaram no cache.
   */
  async warm(timeframes: ChatTimeframe[] = ['1h', '1d'], concurrency = 3): Promise<number> {
    const jobs = MARKET_CHAT_SYMBOLS.flatMap((s) => timeframes.map((tf) => [s, tf] as const));
    let next = 0;
    let ok = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const [s, tf] = jobs[next++];
        await this.candles.bars(s, tf).then(
          () => ok++,
          () => undefined,
        );
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    return ok;
  }

  async run(name: string, input: Record<string, unknown>): Promise<unknown> {
    try {
      switch (name) {
        case 'visao_geral': {
          if (!isSymbol(input.ativo)) return { erro: 'ativo_fora_da_lista', ativos: MARKET_CHAT_SYMBOLS };
          const [m15, h4, d1, w1] = await Promise.all(
            (['15m', '4h', '1d', '1w'] as const).map((tf) => this.candles.bars(input.ativo as ChatSymbol, tf)),
          );
          return overview(input.ativo, { m15, h4, d1, w1, nowMs: this.now() });
        }
        case 'avaliacao': {
          if (!isSymbol(input.ativo)) return { erro: 'ativo_fora_da_lista', ativos: MARKET_CHAT_SYMBOLS };
          const tf = isTf(input.tempo_grafico) ? input.tempo_grafico : '1h';
          const [bars, m15, d1, w1] = await Promise.all(
            ([tf, '15m', '1d', '1w'] as const).map((t) => this.candles.bars(input.ativo as ChatSymbol, t)),
          );
          return evaluate(input.ativo, tf, { tf: bars, m15, d1, w1, nowMs: this.now() });
        }
        case 'agenda': {
          const h = Number(input.horas);
          return await this.agendaSource(Number.isFinite(h) && h >= 1 && h <= 72 ? Math.round(h) : 24);
        }
        case 'lote':
          return positionSize(String(input.ativo ?? ''), Number(input.entrada), Number(input.stop), Number(input.conta), Number(input.risco_pct));
        default:
          return { erro: 'ferramenta_desconhecida' };
      }
    } catch (err) {
      return { erro: 'dados_indisponiveis', detalhe: (err as Error)?.message?.slice(0, 60) ?? 'unknown' };
    }
  }
}

/** Ativo e tempo grafico citados na pergunta (so para esquentar o cache). */
export function guessFromText(text: string): { symbol: ChatSymbol | null; timeframe: ChatTimeframe } {
  const t = text.toUpperCase();
  const names: Array<[RegExp, ChatSymbol]> = [
    [/\bBTC|BITCOIN/, 'BTCUSDT'],
    [/\bETH|ETHER/, 'ETHUSDT'],
    [/\bSOL(ANA)?\b/, 'SOLUSDT'],
    [/\bBNB\b/, 'BNBUSDT'],
    [/\bXRP|RIPPLE/, 'XRPUSDT'],
    [/\bDOGE/, 'DOGEUSDT'],
  ];
  const symbol = names.find(([re]) => re.test(t))?.[1] ?? null;
  const tfMatch = t.match(/\b(15\s?M(IN)?|1\s?H|4\s?H|1\s?D|D1|H4|H1|M15|1\s?W|SEMANAL|DIARIO|DIÁRIO)\b/);
  const map: Record<string, ChatTimeframe> = { '15M': '15m', '15MIN': '15m', M15: '15m', '1H': '1h', H1: '1h', '4H': '4h', H4: '4h', '1D': '1d', D1: '1d', DIARIO: '1d', 'DIÁRIO': '1d', '1W': '1w', SEMANAL: '1w' };
  const timeframe = tfMatch ? (map[tfMatch[1].replace(/\s/g, '')] ?? '1h') : '1h';
  return { symbol, timeframe };
}

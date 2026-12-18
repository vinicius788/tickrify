/**
 * Market chat (16/12/2026): conversa sobre cripto spot. Os numeros saem das
 * ferramentas (`market-tools.ts`, velas da Binance); o modelo (Haiku 5.5, API da
 * Anthropic direto, como `market-archive.ts`) so escolhe a ferramenta e explica.
 * Fora do motor de analise: nada aqui le ou grava Analysis.
 * Cobranca: assinante paga 1 Tick por pergunta, debitado antes do modelo e
 * devolvido se a resposta falhar. Quem nao assina (teste e plano Free) tem 3
 * perguntas de boas-vindas na conta (17/12/2026) e, depois delas, 1 por dia
 * (dia UTC, renova a meia-noite UTC), sem Tick: so conta a que foi respondida
 * (tabela `MarketChatFreeQuestion`, fora do schema.prisma).
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import { captureServer } from '../../common/analytics/posthog';
import { AiService } from '../ai/ai.service';
import { computeCost, formatCostLog } from '../ai/model-cost';
import { EconomicCalendarService } from '../calendar/calendar.service';
import { PrismaService } from '../database/prisma.service';
import { TicksService } from '../ticks/ticks.service';
import { BinanceSpot } from './binance-spot';
import { MarketTools, TOOL_DEFINITIONS, guessFromText, type AgendaSource } from './market-tools';
import { MARKET_CHAT_SYMBOLS } from './market-read';

export const MARKET_CHAT_RULES = {
  model: 'claude-haiku-5-5',
  maxOutputTokens: 400,
  maxHistory: 10,
  maxToolRounds: 3,
  tickCost: 1,
  /** Perguntas de boas-vindas por conta, no total, para quem nao assina. */
  freeQuestions: 3,
  /** Depois das boas-vindas: perguntas gratis por dia UTC (plano Free). */
  freeDaily: 1,
  /** Pergunta gratis em voo conta no limite por ate isto; depois e de processo morto. */
  freePendingMs: 2 * 60_000,
  modelTimeoutMs: 20_000,
} as const;

export const CHAT_LANGUAGES = { pt: 'Brazilian Portuguese', en: 'English', es: 'Spanish', fr: 'French', de: 'German', ja: 'Japanese' } as const;
export type ChatLang = keyof typeof CHAT_LANGUAGES;
export type ChatTurn = { role: 'user' | 'assistant'; content: string };

export type ChatEvent =
  | { type: 'delta'; text: string }
  /** O texto transmitido ate aqui era preambulo de ferramenta: a tela apaga. */
  | { type: 'reset' }
  | { type: 'tool'; name: string; input: Record<string, unknown>; result: unknown }
  | { type: 'done'; ms_first_token: number | null; ms_total: number; tools_used: string[]; symbol: string | null; timeframe: string | null }
  | { type: 'error'; code: string };

export function buildSystemPrompt(lang: ChatLang, nowMs: number): string {
  return [
    `You are the Market chat inside Tickrify. You cover only these crypto spot pairs on Binance: ${MARKET_CHAT_SYMBOLS.join(', ')}. Now (UTC): ${new Date(nowMs).toISOString().slice(0, 16).replace('T', ' ')}.`,
    'Rules:',
    `1. Reply in ${CHAT_LANGUAGES[lang]}. Short, about 80 words: one sentence with the direct answer, then at most 5 short lines. Plain text, no markdown headings or tables, no emoji, no long dash.`,
    '2. Every market number must come from a tool result in this conversation. Before stating any price, level, change, range or ATR, call the tool. Call tools first and write nothing before the tool call (no "let me check").',
    '3. Copy numbers exactly as the tool returned them: same digits and decimals, dot as decimal separator, no thousands separator, no rounding. Never compute new numbers (no sums, differences, targets, averages). Never invent a price or level. If a tool returns an error, say the data is unavailable right now.',
    '4. Never tell the user to buy or sell, never say "enter", "go long" or "go short" as advice, and never promise a result. Describe trend, levels and risk. The decision is the trader\'s.',
    '5. Gold, forex, indices, stocks or any other coin: say the Market chat covers these cryptos for now and suggest the chart analysis (upload a screenshot in New analysis).',
    '6. Timeframe words: 15 minutes = 15m, hourly = 1h, 4 hours = 4h, daily / diario / D1 = 1d, weekly / semanal = 1w. If the user does not say a timeframe, use 1h and say so in the answer.',
    '7. Translate tool field names into natural words (for example topo_recente = recent swing high, numero_redondo = round number; antigo_fundo = old swing low, now resistance; antigo_topo = old swing high, now support). Tendencia alta/baixa/lateral = up/down/sideways.',
    '8. A level with lado "acima" is above price (resistance), "abaixo" is below price (support). Never call a level above price a support.',
    '9. For position size use the lote tool with the numbers the user gave; if one is missing, ask for it.',
  ].join('\n');
}

const FREE_BOOT_SQL = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."MarketChatFreeQuestion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "answeredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarketChatFreeQuestion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MarketChatFreeQuestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS "MarketChatFreeQuestion_userId_idx" ON "tickrify"."MarketChatFreeQuestion"("userId")`,
];

/** Como a pergunta foi paga: Tick (assinante) ou uma das gratis. */
export type ChatCharge = { kind: 'tick' } | { kind: 'free'; id: string };
/**
 * Contador da tela. `used`/`limit` = boas-vindas; `dailyUsed`/`daily` = a do dia
 * (so depois das boas-vindas); `resetsAt` = proxima meia-noite UTC.
 */
export type FreeQuota = { used: number; limit: number; dailyUsed: number; daily: number; resetsAt: string };
/** `dataFailed`: alguma ferramenta voltou sem dados (Binance fora). */
export type ChatOutcome = { answered: boolean; dataFailed: boolean };

/** Resultado de ferramenta que nao trouxe dados (Binance ou agenda fora do ar). */
export function isDataFailure(result: unknown): boolean {
  return (result as { erro?: unknown } | null)?.erro === 'dados_indisponiveis';
}

/** Meia-noite UTC do dia de `now`. */
export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Regra das gratis a partir das perguntas validas antes de hoje e de hoje (UTC):
 * as 3 primeiras da conta sao de boas-vindas; o que passar delas hoje e a do dia.
 */
export function freeStanding(before: number, today: number, now: Date): FreeQuota {
  const welcome = MARKET_CHAT_RULES.freeQuestions;
  return {
    used: Math.min(before + today, welcome),
    limit: welcome,
    dailyUsed: Math.max(0, today - Math.max(0, welcome - before)),
    daily: MARKET_CHAT_RULES.freeDaily,
    resetsAt: new Date(utcDayStart(now).getTime() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

export function canAskFree(q: FreeQuota): boolean {
  return q.used < q.limit || q.dailyUsed < q.daily;
}

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; json?: string };

@Injectable()
export class MarketChatService implements OnModuleInit {
  private readonly logger = new Logger(MarketChatService.name);
  private readonly tools: MarketTools;
  private freeReady = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly ticks: TicksService,
    private readonly calendar: EconomicCalendarService,
  ) {
    this.tools = new MarketTools(new BinanceSpot(), this.agenda);
  }

  private readonly agenda: AgendaSource = async (hours) => {
    const { events, degraded } = await this.calendar.getEventsForSymbol('BTCUSDT', new Date(), hours);
    return {
      fonte_instavel: degraded,
      eventos: events
        .filter((e) => e.impact === 'High')
        .map((e) => ({ titulo: e.title, moeda: e.country, em_minutos: e.minutesUntil ?? 0, previsto: e.forecast || null, anterior: e.previous || null })),
    };
  };

  async onModuleInit(): Promise<void> {
    try {
      for (const sql of FREE_BOOT_SQL) await this.prisma.$executeRawUnsafe(sql);
      this.freeReady = true;
      this.logger.log('[market-chat] Tabela MarketChatFreeQuestion pronta.');
    } catch (error) {
      this.logger.error('[market-chat] Nao consegui garantir a tabela MarketChatFreeQuestion; perguntas gratis desligadas.', error);
    }
  }

  /**
   * Perguntas gratis validas antes de hoje e hoje (UTC). Com `pendingSince`,
   * conta tambem as em voo criadas depois dele (reserva); sem, so respondidas (tela).
   */
  private async freeRead(db: Pick<PrismaService, '$queryRaw'>, userId: string, now: Date, pendingSince: Date | null): Promise<FreeQuota> {
    const dayStart = utcDayStart(now);
    const pending = pendingSince ? Prisma.sql` OR "createdAt" > ${pendingSince}` : Prisma.empty;
    const [row] = await db.$queryRaw<Array<{ before: number; today: number }>>`
      SELECT COUNT(*) FILTER (WHERE "createdAt" < ${dayStart})::int AS "before",
             COUNT(*) FILTER (WHERE "createdAt" >= ${dayStart})::int AS "today"
        FROM "tickrify"."MarketChatFreeQuestion"
       WHERE "userId" = ${userId}
         AND ("answeredAt" IS NOT NULL${pending})`;
    return freeStanding(row?.before ?? 0, row?.today ?? 0, now);
  }

  /** Contador da tela: so as respondidas. */
  async freeQuota(userId: string, now: Date = new Date()): Promise<FreeQuota> {
    return this.freeRead(this.prisma, userId, now, null);
  }

  /**
   * Antes do modelo. Assinante: 1 Tick. Sem assinatura: reserva uma das gratis
   * (boas-vindas ou a do dia; atomica: duas abas ao mesmo tempo nao passam do
   * teto). Erros saem no formato que a tela ja entende.
   */
  async charge(userId: string): Promise<ChatCharge> {
    if (await this.ai.hasPaidAccess(userId)) {
      await this.ticks.debitTicks(userId, MARKET_CHAT_RULES.tickCost, 'Market chat', { kind: 'market_chat' });
      return { kind: 'tick' };
    }
    if (!this.freeReady) throw new ServiceUnavailableException({ code: 'market_chat_unavailable', message: 'Market chat is unavailable right now' });
    const id = randomUUID();
    const now = new Date();
    const standing = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`market-chat-free:${userId}`}))`;
      const q = await this.freeRead(tx, userId, now, new Date(now.getTime() - MARKET_CHAT_RULES.freePendingMs));
      if (canAskFree(q)) await tx.$executeRaw`INSERT INTO "tickrify"."MarketChatFreeQuestion" ("id", "userId", "createdAt") VALUES (${id}, ${userId}, ${now})`;
      return q;
    });
    if (!canAskFree(standing)) {
      throw new HttpException(
        { code: 'FREE_QUESTIONS_USED', ...standing, message: 'Free Market chat question for today used. Come back tomorrow or subscribe to keep asking.' },
        HttpStatus.PAYMENT_REQUIRED,
      );
    }
    return { kind: 'free', id };
  }

  /**
   * Depois do stream. Tick: devolve se nao respondeu (como antes). Gratis: so
   * conta a respondida com dados (a 3a de boas-vindas manda
   * `market_chat_free_limit_reached`; a do dia manda `free_plan_limit_reached`);
   * falha do modelo ou da Binance apaga a reserva.
   */
  async settle(user: { id: string; clerkUserId?: string }, charge: ChatCharge, outcome: ChatOutcome): Promise<FreeQuota | null> {
    if (charge.kind === 'tick') {
      if (!outcome.answered) await this.refund(user.id);
      return null;
    }
    if (!outcome.answered || outcome.dataFailed) {
      await this.prisma.$executeRaw`DELETE FROM "tickrify"."MarketChatFreeQuestion" WHERE "id" = ${charge.id}`.catch((err) =>
        this.logger.error(`[market-chat] reserva gratis presa user=${user.id}: ${(err as Error)?.message}`),
      );
      return this.freeQuota(user.id).catch(() => null);
    }
    try {
      await this.prisma.$executeRaw`UPDATE "tickrify"."MarketChatFreeQuestion" SET "answeredAt" = ${new Date()} WHERE "id" = ${charge.id}`;
    } catch (err) {
      this.logger.error(`[market-chat] pergunta gratis nao marcada user=${user.id}: ${(err as Error)?.message}`);
      return this.freeQuota(user.id).catch(() => null);
    }
    const after = await this.freeQuota(user.id).catch(() => null);
    if (after && user.clerkUserId) {
      if (after.used >= after.limit && after.dailyUsed === 0) captureServer(user.clerkUserId, 'market_chat_free_limit_reached', { limit: after.limit });
      else if (after.dailyUsed >= after.daily) captureServer(user.clerkUserId, 'free_plan_limit_reached', { feature: 'market_chat' });
    }
    return after;
  }

  private async refund(userId: string): Promise<void> {
    await this.ticks.refundTicks(userId, MARKET_CHAT_RULES.tickCost, 'Market chat (resposta falhou)').catch((err) =>
      this.logger.error(`[market-chat] refund falhou user=${userId}: ${(err as Error)?.message}`),
    );
  }

  /** Aba aberta: aquece as velas em segundo plano. Sem Tick, sem modelo, nunca falha. */
  warm(): void {
    this.tools.warm().catch(() => undefined);
  }

  answer(history: ChatTurn[], lang: ChatLang): AsyncGenerator<ChatEvent> {
    return runChat({ history, lang, tools: this.tools, apiKey: process.env.ANTHROPIC_API_KEY || '', logger: this.logger });
  }
}

export interface RunChatInput {
  history: ChatTurn[];
  lang: ChatLang;
  tools: Pick<MarketTools, 'run' | 'prefetch'>;
  apiKey: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logger?: Pick<Logger, 'log' | 'warn'>;
}

/** Laco do tool use com streaming. Separado do Nest para o teste e o script de medicao. */
export async function* runChat(input: RunChatInput): AsyncGenerator<ChatEvent> {
  const now = input.now ?? Date.now;
  const fetchImpl = input.fetchImpl ?? fetch;
  const t0 = now();
  let firstToken: number | null = null;
  const toolsUsed: string[] = [];
  let symbol: string | null = null;
  let timeframe: string | null = null;
  let outputTokens = 0;
  let inputTokens = 0;

  if (!input.apiKey) {
    input.logger?.warn('[market-chat] erro=model_unavailable ANTHROPIC_API_KEY vazia ou ausente');
    yield { type: 'error', code: 'model_unavailable' };
    return;
  }
  const history = input.history.slice(-MARKET_CHAT_RULES.maxHistory);
  const last = history[history.length - 1]?.content ?? '';
  const guess = guessFromText(last);
  if (guess.symbol) input.tools.prefetch(guess.symbol, guess.timeframe);

  const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = history.map((m) => ({ role: m.role, content: m.content }));
  const system = buildSystemPrompt(input.lang, now());

  for (let round = 0; round <= MARKET_CHAT_RULES.maxToolRounds; round++) {
    const budget = Math.max(64, MARKET_CHAT_RULES.maxOutputTokens - outputTokens);
    let res: Response;
    try {
      res = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': input.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: MARKET_CHAT_RULES.model,
          max_tokens: budget,
          stream: true,
          thinking: { type: 'disabled' },
          system,
          // Na ultima volta sem ferramentas: o modelo tem de responder.
          ...(round < MARKET_CHAT_RULES.maxToolRounds ? { tools: TOOL_DEFINITIONS } : {}),
          // Pergunta que cita uma das criptos: a 1a volta tem de chamar ferramenta (sem frase antes).
          ...(round === 0 && guess.symbol ? { tool_choice: { type: 'any' } } : {}),
          messages,
        }),
        signal: AbortSignal.timeout(MARKET_CHAT_RULES.modelTimeoutMs),
      });
    } catch (err) {
      const code = (err as Error)?.name === 'TimeoutError' ? 'model_timeout' : 'model_network';
      input.logger?.warn(`[market-chat] erro=${code} volta=${round} ${clip((err as Error)?.message)}`);
      yield { type: 'error', code };
      return;
    }
    if (!res.ok || !res.body) {
      const detail = await anthropicError(res);
      input.logger?.warn(`[market-chat] erro=model_http_${res.status} volta=${round} modelo=${MARKET_CHAT_RULES.model} ${detail}`);
      yield { type: 'error', code: `model_http_${res.status}` };
      return;
    }

    const blocks: Block[] = [];
    let stop: string | null = null;
    try {
      for await (const ev of sseEvents(res.body)) {
        if (ev.type === 'message_start') inputTokens += Number(ev.message?.usage?.input_tokens) || 0;
        else if (ev.type === 'content_block_start') {
          const b = ev.content_block;
          if (b?.type === 'tool_use' && blocks.some((x) => x?.type === 'text' && x.text.trim())) {
            // Frase antes da ferramenta ("vou olhar..."): some da tela e nao conta como 1o token.
            for (const x of blocks) if (x?.type === 'text') x.text = '';
            firstToken = null;
            yield { type: 'reset' };
          }
          blocks[ev.index] = b?.type === 'tool_use' ? { type: 'tool_use', id: b.id, name: b.name, input: {}, json: '' } : { type: 'text', text: '' };
        } else if (ev.type === 'content_block_delta') {
          const block = blocks[ev.index];
          if (ev.delta?.type === 'text_delta' && block?.type === 'text') {
            block.text += ev.delta.text;
            if (firstToken === null && ev.delta.text.trim()) firstToken = now() - t0;
            yield { type: 'delta', text: ev.delta.text };
          } else if (ev.delta?.type === 'input_json_delta' && block?.type === 'tool_use') {
            block.json += ev.delta.partial_json;
          }
        } else if (ev.type === 'message_delta') {
          stop = ev.delta?.stop_reason ?? stop;
          outputTokens += Number(ev.usage?.output_tokens) || 0;
        } else if (ev.type === 'error') {
          input.logger?.warn(`[market-chat] erro=model_stream_error volta=${round} tipo=${clip(ev.error?.type)} msg=${clip(ev.error?.message)}`);
          yield { type: 'error', code: 'model_stream_error' };
          return;
        }
      }
    } catch (err) {
      input.logger?.warn(`[market-chat] erro=model_stream_broken volta=${round} ${clip((err as Error)?.message)}`);
      yield { type: 'error', code: 'model_stream_broken' };
      return;
    }

    const calls = blocks.filter((b): b is Extract<Block, { type: 'tool_use' }> => b?.type === 'tool_use');
    if (stop !== 'tool_use' || !calls.length) break;

    for (const c of calls) {
      try {
        c.input = c.json ? (JSON.parse(c.json) as Record<string, unknown>) : {};
      } catch {
        c.input = {};
      }
    }
    messages.push({
      role: 'assistant',
      content: blocks.filter(Boolean).map((b) => (b.type === 'text' ? { type: 'text', text: b.text } : { type: 'tool_use', id: b.id, name: b.name, input: b.input })).filter((b) => b.type !== 'text' || (b as { text: string }).text),
    });
    const results = await Promise.all(calls.map((c) => input.tools.run(c.name, c.input)));
    const toolResults = calls.map((c, i) => {
      toolsUsed.push(c.name);
      if (typeof c.input.ativo === 'string' && !symbol) symbol = c.input.ativo;
      if (typeof c.input.tempo_grafico === 'string' && !timeframe) timeframe = c.input.tempo_grafico;
      return { type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(results[i]) };
    });
    for (let i = 0; i < calls.length; i++) yield { type: 'tool', name: calls[i].name, input: calls[i].input, result: results[i] };
    messages.push({ role: 'user', content: toolResults });
  }

  const msTotal = now() - t0;
  const cost = computeCost(MARKET_CHAT_RULES.model, { promptTokens: inputTokens, cachedTokens: 0, completionTokens: outputTokens, reasoningTokens: 0, totalTokens: inputTokens + outputTokens }, 0);
  input.logger?.log(`${formatCostLog(MARKET_CHAT_RULES.model, 'market_chat', cost)} first_token_ms=${firstToken} total_ms=${msTotal} tools=${toolsUsed.join('+') || 'none'}`);
  if (firstToken === null) {
    input.logger?.warn(`[market-chat] erro=model_empty tools=${toolsUsed.join('+') || 'none'}`);
    yield { type: 'error', code: 'model_empty' };
    return;
  }
  yield { type: 'done', ms_first_token: firstToken, ms_total: msTotal, tools_used: toolsUsed, symbol, timeframe };
}

/** Texto curto e numa linha para o log (a chave nunca passa por aqui: so corpo de erro e mensagem). */
function clip(value: unknown, max = 200): string {
  return String(value ?? '').replace(/\s+/g, ' ').slice(0, max);
}

/** Tipo e mensagem do erro da Anthropic (`{ error: { type, message } }`), sem cabecalhos. */
export async function anthropicError(res: Response): Promise<string> {
  try {
    const raw = typeof res.text === 'function' ? await res.text() : '';
    try {
      const body = JSON.parse(raw) as { error?: { type?: string; message?: string } };
      if (body?.error) return `tipo=${clip(body.error.type)} msg=${clip(body.error.message)}`;
    } catch {
      // corpo nao e JSON
    }
    return `corpo=${clip(raw)}`;
  } catch {
    return 'corpo=ilegivel';
  }
}

/** Eventos SSE da API da Anthropic (`data: {...}` por bloco). */
export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<any> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const data = chunk
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('');
      if (data) yield JSON.parse(data);
    }
    if (done) return;
  }
}

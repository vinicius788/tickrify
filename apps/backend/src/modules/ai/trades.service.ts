import { imageErrorResponse } from '../../common/utils/display-message';
import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TicksService } from '../ticks/ticks.service';
import { AIAdapter } from './ai.adapter';
import { getFreeQuota } from '../../common/free-quota';
import { trackUserActivity } from '../../common/analytics/user-activity';
import { ImageStorageClient, prepareIncomingImage } from '../../common/utils/image-storage';
import { isProductionRuntime } from '../../common/utils/runtime-env';
import { normalizeSymbol } from '../../common/utils/analysis-normalizer';
import {
  TRADE_RULES,
  isOpenStatus,
  sameAsset,
  stateForVerdict,
  verdictFor,
  type CloseReason,
  type Direction,
  type MarkableStatus,
  type TradeStatus,
  type TradeTimelineEntry,
} from '../../common/trade-state';
import type { ManagementResult } from './trade-management';
import { STALE_RESERVATION_MINUTES, releasePendingTradeCheck, releaseStaleTradeChecks } from './trade-check-reservation';
import { admitTradeCheck, dropStaleTradeCheckTickets, finishTradeCheck } from './trade-check-control';
import type { UploadedFile } from '../../common/interfaces/multer';
import { sanitizeWatchEntry, type WatchEntry } from './watch-entry';
import { storedWatchPlan } from './watch-pending';
import { analysisPriceOffset, syncTradeAlerts, tradeAlertsOf, type TradeAlertView } from './setup-alerts.service';
import { alertPriceOf, priceSymbolOf } from '../market/candles';
import { computeTradeMirror, mirrorRowsQuery, type MirrorRow, type TradeMirror } from './trade-mirror';
import { computeMonthlyRecap, recapMonth, recapRowsQuery, recapSetupsQuery, type MonthlyRecap, type RecapRow } from './monthly-recap';

/**
 * Estado da operacao ligado a analise (13/10/2026). Regras puras em
 * common/trade-state.ts. Tabelas por SQL (boot + migracao
 * 20261013130000_trade_state), fora do schema.prisma, como os setups.
 *
 * Camada de baixo: nao conhece assinatura nem trava do gratis. Quem decide
 * acesso e o TradesController (via AiService), e o AiService chama
 * `syncFromVerdict` quando o resultado e marcado pelo My Trades/diario ou
 * quando a pessoa registra que entrou num WATCH ("I entered", 01/12/2026: o
 * WATCH com entrada vira operacao aqui, com stop e alvo da entrada gravada).
 *
 * Toda gravacao acerta os alertas da operacao (syncTradeAlerts): aberta =
 * stop e TP1 vigiados; fechada, cancelada ou desfeita = alertas cancelados.
 */

const BOOT_SQL = [
  `CREATE TABLE IF NOT EXISTS "tickrify"."TradeState" (
    "analysisId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "symbol" TEXT,
    "timeframe" TEXT,
    "entryPrice" DOUBLE PRECISION,
    "plannedEntry" DOUBLE PRECISION,
    "stopLoss" DOUBLE PRECISION,
    "target" DOUBLE PRECISION,
    "pendingAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closeReason" TEXT,
    "timeline" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TradeState_pkey" PRIMARY KEY ("analysisId"),
    CONSTRAINT "TradeState_status_check" CHECK ("status" IN ('suggested', 'pending_order', 'in_trade', 'closed', 'cancelled', 'expired')),
    CONSTRAINT "TradeState_closeReason_check" CHECK ("closeReason" IS NULL OR "closeReason" IN ('target_hit', 'stop_hit', 'breakeven', 'manual', 'invalidated', 'cancelled')),
    CONSTRAINT "TradeState_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "tickrify"."Analysis"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TradeState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
  )`,
  'CREATE INDEX IF NOT EXISTS "TradeState_userId_status_idx" ON "tickrify"."TradeState"("userId", "status")',
  `CREATE TABLE IF NOT EXISTS "tickrify"."TradeCheck" (
    "id" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "isFree" BOOLEAN NOT NULL DEFAULT false,
    "cost" INTEGER NOT NULL DEFAULT 0,
    "imageUrl" TEXT,
    "currentPrice" DOUBLE PRECISION,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TradeCheck_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TradeCheck_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "tickrify"."Analysis"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TradeCheck_userId_fkey" FOREIGN KEY ("userId") REFERENCES "tickrify"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
  )`,
  'CREATE INDEX IF NOT EXISTS "TradeCheck_analysisId_createdAt_idx" ON "tickrify"."TradeCheck"("analysisId", "createdAt")',
  'CREATE INDEX IF NOT EXISTS "TradeCheck_userId_isFree_createdAt_idx" ON "tickrify"."TradeCheck"("userId", "isFree", "createdAt")',
];

const DAY_MS = 24 * 60 * 60 * 1000;
/** No boot, so operacoes abertas ha ate isto ganham alertas (as antigas costumam estar esquecidas). */
const ALERT_BACKFILL_MS = 3 * DAY_MS;
/** Grafico novo: analise do mesmo ativo ha ate isto vira a pergunta "atualizar essa analise?". */
export const RECENT_ANALYSIS_MS = 2 * 60 * 60 * 1000;
/** Leitura do ativo antes de enviar: passou disto, segue como analise nova (nunca segura o envio). */
const MATCH_READ_TIMEOUT_MS = 8_000;

export type OpenTradeSummary = {
  analysisId: string;
  status: TradeStatus;
  symbol: string | null;
  timeframe: string | null;
  direction: Direction;
  /** Quando abriu (ou virou ordem pendente): e isso que a tela mostra e o que conta na janela. */
  since: string;
  updatedAt: string;
};

export type RecentAnalysisSummary = { analysisId: string; symbol: string; timeframe: string | null; createdAt: string; signalState: string | null };

export type TradeView = {
  analysisId: string;
  status: TradeStatus;
  direction: Direction;
  symbol: string | null;
  timeframe: string | null;
  entryPrice: number | null;
  plannedEntry: number | null;
  stopLoss: number | null;
  target: number | null;
  closeReason: CloseReason | null;
  timeline: TradeTimelineEntry[];
  checks: Array<{ id: string; createdAt: string; currentPrice: number | null; result: ManagementResult }>;
  checksLeft: number;
  analysisCreatedAt: string;
  /** Stop e TP1 vigiados enquanto a operacao esta aberta. */
  alerts: TradeAlertView[];
  /** O ativo tem fonte de preco (sem fonte, nao ha alerta). */
  alertsAvailable: boolean;
};

type AnalysisPlan = {
  id: string;
  createdAt: Date;
  direction: Direction;
  symbol: string | null;
  timeframe: string | null;
  entry: number | null;
  entryType: string | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  invalidationLevel: number | null;
  thesis: string | null;
};

type StateRow = {
  analysisId: string;
  status: TradeStatus;
  direction: Direction;
  symbol: string | null;
  timeframe: string | null;
  entryPrice: number | null;
  plannedEntry: number | null;
  stopLoss: number | null;
  target: number | null;
  pendingAt: Date | null;
  closeReason: CloseReason | null;
  timeline: TradeTimelineEntry[];
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

export function tradeError(code: string, message: string, status = HttpStatus.BAD_REQUEST, params: Record<string, string | number> = {}): HttpException {
  return new HttpException({ code, message, params }, status);
}

@Injectable()
export class TradesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TradesService.name);
  private ready = false;
  private staleSweep?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly adapter: AIAdapter,
    private readonly ticks: TicksService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      for (const sql of BOOT_SQL) await this.prisma.$executeRawUnsafe(sql);
      this.ready = true;
      this.logger.log('[trades] Tabelas prontas.');
      await this.releaseStale();
      this.staleSweep = setInterval(() => void this.releaseStale(), 10 * 60_000);
      this.staleSweep.unref();
      // Depois do boot dos alertas (coluna `tradeAlert`) e da coluna `watchEntry`.
      setTimeout(() => void this.backfill(), 60_000).unref();
    } catch (error) {
      this.logger.warn(`[trades] Tabelas indisponiveis (estado da operacao desligado): ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Uma vez por boot, idempotente (01/12/2026): "I entered" de WATCH gravado
   * antes de virar operacao ganha o TradeState, e operacao aberta ha ate 3 dias
   * sem alerta ganha os alertas de stop e TP1. Nunca derruba nada.
   */
  private async backfill(): Promise<void> {
    try {
      const entries = await this.prisma.$queryRawUnsafe<Array<{ id: string; userId: string; userVerdict: string | null; watchEntry: unknown }>>(
        `SELECT a."id", a."userId", a."userVerdict", a."watchEntry" FROM "tickrify"."Analysis" a
          WHERE a."watchEntry" IS NOT NULL AND a."userVerdict" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM "tickrify"."TradeState" t WHERE t."analysisId" = a."id")
          LIMIT 500`,
      );
      let states = 0;
      for (const row of entries) {
        const entry = sanitizeWatchEntry(row.watchEntry);
        if (!entry) continue;
        const plan = await this.plan(row.userId, row.id).catch(() => undefined);
        if (!plan) continue;
        const recent = Date.now() - Date.parse(entry.at) < ALERT_BACKFILL_MS;
        await this.write(row.userId, row.id, { ...stateForVerdict(row.userVerdict), entryPrice: entry.entry }, null, new Date(entry.at), plan, {
          syncVerdict: false,
          alerts: recent,
        });
        states++;
      }
      const open = await this.prisma.$queryRawUnsafe<Array<{ analysisId: string; userId: string }>>(
        `SELECT t."analysisId", t."userId" FROM "tickrify"."TradeState" t
          WHERE t."status" = 'in_trade' AND t."openedAt" > $1
            AND NOT EXISTS (SELECT 1 FROM "tickrify"."SetupAlert" s WHERE s."analysisId" = t."analysisId" AND s."tradeAlert" = true)
          LIMIT 500`,
        new Date(Date.now() - ALERT_BACKFILL_MS),
      );
      for (const row of open) await syncTradeAlerts(this.prisma, { userId: row.userId, analysisId: row.analysisId }, (message) => this.logger.log(message));
      if (states > 0 || open.length > 0) this.logger.log(`[trades] Backfill: estados=${states} alertas=${open.length}`);
    } catch (error) {
      this.logger.warn(`[trades] Backfill falhou: ${error instanceof Error ? error.message : error}`);
    }
  }

  onModuleDestroy(): void {
    if (this.staleSweep) clearInterval(this.staleSweep);
  }

  /** Reserva de processo morto (deploy no meio da IA) volta sozinha, sem operador. */
  private async releaseStale(): Promise<void> {
    try {
      const { released, failed } = await releaseStaleTradeChecks(this.prisma);
      await dropStaleTradeCheckTickets(this.prisma, STALE_RESERVATION_MINUTES);
      if (released) this.logger.warn(`[trades] ${released} reserva(s) presa(s) liberada(s) automaticamente.`);
      if (failed) this.logger.error(`[trades] ${failed} reserva(s) presa(s) com ledger inconsistente: revisar com scripts/reconcile-trade-check.cjs`);
    } catch {
      // Proxima volta tenta de novo; nunca derruba o boot.
    }
  }

  private assertReady(): void {
    if (!this.ready) throw tradeError('trades_unavailable', 'Trade tracking is temporarily unavailable.', HttpStatus.SERVICE_UNAVAILABLE);
  }

  /** Entrada registrada num WATCH ("I entered"); null sem entrada ou sem a coluna. */
  private async readWatchEntry(userId: string, analysisId: string): Promise<WatchEntry | null> {
    try {
      const rows = await this.prisma.$queryRawUnsafe<Array<{ watchEntry: unknown }>>(
        'SELECT "watchEntry" FROM "tickrify"."Analysis" WHERE "id" = $1 AND "userId" = $2 LIMIT 1',
        analysisId,
        userId,
      );
      return sanitizeWatchEntry(rows[0]?.watchEntry);
    } catch {
      return null;
    }
  }

  /**
   * Plano da analise da propria pessoa: BUY/SELL concluida, ou WATCH em que ela
   * registrou a entrada (stop e alvo da entrada gravada, nunca da tela).
   */
  private async plan(userId: string, analysisId: string): Promise<AnalysisPlan> {
    const row = await this.prisma.analysis.findFirst({
      where: { id: analysisId, userId },
      select: { id: true, createdAt: true, status: true, recommendation: true, result: true },
    });
    if (!row) throw tradeError('analysis_not_found', 'Analysis not found', HttpStatus.NOT_FOUND);
    const rec = String(row.recommendation || '').toUpperCase();
    let direction: Direction | null = rec === 'BUY' || rec === 'COMPRA' ? 'BUY' : rec === 'SELL' || rec === 'VENDA' ? 'SELL' : null;
    const watch = row.status === 'completed' && !direction && storedWatchPlan(row.result, row.recommendation) ? await this.readWatchEntry(userId, analysisId) : null;
    if (watch) direction = watch.direction === 'long' ? 'BUY' : 'SELL';
    if (row.status !== 'completed' || !direction) {
      throw tradeError('not_a_trade', 'Only a completed BUY or SELL analysis can be tracked as a trade.');
    }
    const result = (row.result ?? {}) as Record<string, unknown>;
    const a = ((result.analysis ?? result) ?? {}) as Record<string, unknown>;
    const pick = (k: string) => num(a[k]) ?? num(result[k]);
    const text = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : typeof result[k] === 'string' ? (result[k] as string) : null);
    const levels = (result.watchLevels ?? {}) as Record<string, unknown>;
    return {
      id: row.id,
      createdAt: row.createdAt,
      direction,
      symbol: text('symbol') ? normalizeSymbol(text('symbol') as string) : null,
      timeframe: text('timeframe'),
      entry: watch ? num(levels.entry) ?? watch.entry : pick('entry'),
      entryType: watch ? 'level' : text('entryType'),
      stopLoss: watch ? watch.stopLoss : pick('stopLoss'),
      takeProfit1: watch ? watch.takeProfit1 : pick('takeProfit1'),
      takeProfit2: watch ? null : pick('takeProfit2'),
      invalidationLevel: watch ? storedWatchPlan(result, row.recommendation)?.invalidation ?? null : pick('invalidationLevel'),
      thesis: text('executiveSummary') ?? text('reasoning'),
    };
  }

  private async readState(analysisId: string): Promise<StateRow | null> {
    const rows = await this.prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT "analysisId", "status", "direction", "symbol", "timeframe", "entryPrice", "plannedEntry", "stopLoss",
              "target", "pendingAt", "closeReason", "timeline"
         FROM "tickrify"."TradeState" WHERE "analysisId" = $1`,
      analysisId,
    );
    const r = rows[0];
    if (!r) return null;
    return {
      analysisId: String(r.analysisId),
      status: r.status as TradeStatus,
      direction: r.direction as Direction,
      symbol: (r.symbol as string | null) ?? null,
      timeframe: (r.timeframe as string | null) ?? null,
      entryPrice: num(r.entryPrice),
      plannedEntry: num(r.plannedEntry),
      stopLoss: num(r.stopLoss),
      target: num(r.target),
      pendingAt: r.pendingAt ? new Date(r.pendingAt as string) : null,
      closeReason: (r.closeReason as CloseReason | null) ?? null,
      timeline: Array.isArray(r.timeline) ? (r.timeline as TradeTimelineEntry[]) : [],
    };
  }

  /** Ordem pendente esquecida vira `expired` (e "entrada nao atingida" no resultado). */
  private async expireIfStale(userId: string, state: StateRow, now = new Date()): Promise<StateRow> {
    if (state.status !== 'pending_order' || !state.pendingAt) return state;
    if (now.getTime() - state.pendingAt.getTime() < TRADE_RULES.pendingOrderExpiryDays * DAY_MS) return state;
    const timeline = await this.write(userId, state.analysisId, { status: 'expired', closeReason: 'cancelled' }, state, now);
    return { ...state, status: 'expired', closeReason: 'cancelled', timeline };
  }

  /** Grava estado + linha do tempo e o resultado antigo junto. */
  private async write(
    userId: string,
    analysisId: string,
    next: { status: TradeStatus; entryPrice?: number | null; closeReason?: CloseReason | null },
    previous: StateRow | null,
    now: Date,
    plan?: AnalysisPlan,
    options: { syncVerdict?: boolean; alerts?: boolean } = {},
  ): Promise<TradeTimelineEntry[]> {
    const entry: TradeTimelineEntry = {
      status: next.status,
      at: now.toISOString(),
      ...(next.entryPrice !== undefined ? { entryPrice: next.entryPrice } : {}),
      ...(next.closeReason ? { closeReason: next.closeReason } : {}),
    };
    const timeline = [...(previous?.timeline ?? []), entry].slice(-50);
    const closed = next.status === 'closed' || next.status === 'cancelled' || next.status === 'expired';
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO "tickrify"."TradeState" ("analysisId", "userId", "status", "direction", "symbol", "timeframe",
          "entryPrice", "plannedEntry", "stopLoss", "target", "pendingAt", "openedAt", "closedAt", "closeReason", "timeline")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
          CASE WHEN $3 = 'pending_order' THEN $11::timestamp(3) END,
          CASE WHEN $3 = 'in_trade' THEN $11::timestamp(3) END,
          CASE WHEN $12 THEN $11::timestamp(3) END, $13, $14::jsonb)
       ON CONFLICT ("analysisId") DO UPDATE SET
          "status" = EXCLUDED."status",
          "entryPrice" = COALESCE(EXCLUDED."entryPrice", "TradeState"."entryPrice"),
          "pendingAt" = CASE WHEN EXCLUDED."status" = 'pending_order' THEN $11::timestamp(3) ELSE "TradeState"."pendingAt" END,
          "openedAt" = CASE WHEN EXCLUDED."status" = 'in_trade' THEN COALESCE("TradeState"."openedAt", $11::timestamp(3)) ELSE "TradeState"."openedAt" END,
          "closedAt" = CASE WHEN $12 THEN $11::timestamp(3) ELSE NULL END,
          "closeReason" = EXCLUDED."closeReason",
          "timeline" = EXCLUDED."timeline",
          "updatedAt" = NOW()`,
      analysisId,
      userId,
      next.status,
      previous?.direction ?? plan?.direction ?? 'BUY',
      previous?.symbol ?? plan?.symbol ?? null,
      previous?.timeframe ?? plan?.timeframe ?? null,
      next.entryPrice ?? null,
      previous?.plannedEntry ?? plan?.entry ?? null,
      previous?.stopLoss ?? plan?.stopLoss ?? null,
      previous?.target ?? plan?.takeProfit1 ?? null,
      now,
      closed,
      next.closeReason ?? null,
      JSON.stringify(timeline),
    );
    if (options.alerts !== false) {
      await syncTradeAlerts(this.prisma, { userId, analysisId }, (message) => this.logger.log(message));
    }
    if (options.syncVerdict === false) return timeline;
    const verdict = verdictFor(next.status, next.closeReason ?? null);
    if (verdict === undefined) return timeline;
    try {
      await this.prisma.$executeRawUnsafe(
        `UPDATE "tickrify"."Analysis" SET "userVerdict" = $3, "closedAt" = $4 WHERE "id" = $1 AND "userId" = $2`,
        analysisId,
        userId,
        verdict,
        verdict && verdict !== 'open' ? now : null,
      );
    } catch (error) {
      this.logger.warn(`[trades] Resultado antigo nao sincronizado: ${error instanceof Error ? error.message : error}`);
    }
    return timeline;
  }

  /** Marca o estado (Order pending / I'm in this trade / Close trade / cancelar ordem). */
  async mark(
    userId: string,
    analysisId: string,
    input: { status: MarkableStatus; entryPrice?: number | null; closeReason?: CloseReason | null },
  ): Promise<TradeView> {
    this.assertReady();
    const plan = await this.plan(userId, analysisId);
    const previous = await this.readState(analysisId);
    if (input.status === 'closed' && !input.closeReason) {
      throw tradeError('trade_close_reason_required', 'closeReason is required to close a trade');
    }
    if (input.status === 'cancelled' && previous?.status === 'in_trade') {
      throw tradeError('trade_cancel_open', 'An open trade is closed, not cancelled');
    }
    const now = new Date();
    const closeReason = input.status === 'closed' ? input.closeReason ?? null : input.status === 'cancelled' ? 'cancelled' : null;
    await this.write(userId, analysisId, { status: input.status, entryPrice: input.entryPrice ?? null, closeReason }, previous, now, plan);

    const event =
      input.status === 'pending_order'
        ? 'trade_marked_pending'
        : input.status === 'in_trade'
          ? 'trade_marked_open'
          : 'trade_closed';
    void trackUserActivity(this.prisma, userId, event, {
      analysisId,
      symbol: plan.symbol,
      direction: plan.direction,
      ...(event === 'trade_closed' ? { close_reason: closeReason } : {}),
      ...(input.status === 'in_trade' ? { has_entry_price: input.entryPrice != null } : {}),
    });
    return this.view(userId, analysisId);
  }

  /**
   * Resultado marcado pelo My Trades/diario, ou entrada registrada num WATCH
   * (`entryPrice` = o preco que a pessoa digitou): o estado acompanha, sem
   * gravar o resultado de volta.
   */
  async syncFromVerdict(userId: string, analysisId: string, verdict: string | null, entryPrice?: number): Promise<void> {
    if (!this.ready) return;
    try {
      const previous = await this.readState(analysisId);
      const next = stateForVerdict(verdict);
      if (!previous && next.status === 'suggested') return;
      if (previous?.status === next.status && previous.closeReason === next.closeReason) {
        // Mesmo estado, preco de entrada corrigido.
        if (entryPrice === undefined || previous.entryPrice === entryPrice) return;
        if (next.status === 'in_trade') {
          await this.write(userId, analysisId, { ...next, entryPrice }, previous, new Date(), undefined, { syncVerdict: false });
        } else {
          await this.prisma.$executeRawUnsafe(
            'UPDATE "tickrify"."TradeState" SET "entryPrice" = $3, "updatedAt" = NOW() WHERE "analysisId" = $1 AND "userId" = $2',
            analysisId,
            userId,
            entryPrice,
          );
        }
        return;
      }
      const plan = previous ? undefined : await this.plan(userId, analysisId).catch(() => undefined);
      if (!previous && !plan) return;
      await this.write(userId, analysisId, { ...next, ...(entryPrice !== undefined ? { entryPrice } : {}) }, previous, new Date(), plan, { syncVerdict: false });
    } catch (error) {
      this.logger.warn(`[trades] Estado nao sincronizado com o resultado: ${error instanceof Error ? error.message : error}`);
    }
  }

  async view(userId: string, analysisId: string): Promise<TradeView> {
    this.assertReady();
    const plan = await this.plan(userId, analysisId);
    let state = await this.readState(analysisId);
    if (state) state = await this.expireIfStale(userId, state);
    // Indice so tem alerta com o offset que a analise gravou (setup-alerts.service.ts).
    const alertSymbol = state?.symbol ?? plan.symbol;
    const offset = priceSymbolOf(alertSymbol)?.source === 'index' ? await analysisPriceOffset(this.prisma, analysisId).catch(() => null) : null;
    const checks = await this.prisma.$queryRawUnsafe<Array<{ id: string; createdAt: Date; currentPrice: number | null; result: ManagementResult | null }>>(
      `SELECT "id", "createdAt", "currentPrice", "result" FROM "tickrify"."TradeCheck"
        WHERE "analysisId" = $1 AND "userId" = $2 ORDER BY "createdAt" DESC LIMIT 20`,
      analysisId,
      userId,
    );
    return {
      analysisId,
      status: state?.status ?? 'suggested',
      direction: plan.direction,
      symbol: plan.symbol,
      timeframe: plan.timeframe,
      entryPrice: state?.entryPrice ?? null,
      plannedEntry: plan.entry,
      stopLoss: plan.stopLoss,
      target: plan.takeProfit1,
      closeReason: state?.closeReason ?? null,
      timeline: state?.timeline ?? [],
      // JSON null reserves a check in flight; never expose it as an AI result.
      checks: checks.filter((c): c is typeof c & { result: ManagementResult } => c.result !== null).map((c) => ({
        id: c.id,
        createdAt: new Date(c.createdAt).toISOString(),
        currentPrice: num(c.currentPrice),
        result: c.result,
      })),
      checksLeft: Math.max(0, TRADE_RULES.maxChecksPerTrade - checks.length),
      analysisCreatedAt: plan.createdAt.toISOString(),
      alerts: await tradeAlertsOf(this.prisma, userId, analysisId).catch(() => []),
      alertsAvailable: alertPriceOf(alertSymbol, offset) !== null,
    };
  }

  /** "Seu espelho" do painel: so as operacoes fechadas da pessoa (calculo em trade-mirror.ts). */
  async mirror(userId: string): Promise<TradeMirror> {
    try {
      return computeTradeMirror(userId, await this.prisma.$queryRaw<MirrorRow[]>(mirrorRowsQuery(userId)));
    } catch (error) {
      this.logger.warn(`[trades] Espelho indisponivel: ${error instanceof Error ? error.message : error}`);
      throw tradeError('mirror_unavailable', 'Your mirror is temporarily unavailable.', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  /** "Seu mes no Tickrify": o mes fechado anterior (UTC), so da pessoa (calculo em monthly-recap.ts). */
  async recap(userId: string, now = new Date()): Promise<{ recap: MonthlyRecap | null }> {
    const month = recapMonth(now);
    try {
      const rows = await this.prisma.$queryRaw<RecapRow[]>(recapRowsQuery(userId, month));
      if (rows.length === 0) return { recap: null };
      const [setups] = await this.prisma.$queryRaw<Array<{ n: number }>>(recapSetupsQuery(userId, month));
      return { recap: computeMonthlyRecap(userId, month.key, rows, Number(setups?.n ?? 0)) };
    } catch (error) {
      this.logger.warn(`[trades] Recap indisponivel: ${error instanceof Error ? error.message : error}`);
      throw tradeError('recap_unavailable', 'Your monthly recap is temporarily unavailable.', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  /**
   * Operacoes pendentes ou abertas dentro da janela, para a pergunta de follow-up.
   * A janela conta de quando ABRIU, nao da ultima gravacao: o backfill de 01/12
   * regravou entradas antigas de WATCH e elas voltaram a perguntar.
   */
  async listOpen(userId: string): Promise<OpenTradeSummary[]> {
    if (!this.ready) return [];
    const rows = await this.prisma.$queryRawUnsafe<Array<StateRow & { updatedAt: Date; since: Date }>>(
      `SELECT "analysisId", "status", "direction", "symbol", "timeframe", "entryPrice", "plannedEntry", "stopLoss",
              "target", "pendingAt", "closeReason", "timeline", "updatedAt",
              COALESCE("openedAt", "pendingAt", "createdAt") AS "since"
         FROM "tickrify"."TradeState"
        WHERE "userId" = $1 AND "status" IN ('pending_order', 'in_trade')
          AND COALESCE("openedAt", "pendingAt", "createdAt") > NOW() - ($2 || ' days')::interval
        ORDER BY COALESCE("openedAt", "pendingAt", "createdAt") DESC LIMIT 20`,
      userId,
      String(TRADE_RULES.followUpWindowDays),
    );
    const out = [];
    for (const raw of rows) {
      const state = await this.expireIfStale(userId, {
        ...raw,
        pendingAt: raw.pendingAt ? new Date(raw.pendingAt) : null,
        timeline: Array.isArray(raw.timeline) ? raw.timeline : [],
      });
      if (!isOpenStatus(state.status)) continue;
      out.push({
        analysisId: state.analysisId,
        status: state.status,
        symbol: state.symbol,
        timeframe: state.timeframe,
        direction: state.direction,
        since: new Date(raw.since).toISOString(),
        updatedAt: new Date(raw.updatedAt).toISOString(),
      });
    }
    return out;
  }

  /** Analises concluidas da pessoa nas ultimas 2h (so o que a pergunta precisa). */
  private async listRecent(userId: string, now = Date.now()): Promise<RecentAnalysisSummary[]> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string; createdAt: Date; symbol: string | null; timeframe: string | null; signalState: string | null }>>(
      `SELECT "id", "createdAt",
              COALESCE("result"->'analysis'->>'symbol', "result"->>'symbol') AS "symbol",
              COALESCE("result"->'analysis'->>'timeframe', "result"->>'timeframe') AS "timeframe",
              "result"->>'signalState' AS "signalState"
         FROM "tickrify"."Analysis"
        WHERE "userId" = $1 AND "status" = 'completed' AND "isDemo" = false AND "createdAt" > $2
        ORDER BY "createdAt" DESC LIMIT 20`,
      userId,
      new Date(now - RECENT_ANALYSIS_MS),
    );
    return rows.flatMap((r) =>
      r.symbol
        ? [{ analysisId: r.id, symbol: normalizeSymbol(r.symbol), timeframe: r.timeframe, createdAt: new Date(r.createdAt).toISOString(), signalState: r.signalState }]
        : [],
    );
  }

  /**
   * Grafico novo chegando: o ativo (a dica que a pessoa escolheu ou uma leitura
   * barata, sem cota, com teto de 8 s) e o que existe do MESMO ativo: operacoes
   * abertas e a analise mais nova das ultimas 2h. Sem nenhuma das duas, nem le
   * a imagem. Quem decide e o trader (a tela pergunta).
   */
  async matchOpen(userId: string, imageFile?: UploadedFile, base64Image?: string, hintSymbol?: string) {
    const [open, recent] = await Promise.all([this.listOpen(userId), this.listRecent(userId).catch(() => [])]);
    const empty = { symbol: null, matches: [] as OpenTradeSummary[], recent: [] as RecentAnalysisSummary[] };
    if (open.length === 0 && recent.length === 0) return empty;
    let symbol = hintSymbol ? normalizeSymbol(hintSymbol) : null;
    if (!symbol) {
      const prepared = this.prepare(imageFile, base64Image);
      let timer: NodeJS.Timeout | undefined;
      const read = await Promise.race([
        this.adapter.readChartSymbol(prepared.dataUrl).catch(() => null),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), MATCH_READ_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
      symbol = read ? normalizeSymbol(read) : null;
    }
    if (!symbol) return empty;
    const same = (s: string | null) => sameAsset(s, symbol);
    return { symbol, matches: open.filter((t) => same(t.symbol)), recent: recent.filter((r) => same(r.symbol)).slice(0, 1) };
  }

  private prepare(imageFile?: UploadedFile, base64Image?: string) {
    try {
      return prepareIncomingImage(imageFile, base64Image);
    } catch (error) {
      throw new BadRequestException(imageErrorResponse(error));
    }
  }

  /**
   * Checagem de gerenciamento. `paidAccess` vem do controller; quem nao assina
   * gasta da cota gratis (TRADE_RULES.managementCheckCost analises).
   */
  async check(
    userId: string,
    analysisId: string,
    input: { imageFile?: UploadedFile; base64Image?: string; currentPrice?: number | null; language?: string | null },
    paidAccess: boolean,
    blockedError: (quota: Awaited<ReturnType<typeof getFreeQuota>>) => HttpException,
  ): Promise<{ result: ManagementResult; view: TradeView }> {
    this.assertReady();
    const checkId = randomUUID();
    await admitTradeCheck(this.prisma, { id: checkId, userId,
      instance: `${process.env.RENDER_INSTANCE_ID || 'local'}:${process.pid}`, startedAt: new Date().toISOString() });
    try {
      return await this.checkAdmitted(userId, analysisId, input, paidAccess, blockedError, checkId);
    } finally {
      try { await finishTradeCheck(this.prisma, checkId); }
      catch { this.logger.error(`[trades] Check ticket ${checkId} could not be cleared; drain/recovery required.`); }
    }
  }

  private async checkAdmitted(
    userId: string,
    analysisId: string,
    input: { imageFile?: UploadedFile; base64Image?: string; currentPrice?: number | null; language?: string | null },
    paidAccess: boolean,
    blockedError: (quota: Awaited<ReturnType<typeof getFreeQuota>>) => HttpException,
    checkId: string,
  ): Promise<{ result: ManagementResult; view: TradeView }> {
    const plan = await this.plan(userId, analysisId);
    const state = await this.readState(analysisId).then((s) => (s ? this.expireIfStale(userId, s) : null));
    if (!state || !isOpenStatus(state.status)) {
      throw tradeError('trade_not_open', 'Mark the trade as pending or open before checking it.');
    }
    const used = await this.prisma.$queryRawUnsafe<Array<{ n: bigint | number }>>(
      'SELECT COUNT(*) AS n FROM "tickrify"."TradeCheck" WHERE "analysisId" = $1',
      analysisId,
    );
    if (Number(used[0]?.n ?? 0) >= TRADE_RULES.maxChecksPerTrade) {
      throw tradeError('trade_check_limit', `This trade already has ${TRADE_RULES.maxChecksPerTrade} checks.`, HttpStatus.TOO_MANY_REQUESTS, { count: TRADE_RULES.maxChecksPerTrade });
    }
    const cost = TRADE_RULES.managementCheckCost;
    if (paidAccess) {
      if ((await this.ticks.getBalance(userId)) < cost) {
        throw tradeError('INSUFFICIENT_TICKS', 'Not enough ticks for a trade check.', HttpStatus.PAYMENT_REQUIRED);
      }
    } else {
      const quota = await getFreeQuota(this.prisma, userId);
      if (quota.exhausted) throw blockedError(quota);
    }

    const prepared = this.prepare(input.imageFile, input.base64Image);
    const imageUrl = await this.upload(userId, prepared);
    const currentPrice = num(input.currentPrice ?? null);

    let result: ManagementResult;
    try {
      // Also compensate if the reservation committed but its acknowledgement
      // was lost: in that case no model request has started yet.
      await this.reserveCheck(userId, analysisId, checkId, paidAccess, imageUrl, currentPrice, blockedError);
      result = await this.adapter.manageTrade(imageUrl, {
        direction: plan.direction,
        status: state.status as 'pending_order' | 'in_trade',
        symbol: plan.symbol,
        timeframe: plan.timeframe,
        plannedEntry: plan.entry,
        entryType: plan.entryType,
        stopLoss: plan.stopLoss,
        takeProfit1: plan.takeProfit1,
        takeProfit2: plan.takeProfit2,
        invalidationLevel: plan.invalidationLevel,
        thesis: plan.thesis,
        entryPrice: state.entryPrice,
        hoursSinceAnalysis: (Date.now() - plan.createdAt.getTime()) / 3_600_000,
        currentPrice,
        language: input.language || 'en',
      });
      const saved = await this.prisma.$executeRawUnsafe(
        `UPDATE "tickrify"."TradeCheck" SET "result" = $3::jsonb
          WHERE "id" = $1 AND "userId" = $2 AND "result" = 'null'::jsonb`,
        checkId,
        userId,
        JSON.stringify(result),
      );
      if (saved !== 1) throw tradeError('trade_check_unavailable', 'Trade check could not be saved.', HttpStatus.SERVICE_UNAVAILABLE);
    } catch (error) {
      try {
        await this.releaseCheck(userId, checkId);
      } catch {
        // Keep the reservation if compensation cannot commit. Never grant
        // another AI call or credit based on an unconfirmed refund.
        this.logger.error(`[trades] Could not release check ${checkId}; reconciliation required.`);
      }
      throw error;
    }
    void trackUserActivity(this.prisma, userId, 'trade_management_requested', {
      analysisId,
      situation: result.situation,
      action: result.action,
      status: state.status,
      decided_by_price: result.decidedByPrice,
      needs_current_price: result.needsCurrentPrice,
      paid: paidAccess,
    });
    return { result, view: await this.view(userId, analysisId) };
  }

  private async reserveCheck(
    userId: string,
    analysisId: string,
    checkId: string,
    paidAccess: boolean,
    imageUrl: string,
    currentPrice: number | null,
    blockedError: (quota: Awaited<ReturnType<typeof getFreeQuota>>) => HttpException,
  ): Promise<void> {
    // Share Serializable isolation with normal free-analysis reservations:
    // both endpoints must see the other's in-flight use of the same quota.
    // No upload or model request runs inside this short transaction.
    for (let attempt = 0; ; attempt++) {
      try {
        await this.prisma.$transaction(async (tx) => {
          const used = await tx.$queryRawUnsafe<Array<{ n: bigint | number }>>(
            'SELECT COUNT(*) AS n FROM "tickrify"."TradeCheck" WHERE "analysisId" = $1',
            analysisId,
          );
          if (Number(used[0]?.n ?? 0) >= TRADE_RULES.maxChecksPerTrade) {
            throw tradeError('trade_check_limit', `This trade already has ${TRADE_RULES.maxChecksPerTrade} checks.`, HttpStatus.TOO_MANY_REQUESTS, { count: TRADE_RULES.maxChecksPerTrade });
          }
          const cost = TRADE_RULES.managementCheckCost;
          if (paidAccess) {
            const balance = await tx.userTicks.findUnique({ where: { userId }, select: { balance: true } });
            if ((balance?.balance ?? 0) < cost) {
              throw tradeError('INSUFFICIENT_TICKS', 'Not enough ticks for a trade check.', HttpStatus.PAYMENT_REQUIRED);
            }
            await this.ticks.debitTicks(userId, cost, 'Checagem de operacao', { analysisId, kind: 'trade_check', tradeCheckId: checkId }, tx);
          } else {
            const quota = await getFreeQuota(tx, userId);
            if (quota.exhausted) throw blockedError(quota);
          }
          // Reuse the existing JSONB column: JSON null means pending. This
          // consumes quota before AI without adding a schema or migration.
          await tx.$executeRawUnsafe(
            `INSERT INTO "tickrify"."TradeCheck" ("id", "analysisId", "userId", "isFree", "cost", "imageUrl", "currentPrice", "result")
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'null'::jsonb)`,
            checkId, analysisId, userId, !paidAccess, cost,
            imageUrl.startsWith('data:') ? null : imageUrl, currentPrice,
          );
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        return;
      } catch (error) {
        // Raw writes expose PostgreSQL serialization failures as P2010/40001;
        // model writes expose P2034. Both mean the transaction was aborted.
        const conflict = error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' || (error.code === 'P2010' && error.meta?.code === '40001'));
        if (!conflict) throw error;
        // Retry only transactions known to have rolled back, never AI calls.
        if (attempt >= 4) throw tradeError('trade_check_busy', 'Please try the trade check again.', HttpStatus.SERVICE_UNAVAILABLE);
      }
    }
  }

  private async releaseCheck(userId: string, checkId: string): Promise<void> {
    await releasePendingTradeCheck(this.prisma, userId, checkId);
  }

  private async upload(userId: string, prepared: ReturnType<typeof prepareIncomingImage>): Promise<string> {
    const storage = new ImageStorageClient();
    if (!storage.isConfigured()) return prepared.dataUrl;
    try {
      return await storage.uploadBuffer({
        buffer: prepared.buffer,
        mimeType: prepared.mimeType,
        extension: prepared.extension,
        pathPrefix: `analyses/${userId}/trade-checks`,
      });
    } catch (error) {
      if (isProductionRuntime()) throw error;
      return prepared.dataUrl;
    }
  }
}

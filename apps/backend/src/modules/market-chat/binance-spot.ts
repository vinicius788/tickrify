/**
 * Velas spot da Binance para o Market chat. So `data-api.binance.vision` (dados de
 * mercado publicos, sem bloqueio por regiao; api.binance.com recusa IP dos EUA).
 * Cache em memoria por ativo e tempo grafico (45 s), teto de 5 s por pedido e uma
 * nova tentativa. Pedidos iguais em andamento sao compartilhados.
 * Teste no servidor depois do deploy: `node apps/backend/scripts/check-binance-spot.js`.
 */
import type { Bar, ChatSymbol, ChatTimeframe } from './market-read';

export const BINANCE_SPOT = {
  host: 'https://data-api.binance.vision',
  cacheMs: 45_000,
  timeoutMs: 5_000,
  attempts: 2,
  limit: 500,
} as const;

type FetchFn = typeof fetch;
type Entry = { at: number; bars: Bar[] };

export class BinanceSpot {
  private cache = new Map<string, Entry>();
  private inflight = new Map<string, Promise<Bar[]>>();

  constructor(
    private readonly fetchImpl: FetchFn = (...args) => fetch(...args),
    private readonly now: () => number = Date.now,
  ) {}

  async bars(symbol: ChatSymbol, tf: ChatTimeframe, limit: number = BINANCE_SPOT.limit): Promise<Bar[]> {
    const key = `${symbol}:${tf}:${limit}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < BINANCE_SPOT.cacheMs) return hit.bars;
    const running = this.inflight.get(key);
    if (running) return running;
    const job = this.load(symbol, tf, limit)
      .then((bars) => {
        this.cache.set(key, { at: this.now(), bars });
        return bars;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    return job;
  }

  private async load(symbol: ChatSymbol, tf: ChatTimeframe, limit: number): Promise<Bar[]> {
    const url = `${BINANCE_SPOT.host}/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`;
    let lastError = 'unknown';
    for (let attempt = 0; attempt < BINANCE_SPOT.attempts; attempt++) {
      try {
        const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(BINANCE_SPOT.timeoutMs) });
        if (!res.ok) {
          lastError = `http_${res.status}`;
          continue;
        }
        const rows = (await res.json()) as unknown;
        const bars = parseKlines(rows);
        if (bars.length) return bars;
        lastError = 'empty';
      } catch (err) {
        lastError = (err as Error)?.name === 'TimeoutError' ? 'timeout' : 'network';
      }
    }
    throw new Error(`binance_${lastError}`);
  }
}

export function parseKlines(rows: unknown): Bar[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r): Bar | null => {
      if (!Array.isArray(r)) return null;
      const bar: Bar = [Number(r[0]), Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4])];
      return bar.every((v) => Number.isFinite(v)) ? bar : null;
    })
    .filter((b): b is Bar => b !== null)
    .sort((a, b) => a[0] - b[0]);
}

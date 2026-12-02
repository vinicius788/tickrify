import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { LOCALES } from '@/lib/i18n';
import { track } from '@/lib/analytics';
import { useAPIClient } from '@/lib/api';
import CandleChart, { type CandleChartHandle } from './CandleChart';

/**
 * "Analisar pelo grafico" (02/12/2026, beta). Outra forma de COMECAR a analise:
 * a pessoa escolhe o ativo e o tempo, ve as velas reais e toca em analisar. A
 * tela tira a foto do grafico (CandleChart.capture) e entrega pelo envio de
 * sempre, com ativo e tempo como dica e `origin=chart`. Motor e resultado sao os
 * mesmos do print. So cripto: as velas de forex e metais vem do Twelve Data,
 * cuja licenca gratis nao deixa mostrar preco ao cliente.
 */
export const CHART_TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h'] as const;
export type ChartTimeframe = (typeof CHART_TIMEFRAMES)[number];
const SUGGESTED = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'DOGEUSDT'];

/** "btc 15m", "ETH/USDT 1h", "sol" -> ativo e tempo; null = nao deu para entender. */
export function parseChartQuery(text: string): { symbol: string; timeframe: ChartTimeframe | null } | null {
  // Aceita "btc 15m", "BTC 15M", "btc m15", "eth 1h", "eth H1", "sol 15 min", "btc 4 horas".
  // "M" maiusculo e minuto aqui (mes nao existe no grafico).
  const m = String(text || '').trim().match(/^([A-Za-z0-9]{2,12}(?:[/-][A-Za-z]{3,4})?)(?:\s+(?:(\d{1,2})\s*(m|mins?|minutos?|h|hrs?|horas?)|(m|h)(\d{1,2})))?$/i);
  if (!m) return null;
  let symbol = m[1].toUpperCase().replace(/[/-]/g, '');
  if (!/(USDT|USDC|USD)$/.test(symbol)) symbol = `${symbol}USDT`;
  else if (/USD$/.test(symbol)) symbol = symbol.replace(/USD$/, 'USDT');
  const num = m[2] ?? m[5];
  const unit = (m[3] ?? m[4] ?? '').toLowerCase();
  const tf = num ? `${Number(num)}${unit.startsWith('h') ? 'h' : 'm'}` : null;
  const timeframe = tf && (CHART_TIMEFRAMES as readonly string[]).includes(tf) ? (tf as ChartTimeframe) : null;
  return { symbol, timeframe };
}

const asset = (symbol: string) => symbol.replace(/USDT$/, '');

export default function ChartAnalysis({
  onAnalyze,
  disabled = false,
}: {
  onAnalyze: (input: { file: File; previewUrl: string; symbol: string; timeframe: ChartTimeframe }) => void;
  disabled?: boolean;
}) {
  const { t, language } = useLanguage();
  const c = t.chartAnalysis;
  const api = useAPIClient();
  const chartRef = useRef<CandleChartHandle>(null);
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [timeframe, setTimeframe] = useState<ChartTimeframe>('15m');
  const [query, setQuery] = useState('');
  const [badQuery, setBadQuery] = useState(false);
  const [busy, setBusy] = useState(false);

  const candles = useQuery({
    queryKey: ['chart-candles', symbol, timeframe],
    queryFn: () => api.getChartCandles(symbol, timeframe),
    refetchInterval: 60_000,
    retry: false,
  });
  const promo = useQuery({ queryKey: ['chart-promo'], queryFn: () => api.getChartPromo(), retry: false, staleTime: 30_000 });

  const pick = (next: string, tf: ChartTimeframe | null = null) => {
    setSymbol(next);
    if (tf) setTimeframe(tf);
    track('chart_opened', { symbol: next, timeframe: tf ?? timeframe });
  };
  const submitQuery = () => {
    const parsed = parseChartQuery(query);
    setBadQuery(!parsed);
    if (!parsed) return;
    pick(parsed.symbol, parsed.timeframe);
    setQuery('');
  };
  const analyze = async () => {
    if (!chartRef.current || busy || disabled) return;
    setBusy(true);
    try {
      const blob = await chartRef.current.capture();
      if (!blob) return;
      const file = new File([blob], `tickrify-${symbol}-${timeframe}.png`, { type: 'image/png' });
      const previewUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(blob);
      });
      track('chart_analysis_started', { symbol, timeframe, credit: Boolean(promo.data?.active && promo.data.left > 0) });
      onAnalyze({ file, previewUrl, symbol, timeframe });
    } finally {
      setBusy(false);
    }
  };

  const errorCode = (candles.error as { code?: string } | null)?.code;
  const until = promo.data ? new Date(promo.data.until).toLocaleDateString(LOCALES[language], { day: 'numeric', month: 'short' }) : '';

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5" data-testid="chart-analysis">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <p className="text-base font-semibold text-[var(--text-primary)]">{c.title}</p>
          <span className="rounded-full border border-[var(--border-default)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">{c.beta}</span>
        </div>
        <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{c.note}</p>
      </div>

      <div className="flex flex-col gap-2">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submitQuery();
          }}
        >
          <label className="sr-only" htmlFor="chart-query">{c.inputLabel}</label>
          <input
            id="chart-query"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setBadQuery(false);
            }}
            placeholder={c.inputPlaceholder}
            className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 text-base text-[var(--text-primary)]"
          />
          <button type="submit" className="h-10 shrink-0 rounded-lg border border-[var(--border-default)] px-4 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--fill-2)]">
            {c.go}
          </button>
        </form>
        {badQuery ? (
          <p data-testid="chart-query-invalid" className="text-xs text-[var(--signal-sell)]">{c.queryInvalid}</p>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          {SUGGESTED.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={s === symbol}
              onClick={() => pick(s)}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${s === symbol ? 'border-[var(--text-primary)] text-[var(--text-primary)]' : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'}`}
            >
              {asset(s)}
            </button>
          ))}
        </div>
        <div className="flex gap-1" role="group" aria-label={c.timeframeLabel}>
          {CHART_TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              aria-pressed={tf === timeframe}
              onClick={() => {
                setTimeframe(tf);
                track('chart_opened', { symbol, timeframe: tf });
              }}
              className={`h-8 flex-1 rounded-lg text-xs font-medium tabular-nums ${tf === timeframe ? 'bg-[var(--inverse-bg)] text-[var(--inverse-fg)]' : 'text-[var(--text-secondary)] hover:bg-[var(--fill-2)]'}`}
            >
              {tf}
            </button>
          ))}
        </div>
      </div>

      {candles.isLoading ? (
        <p key="loading" className="flex h-[360px] items-center justify-center gap-2 text-sm text-[var(--text-secondary)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>{c.loading}</span>
        </p>
      ) : candles.data ? (
        <div key="chart" className="flex flex-col gap-1">
          <CandleChart ref={chartRef} candles={candles.data.candles} symbol={candles.data.symbol} timeframe={timeframe} />
          <p className="text-[11px] text-[var(--text-secondary)]">{c.gesture}</p>
        </div>
      ) : (
        <p key="error" role="status" className="flex h-[200px] items-center justify-center px-4 text-center text-sm text-[var(--text-secondary)]">
          {errorCode === 'chart_asset_unsupported' ? c.cryptoOnly : c.unavailable}
        </p>
      )}

      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={() => void analyze()}
          disabled={!candles.data || busy || disabled}
          className="h-11 rounded-xl bg-[var(--inverse-bg)] text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <span key={busy ? 'busy' : 'idle'}>{busy ? c.analyzing : c.analyze}</span>
        </button>
        {promo.data?.active && promo.data.left > 0 ? (
          <p key="credits" className="text-center text-xs text-[var(--text-secondary)]">
            {c.credits.replace('{left}', String(promo.data.left)).replace('{date}', until)}
          </p>
        ) : promo.data?.active ? (
          <p key="used" className="text-center text-xs text-[var(--text-secondary)]">{c.creditsUsed}</p>
        ) : null}
        <p className="text-center text-[11px] text-[var(--text-tertiary)]">{c.source}</p>
      </div>
    </div>
  );
}

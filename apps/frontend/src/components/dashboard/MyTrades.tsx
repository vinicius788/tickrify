import { formatNumber } from '@/lib/i18n';
import { LOCALES, type Language } from '@/lib/i18n';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useUser } from '@clerk/clerk-react';
import { Calculator, Check, ChevronDown, ExternalLink, ImageOff, Maximize2, Plus, Search, Star, TrendingUp } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Link } from 'react-router-dom';
import { WatchingLink } from './WatchingPage';
import { formatSetupDay } from '@/lib/setups';
import { plannedRr } from '@/lib/journal';
import { entrySide, getScenarioMeta, resolveSignalState, signalStateLabel, signalStateTone, type SignalStateCanonical } from '@/lib/trading-ui';
import { useAnalyses } from '@/hooks/useAnalyses';
import { asRecord } from '@/lib/utils';
import { useAPIClient } from '@/lib/api';
import type { AIAnalysisResponse } from '@/lib/api';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import EmptyState, { ErrorState, LoadingState } from '@/components/dashboard/EmptyState';
import { PositionSizingCalculator } from '@/components/dashboard/PositionSizingCalculator';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { ShareComposerButton } from '@/components/dashboard/ShareCard';
import { CopyPrice } from './CopyPrice';
import AssetMark from '@/components/dashboard/AssetMark';
import { openTradeStaleDays } from '@/lib/result-notices';
import {
  VERDICT_CFG,
  outcomeFromVerdict,
  isTradeCall,
  asLoggedTrade,
  closedTradeOf,
  resolveVerdict,
  withoutPending,
  type Verdict,
} from '@/lib/verdict';

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};

// ── Verdict (sincronizado com o backend; localStorage = fallback offline) ────
// ── Helpers ──────────────────────────────────────────────────────────────────
function fmt(v: unknown, language: Language): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  return new Intl.NumberFormat(LOCALES[language], { minimumFractionDigits: 2, maximumFractionDigits: 5 }).format(n);
}

function toLevel(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function extractLevels(a: AIAnalysisResponse) {
  const full = asRecord(a.fullResponse);
  const analysis = asRecord(full.analysis);
  // O GET /api/ai/analyses devolve os niveis NO TOPO da linha (entry, stopLoss,
  // takeProfit1/2) e nao manda fullResponse. So ler fullResponse.analysis fazia
  // as linhas reais sairem sem nenhum preco; so o DEMO os mostrava.
  const flat = a as unknown as Record<string, unknown>;
  return {
    symbol:      String(analysis.symbol || full.symbol || a.symbol || 'N/A').trim(),
    timeframe:   String(analysis.timeframe || full.timeframe || a.timeframe || '-').trim(),
    entry:       toLevel(analysis.entry ?? flat.entry),
    stopLoss:    toLevel(analysis.stopLoss ?? flat.stopLoss),
    takeProfit1: toLevel(analysis.takeProfit1 ?? flat.takeProfit1),
    takeProfit2: toLevel(analysis.takeProfit2 ?? flat.takeProfit2),
    confluence:  analysis.confluenceScore ?? null,
    factorsPresent: analysis.factorsPresent ?? null,
  };
}

type ClosedVerdict = 'TP1' | 'TP2' | 'SL';
const isClosed = (v: Verdict): v is ClosedVerdict => v === 'TP1' || v === 'TP2' || v === 'SL';

function omitKey<T>(map: Record<string, T>, key: string): Record<string, T> {
  if (!Object.prototype.hasOwnProperty.call(map, key)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

function fmtPnl(n: number, language: Language): string {
  const abs = new Intl.NumberFormat(LOCALES[language], { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(n));
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${abs}`;
}

function signedR(n: number, language: Language): string {
  const abs = formatNumber(Math.abs(n), language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${abs}R`;
}

/** Curva do R acumulado no cartao escuro (linha do modelo, sem eixo). */
function RCurve({ values }: { values: number[] }) {
  const series = [0, ...values];
  const min = Math.min(...series);
  const span = Math.max(...series) - min || 1;
  const d = series
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${((i / (series.length - 1)) * 600).toFixed(1)} ${(100 - ((v - min) / span) * 88).toFixed(1)}`)
    .join(' ');
  const last = series[series.length - 1];
  return (
    <svg viewBox="0 0 600 110" preserveAspectRatio="none" aria-hidden="true" className="relative mt-3 block h-[110px] w-full">
      <path d={d} fill="none" stroke={last < 0 ? 'var(--on-panel-sell)' : 'var(--on-panel-buy)'} strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ── Valor da operacao ────────────────────────────────────────────────────────
// Ganho ou perda, escolhido pelo trader. O lado vem pre-selecionado pelo
// resultado (TP = ganho, Stop = perda), mas pode ser trocado: TP1 que devolveu
// o resto no stop pode fechar no negativo. Digitar "-" tambem vira perda.
// Valor na moeda da conta do trader: nao ha simbolo de proposito.
interface PnlFieldProps {
  verdict: ClosedVerdict;
  saved: number | null;
  labels: {
    logTitle: string; logDesc: string; gain: string; loss: string;
    amountLabel: string; save: string; saving: string; edit: string;
  };
  onSave: (amount: number | null) => Promise<void>;
}

function PnlField({ verdict, saved, labels, onSave }: PnlFieldProps) {
  const { language } = useLanguage();
  const [editing, setEditing] = useState(saved === null);
  const [side, setSide] = useState<'gain' | 'loss'>(
    saved !== null ? (saved < 0 ? 'loss' : 'gain') : verdict === 'SL' ? 'loss' : 'gain',
  );
  const [draft, setDraft] = useState(saved !== null ? String(Math.abs(saved)) : '');
  const [busy, setBusy] = useState(false);

  const parsed = Number(draft.replace(',', '.'));
  const valid = draft.trim() !== '' && Number.isFinite(parsed);

  const handleChange = (raw: string) => {
    // "-" digitado vira o lado de perda; o numero fica sempre positivo no campo.
    if (raw.trim().startsWith('-')) {
      setSide('loss');
      setDraft(raw.trim().slice(1));
      return;
    }
    setDraft(raw);
  };

  const submit = async () => {
    if (!valid) return;
    const amount = side === 'loss' ? -Math.abs(parsed) : Math.abs(parsed);
    setBusy(true);
    try {
      await onSave(amount);
      setEditing(false);
    } catch {
      // o toast ja foi mostrado por quem chamou; o campo continua aberto
    } finally {
      setBusy(false);
    }
  };

  if (!editing && saved !== null) {
    return (
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs text-[var(--text-secondary)]">{labels.logTitle}</p>
          <p
            className="tabular-nums text-xl font-semibold"
            style={{ color: saved < 0 ? 'var(--signal-sell)' : 'var(--signal-buy)' }}
          >
            {fmtPnl(saved, language)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)]"
        >
          {labels.edit}
        </button>
      </div>
    );
  }

  const sideBtn = (value: 'gain' | 'loss') => {
    const active = side === value;
    const color = value === 'gain' ? 'var(--signal-buy)' : 'var(--signal-sell)';
    return (
      <button
        key={value}
        type="button"
        data-active={active}
        aria-pressed={active}
        onClick={() => setSide(value)}
        className="tk-verdict-btn flex-1 rounded-md border px-3 py-1.5 tabular-nums text-xs font-semibold"
        style={
          active
            ? { color, borderColor: color, background: value === 'gain' ? 'var(--signal-buy-bg)' : 'var(--signal-sell-bg)' }
            : { color: 'var(--text-secondary)', borderColor: 'var(--border-subtle)', background: 'var(--bg-overlay)' }
        }
      >
        {value === 'gain' ? `+ ${labels.gain}` : `− ${labels.loss}`}
      </button>
    );
  };

  return (
    <div className="space-y-2">
      <div>
        <p className="text-sm font-semibold text-[var(--text-primary)]">{labels.logTitle}</p>
        <p className="text-xs text-[var(--text-secondary)]">{labels.logDesc}</p>
      </div>
      <div className="flex gap-2">
        {sideBtn('gain')}
        {sideBtn('loss')}
      </div>
      <div className="flex gap-2">
        <label className="flex min-w-0 flex-1 items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 focus-within:border-[var(--signal-buy)]">
          <span
            className="tabular-nums text-base font-semibold"
            style={{ color: side === 'loss' ? 'var(--signal-sell)' : 'var(--signal-buy)' }}
          >
            {side === 'loss' ? '−' : '+'}
          </span>
          {/* 16px de proposito: abaixo disso o iPhone da zoom no campo ao digitar
              e a pagina inteira balanca. Nao voltar para text-sm. */}
          <input
            type="text"
            inputMode="decimal"
            value={draft}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
            placeholder="0.00"
            aria-label={labels.amountLabel}
            className="w-full bg-transparent px-1.5 py-1.5 tabular-nums text-base text-[var(--text-primary)] outline-none"
          />
        </label>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={!valid || busy}
          className="tk-verdict-btn min-w-[88px] shrink-0 rounded-md bg-[var(--inverse-bg)] px-4 py-1.5 text-xs font-semibold text-[var(--inverse-fg)] disabled:opacity-40"
        >
          {busy ? labels.saving : labels.save}
        </button>
      </div>
    </div>
  );
}

// ── Demo data (rotulada como demo na UI; confiancas dentro da faixa real do
// motor v7.3 — 62-78, >70 raro. Nao subir esses numeros.) ────────────────────────────────────────────────────────────────
const DEMO: AIAnalysisResponse[] = [
  { id: 'd1', status: 'completed', recommendation: 'BUY',  confidence: 68, symbol: 'XAUUSD', timeframe: '15M', createdAt: new Date(Date.now()-3600000).toISOString(), updatedAt: '', fullResponse: { recommendation:'BUY', bias:'bullish', confidence:68, reasoning:'', analysis:{ symbol:'XAUUSD', timeframe:'15M', entry:3310, stopLoss:3295, takeProfit1:3340, takeProfit2:3370, confluenceScore:83, factorsPresent:5 } } },
  { id: 'd2', status: 'completed', recommendation: 'SELL', confidence: 72, symbol: 'EURUSD', timeframe: '1H',  createdAt: new Date(Date.now()-7200000).toISOString(), updatedAt: '', fullResponse: { recommendation:'SELL', bias:'bearish', confidence:72, reasoning:'', analysis:{ symbol:'EURUSD', timeframe:'1H', entry:1.0820, stopLoss:1.0855, takeProfit1:1.0770, takeProfit2:1.0730, confluenceScore:67, factorsPresent:4 } } },
  { id: 'd3', status: 'completed', recommendation: 'BUY',  confidence: 66, symbol: 'BTCUSDT',timeframe: '4H', createdAt: new Date(Date.now()-86400000).toISOString(),updatedAt: '', fullResponse: { recommendation:'BUY',  bias:'bullish', confidence:66, reasoning:'', analysis:{ symbol:'BTCUSDT', timeframe:'4H', entry:104500, stopLoss:102000, takeProfit1:109000, takeProfit2:113000, confluenceScore:100, factorsPresent:6 } } },
];

// ── Component ────────────────────────────────────────────────────────────────
// onStartAnalysis: o DashboardPage passa o resetNewAnalysisView (mesma navegação
// por `activeView` usada no resto do painel — sem rota nova).
/**
 * Abas do Trades.dc.html (all, open, closed, favorites) e, no "More filters", os filtros
 * antigos por resultado ('pending' e os veredictos). 'favorites' mostra so as com estrela.
 */
type TradesFilter = 'all' | 'open' | 'closed' | 'pending' | 'favorites' | Verdict;

const stateOf = (a: AIAnalysisResponse): SignalStateCanonical => {
  const full = asRecord(a.fullResponse);
  const analysis = asRecord(full.analysis);
  return resolveSignalState(a.signalState ?? full.signalState, a.recommendation, analysis.entryType, analysis.alternativeScenario);
};

interface MyTradesProps {
  onStartAnalysis?: () => void;
  /** Filtro pré-aplicado ao abrir — usado pelo "ver todas" do bloco de cobrança. */
  initialFilter?: TradesFilter;
}

const isThisMonth = (iso: string, now: Date) => {
  const d = new Date(iso);
  return !Number.isNaN(d.getTime()) && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
};

const MyTrades = ({ onStartAnalysis, initialFilter }: MyTradesProps) => {
  const { user } = useUser();
  const isDemo = !user;
  // Mesmo limite do Dashboard (40) → as três telas compartilham UM único cache
  // do React Query. Assim esta aba abre na hora (reaproveita o que já foi
  // carregado) em vez de disparar uma nova busca de 100 registros no servidor.
  const { analyses, loading, failed, hasMore, loadingMore, loadMore, refetch } = useAnalyses(40);
  const { setOutcome, setFavorite, listOpenTrades } = useAPIClient();
  // Operacao aberta ha mais de 3 dias: a pergunta mora aqui, nao na analise nova (19/12/2026).
  const openTradesQuery = useQuery({ queryKey: ['trades-open'], queryFn: () => listOpenTrades(), staleTime: 60_000, retry: false });
  const staleOpenDays = useMemo(() => {
    const now = Date.now();
    const out = new Map<string, number>();
    for (const trade of openTradesQuery.data?.trades ?? []) {
      const days = openTradeStaleDays(trade.since, now);
      if (days !== null) out.set(trade.analysisId, days);
    }
    return out;
  }, [openTradesQuery.data]);
  const { t, language } = useLanguage();
  const tr = t.trades;
  const dateLocale = DATE_LOCALES[language] ?? 'en-US';
  const { toast } = useToast();
  const resultButtons: Array<{ value: ClosedVerdict; short: string; label: string }> = [
    { value: 'TP1', short: 'TP1', label: tr.tp1Hit },
    { value: 'TP2', short: 'TP2', label: tr.tp2Hit },
    { value: 'SL', short: 'Stop', label: tr.slHit },
  ];

  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [search, setSearch] = useState('');
  const [filterVerdict, setFilterVerdict] = useState<TradesFilter>(initialFilter ?? 'all');
  const [favorites, setFavorites] = useState<Record<string, boolean>>({});
  // Valor da operacao alterado nesta tela (sobrepoe o que veio do banco ate o refetch).
  const [pnls, setPnls] = useState<Record<string, number | null>>({});
  const [calcOpen, setCalcOpen] = useState<Record<string, boolean>>({});
  // Linha aberta: "Mark result" (ou o titulo da linha) mostra tudo o que a linha antiga mostrava.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [viewer, setViewer] = useState<{ url: string; title: string } | null>(null);

  const getPnl = (a: AIAnalysisResponse): number | null => {
    if (Object.prototype.hasOwnProperty.call(pnls, a.id)) return pnls[a.id];
    const n = Number(a.pnlAmount);
    return a.pnlAmount !== null && a.pnlAmount !== undefined && Number.isFinite(n) ? n : null;
  };

  // So operacoes (10/11/2026): WATCH e NO_TRADE moram na aba Watching, nunca entre os trades.
  const rows = (isDemo ? DEMO : analyses.map(asLoggedTrade)).filter((a) => a.status === 'completed' && isTradeCall(a.recommendation, stateOf(a)));

  // Verdict efetivo — mesma função usada pelo Dashboard (lib/verdict.ts).
  const getVerdict = (a: AIAnalysisResponse): Verdict => isTradeCall(a.recommendation, stateOf(a)) ? resolveVerdict(a, verdicts) : null;

  // Estrela alterada nesta tela vale ate o refetch confirmar; depois, a do banco.
  const getFavorite = (a: AIAnalysisResponse): boolean => {
    if (Object.prototype.hasOwnProperty.call(favorites, a.id)) {
      return favorites[a.id];
    }
    return (a as unknown as Record<string, unknown>).isFavorite === true;
  };

  const filtered = useMemo(() => {
    const query = search.trim().toUpperCase();
    return rows.filter((a) => {
      const { symbol } = extractLevels(a);
      if (query && !symbol.toUpperCase().includes(query)) return false;
      if (filterVerdict === 'favorites') return getFavorite(a);
      const v = getVerdict(a);
      if (filterVerdict === 'all') return true;
      if (filterVerdict === 'open') return v === null || v === 'OPEN';
      if (filterVerdict === 'closed') return isClosed(v);
      if (filterVerdict === 'pending') return v === null;
      return v === filterVerdict;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, verdicts, favorites, search, filterVerdict]);

  // Resumo de performance (a partir das análises carregadas).
  const perf = useMemo(() => {
    const now = new Date();
    let wins = 0, losses = 0, open = 0, pending = 0, rrSum = 0, rrCount = 0, monthPnlSum = 0, monthPnlCount = 0;
    // Curva de R das fechadas do mes (mesma regra do Inicio): Stop = -1R, alvo = R planejado.
    const steps: Array<{ at: number; r: number }> = [];
    for (const a of rows) {
      if (!isTradeCall(a.recommendation, stateOf(a))) continue;
      const v = getVerdict(a);
      const inMonth = isThisMonth(a.createdAt, now);
      const pnl = isClosed(v) ? getPnl(a) : null;
      if (pnl !== null && inMonth) { monthPnlSum += pnl; monthPnlCount += 1; }
      const at = new Date(a.createdAt).getTime();
      const stepR = v === 'SL' ? -1 : v === 'TP1' || v === 'TP2' ? plannedRr(a, v) : null;
      if (stepR !== null && inMonth && !Number.isNaN(at)) steps.push({ at, r: stepR });
      if (v === 'TP1' || v === 'TP2') wins += 1;
      else if (v === 'SL') losses += 1;
      else if (v === 'OPEN') open += 1;
      // Aguardar (WAIT/HOLD) nao e operacao: nunca fica "pendente" de resultado.
      // Entrada nao atingida tambem nao: nao houve trade, nao entra em nada.
      else if (v === null) pending += 1;
      const rr = Number((a as unknown as Record<string, unknown>).riskRewardTp2 ?? (a as unknown as Record<string, unknown>).riskRewardTp1);
      if (Number.isFinite(rr) && rr > 0) { rrSum += rr; rrCount += 1; }
    }
    const decided = wins + losses;
    steps.sort((x, y) => x.at - y.at);
    let run = 0;
    const curve = steps.map((st) => (run += st.r));
    return {
      wins, losses, open, pending,
      monthR: run,
      monthClosed: steps.length,
      curve,
      // Valor so se a pessoa marcou valor em trade fechado do mes; nunca inventado.
      monthPnl: monthPnlCount > 0 ? Math.round(monthPnlSum * 100) / 100 : null,
      winRate: decided > 0 ? Math.round((wins / decided) * 1000) / 10 : null,
      avgRr: rrCount > 0 ? Math.round((rrSum / rrCount) * 100) / 100 : null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, verdicts, pnls]);

  // Fechadas da conta para o composer do topo (o mesmo do resultado e do Diario).
  const closedTrades = useMemo(() => (isDemo ? [] : rows
    .map((a) => closedTradeOf(a, { verdict: getVerdict(a), pnlAmount: getPnl(a) }))
    .filter((trade): trade is NonNullable<typeof trade> => trade !== null)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  [rows, verdicts, pnls, isDemo]);

  // O backend grava resultado E valor juntos (o UPDATE sobrescreve os dois), entao
  // toda escrita leva o par. Trocar o resultado preserva o valor ja informado;
  // voltar para aberto/pendente o apaga, porque trade sem fechamento nao tem P&L.
  const handleVerdict = (a: AIAnalysisResponse, v: Verdict) => {
    const nextPnl = isClosed(v) ? getPnl(a) : null;
    setVerdicts((prev) => ({ ...prev, [a.id]: v }));
    setPnls((prev) => ({ ...prev, [a.id]: nextPnl }));
    if (isDemo) return;
    // Servidor e a fonte da verdade (lib/verdict.ts): confirmada a gravacao e
    // relida a lista, a marcacao otimista sai; se ele recusar, a tela desfaz.
    const settle = () => {
      setVerdicts((prev) => withoutPending(prev, a.id));
      setPnls((prev) => omitKey(prev, a.id));
    };
    void setOutcome(a.id, { outcome: outcomeFromVerdict(v), pnlAmount: nextPnl })
      .then(() => refetch())
      .then(settle)
      .catch(() => {
        settle();
        toast({ title: tr.resultSaveFailed, variant: 'destructive' });
      });
  };

  const handleSavePnl = async (a: AIAnalysisResponse, amount: number | null) => {
    const v = getVerdict(a);
    if (!isDemo) {
      try {
        await setOutcome(a.id, { outcome: outcomeFromVerdict(v), pnlAmount: amount });
      } catch (err) {
        toast({ title: tr.saveFailed, variant: 'destructive' });
        throw err;
      }
      // So devolve depois da lista relida: o campo fecha ja mostrando o valor
      // que o servidor gravou.
      await refetch();
      setPnls((prev) => omitKey(prev, a.id));
      return;
    }
    setPnls((prev) => ({ ...prev, [a.id]: amount }));
  };

  // ── Favoritos: estrela no card + filtro "Favoritas" (substituiu a aba
  // Watchlist em 24/09/2026). Otimista, com rollback se o backend falhar.
  const handleFavorite = (a: AIAnalysisResponse) => {
    if (isDemo) return;
    const next = !getFavorite(a);
    setFavorites((prev) => ({ ...prev, [a.id]: next }));
    void setFavorite(a.id, next)
      .then(() => {
        // Invalida o cache da lista para o filtro de favoritas e o painel refletirem na hora.
        refetch();
      })
      .catch(() => {
        // Rollback silencioso: backend indisponível, volta o estado anterior.
        setFavorites((prev) => ({ ...prev, [a.id]: !next }));
      });
  };

  const tabs: Array<{ value: TradesFilter; label: string }> = [
    { value: 'all', label: tr.tabAll },
    { value: 'open', label: tr.open },
    { value: 'closed', label: tr.tabClosed },
    { value: 'favorites', label: tr.favorites },
  ];
  // Filtros antigos por resultado: no "More filters" (nunca somem).
  const moreFilters: Array<{ value: TradesFilter; label: string }> = [
    { value: 'pending', label: tr.pending },
    { value: 'TP1', label: tr.tp1Hit },
    { value: 'TP2', label: tr.tp2Hit },
    { value: 'SL', label: tr.slHit },
    { value: 'OPEN', label: tr.markOpen },
    { value: 'NO_FILL', label: tr.noFill },
  ];
  const inMore = moreFilters.some((f) => f.value === filterVerdict);
  const tile = 'rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5';
  const tileValue = 'mt-1.5 tabular-nums text-[28px] font-bold leading-none tracking-[-0.05em] text-[var(--text-primary)]';
  const tileSub = 'mt-1.5 tabular-nums text-[11px] text-[var(--text-faint)]';
  const statusLabel = (v: Verdict) =>
    v === 'TP1' ? tr.tp1Hit : v === 'TP2' ? tr.tp2Hit : v === 'SL' ? tr.slHit : v === 'OPEN' ? tr.open : v === 'NO_FILL' ? tr.noFill : tr.pending;
  const statusDot = (v: Verdict) =>
    v === 'TP1' || v === 'TP2' ? 'var(--signal-buy)' : v === 'SL' ? 'var(--signal-sell)' : 'var(--text-faint)';
  const fmtR = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatNumber(Math.abs(n), language, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })}R`;
  const squareBtn = 'grid h-9 w-9 shrink-0 place-items-center rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]';
  const latestClosed = closedTrades[0] ?? null;

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto min-w-0">
          <p className="text-[13px] text-[var(--text-secondary)]">
            <span key={isDemo ? 'demo' : `n-${filtered.length}`}>{isDemo ? tr.demoData : `${filtered.length} ${tr.found}`}</span>
          </p>
          <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">{tr.title}</h1>
        </div>
        {!isDemo && <WatchingLink />}
        {onStartAnalysis ? (
          <button
            type="button"
            onClick={() => onStartAnalysis()}
            className="hidden items-center gap-2 rounded-xl bg-[var(--inverse-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 md:inline-flex"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{t.nav.newAnalysis}</span>
          </button>
        ) : null}
      </div>

      {/* ── Topo do Trades.dc.html: o mes no cartao escuro e, ao lado, abertas, fechadas e hit rate ── */}
      {rows.length > 0 && (
        <div className="mt-4 flex flex-col gap-2.5 lg:flex-row">
          <div data-testid="trades-month" className="relative min-w-0 overflow-hidden rounded-[22px] bg-[var(--panel-bg)] p-5 text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-ring)] lg:flex-[2_1_420px]">
            <div className="flex items-start justify-between gap-3">
              {/* Com valor marcado no mes: dinheiro. Sem valor: o R planejado das fechadas do mes. */}
              <p className="text-xs text-[var(--panel-muted)]">
                <span key={perf.monthPnl !== null ? 'pnl' : 'r'}>{perf.monthPnl !== null ? tr.monthLogged : tr.monthR}</span>
              </p>
              {latestClosed ? (
                <ShareComposerButton
                  key="share"
                  source="trades"
                  seed={closedTrades}
                  start={{ mode: 'single', id: latestClosed.id }}
                  label={tr.shareMonth}
                  className="inline-flex h-9 items-center gap-1.5 rounded-[11px] bg-[var(--panel-fg)] px-3 text-[13px] font-semibold text-[var(--panel-bg)] hover:bg-[var(--panel-fg)] hover:opacity-90"
                />
              ) : null}
            </div>
            <p
              className="mt-1 tabular-nums text-[40px] font-bold leading-none tracking-[-0.05em] md:text-[44px]"
              style={{
                color: perf.monthPnl !== null
                  ? perf.monthPnl < 0 ? 'var(--on-panel-sell)' : 'var(--panel-fg)'
                  : perf.monthClosed === 0 ? 'var(--panel-muted)' : perf.monthR < 0 ? 'var(--on-panel-sell)' : 'var(--panel-fg)',
              }}
            >
              <span key={perf.monthPnl !== null ? 'pnl' : 'r'}>{perf.monthPnl !== null ? fmtPnl(perf.monthPnl, language) : perf.monthClosed === 0 ? '–' : signedR(perf.monthR, language)}</span>
            </p>
            <p className="mt-1.5 tabular-nums text-xs font-medium" style={{ color: perf.monthClosed === 0 ? 'var(--panel-muted)' : perf.monthR < 0 ? 'var(--on-panel-sell)' : 'var(--on-panel-buy)' }}>
              <span key={perf.monthClosed === 0 ? 'none' : 'sub'}>
                {perf.monthClosed === 0 ? tr.monthEmpty : tr.monthSub.replace('{r}', signedR(perf.monthR, language)).replace('{n}', String(perf.monthClosed))}
              </span>
            </p>
            {perf.monthPnl === null && perf.monthClosed > 0 ? <p key="no-pnl" className="mt-1 text-xs text-[var(--panel-muted)]">{tr.noPnlSub}</p> : null}
            {perf.curve.length >= 2 ? <RCurve values={perf.curve} /> : null}
            <p className="mt-3 max-w-xl text-[11px] leading-relaxed text-[var(--panel-muted)]">{t.productClarity.personalMetrics}</p>
          </div>
          <div className="grid min-w-0 grid-cols-2 content-start gap-2.5 lg:flex-[1_1_300px]">
            <div className={tile}>
              <p className="text-xs text-[var(--text-secondary)]">{tr.openTrades}</p>
              <p className={tileValue}>{perf.open + perf.pending}</p>
              {perf.pending > 0 ? <p key="pending" className={tileSub}>{tr.notLoggedSub.replace('{n}', String(perf.pending))}</p> : null}
            </div>
            <div className={tile}>
              <p className="text-xs text-[var(--text-secondary)]">{tr.closedTrades}</p>
              <p className={tileValue}>{perf.wins + perf.losses}</p>
              {perf.avgRr !== null ? (
                <p key="rr" className={tileSub}>{`${tr.avgRr} ${formatNumber(perf.avgRr, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })}:1`}</p>
              ) : null}
            </div>
            <div className={`${tile} col-span-2`}>
              <p className="text-xs text-[var(--text-secondary)]">{t.nav.hitRate}</p>
              <p className={tileValue}>{perf.winRate !== null ? `${perf.winRate}%` : '–'}</p>
              <p className={tileSub}>{`${perf.wins}${tr.winShort} / ${perf.losses}${tr.lossShort}`}</p>
            </div>
          </div>
        </div>
      )}

      {/* Abas do modelo, os filtros antigos no "More filters" e a busca por ativo. */}
      <div className="mt-3 flex flex-wrap items-center gap-2.5">
        <div role="tablist" aria-label={tr.title} className="flex max-w-full gap-0.5 overflow-x-auto rounded-xl bg-[var(--fill-2)] p-[3px]">
          {tabs.map((f) => {
            const on = filterVerdict === f.value;
            return (
              <button
                key={String(f.value)}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setFilterVerdict(f.value)}
                className={`shrink-0 whitespace-nowrap rounded-[10px] px-3.5 py-2 text-[13px] font-semibold transition-colors ${on ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
              >
                {f.label}
              </button>
            );
          })}
        </div>
        <label className="relative">
          <span className="sr-only">{tr.moreFilters}</span>
          <select
            data-testid="trades-more-filters"
            value={inMore ? String(filterVerdict) : ''}
            onChange={(e) => setFilterVerdict((e.target.value || 'all') as TradesFilter)}
            className={`h-10 appearance-none rounded-xl border bg-[var(--bg-card)] py-0 pl-3.5 pr-9 text-[13px] font-semibold outline-none ${inMore ? 'border-[var(--text-primary)] text-[var(--text-primary)]' : 'border-[var(--border-default)] text-[var(--text-secondary)]'}`}
          >
            <option value="">{tr.moreFilters}</option>
            {moreFilters.map((f) => <option key={String(f.value)} value={String(f.value)}>{f.label}</option>)}
          </select>
          <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" />
        </label>
        <label className="relative ml-auto min-w-[180px] flex-[1_1_200px] md:max-w-[320px]">
          <span className="sr-only">{tr.searchAsset}</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-faint)]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr.searchAsset}
            className="h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] pl-10 pr-3.5 text-base text-[var(--text-primary)] outline-none placeholder:text-[var(--text-faint)] focus:border-[var(--text-secondary)]"
          />
        </label>
      </div>

      <div className="mt-2.5 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5">
        {loading ? (
          <LoadingState key="loading" label={tr.loadingAnalyses} rows={4} />
        ) : failed ? (
          <ErrorState key="failed" title={t.common.loadFailedTitle} description={t.common.loadFailedBody} retryLabel={t.common.retry} onRetry={() => void refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={TrendingUp}
            title={t.empty.tradesTitle}
            description={t.empty.tradesDesc}
            ctaLabel={t.empty.tradesCta}
            onCta={() => onStartAnalysis?.()}
          />
        ) : filtered.length === 0 ? (
          <p className="py-12 text-center text-sm text-[var(--text-secondary)]">
            {tr.emptyFilter}
          </p>
        ) : (
          <div className="flex flex-col">
            {filtered.map((a) => {
              const { symbol, timeframe, entry, stopLoss, takeProfit1, takeProfit2, confluence, factorsPresent } = extractLevels(a);
              const scenario = getScenarioMeta(a.bias ?? asRecord(a.fullResponse).bias, a.recommendation);
              const state = stateOf(a);
              const stateTone = signalStateTone(state, a.recommendation);
              const side = entrySide(asRecord(a.fullResponse).watchPlan, a.recommendation);
              const verdict = getVerdict(a);
              const closed = isClosed(verdict);
              const open = expanded[a.id] === true;
              const hasLevels = entry !== null && stopLoss !== null && entry !== stopLoss;
              const showCalc = hasLevels && calcOpen[a.id] === true;
              const imageUrl = typeof a.imageUrl === 'string' && a.imageUrl.trim() ? a.imageUrl : null;
              const imageBroken = brokenImages[a.id] === true;
              const chartTitle = `${symbol}${timeframe && timeframe !== '-' ? ` · ${timeframe}` : ''}`;
              const toggleCalc = () => setCalcOpen((prev) => ({ ...prev, [a.id]: !prev[a.id] }));
              const toggleOpen = () => setExpanded((prev) => ({ ...prev, [a.id]: !prev[a.id] }));
              const pnl = closed ? getPnl(a) : null;
              const rowR = verdict === 'SL' ? -1 : verdict === 'TP1' || verdict === 'TP2' ? plannedRr(a, verdict) : null;
              const plannedR = rowR === null ? plannedRr(a, 'TP1') : null;
              const created = new Date(a.createdAt);
              const fullDate = created.toLocaleString(dateLocale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
              const shareTrade = closed && !isDemo ? closedTradeOf(a, { verdict, pnlAmount: pnl }) : null;

              const signalBg = stateTone === 'buy'
                ? 'bg-[var(--signal-buy-bg)] border-[var(--signal-buy-border)] text-[var(--signal-buy)]'
                : stateTone === 'sell'
                  ? 'bg-[var(--signal-sell-bg)] border-[var(--signal-sell-border)] text-[var(--signal-sell)]'
                  : 'bg-[var(--signal-hold-bg)] border-[var(--signal-hold-border)] text-[var(--signal-hold)]';

              return (
                <div key={a.id} data-testid="trade-row" className="border-t border-[var(--border-subtle)] p-2.5 first:border-t-0">
                  {/* Linha compacta do modelo: print, ativo, tempo, direcao, estado e data, R, estrela e acao. */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 sm:flex-nowrap">
                    {/* Print do grafico enviado. Clique abre em tamanho grande. */}
                    <button
                      type="button"
                      onClick={() => imageUrl && !imageBroken && setViewer({ url: imageUrl, title: chartTitle })}
                      disabled={!imageUrl || imageBroken}
                      aria-label={`${tr.viewChart}: ${chartTitle}`}
                      title={imageUrl && !imageBroken ? tr.viewChart : undefined}
                      className="group relative h-[50px] w-[72px] shrink-0 overflow-hidden rounded-[10px] bg-[var(--media-bg)] ring-1 ring-[var(--border-subtle)] transition-opacity enabled:hover:opacity-90"
                    >
                      {imageUrl && !imageBroken ? (
                        <>
                          <img
                            src={imageUrl}
                            alt={chartTitle}
                            loading="lazy"
                            width={72}
                            height={50}
                            onError={() => setBrokenImages((prev) => ({ ...prev, [a.id]: true }))}
                            className="h-full w-full object-cover"
                          />
                          <span className="absolute inset-0 flex items-center justify-center bg-[var(--scrim-soft)] opacity-0 transition-opacity group-hover:opacity-100">
                            <Maximize2 className="h-4 w-4 text-[var(--on-scrim)]" />
                          </span>
                        </>
                      ) : (
                        <span className="flex h-full w-full flex-col items-center justify-center gap-0.5 px-1 text-[9px] leading-tight text-[var(--text-secondary)]">
                          <ImageOff className="h-3.5 w-3.5" />
                          {imageBroken ? tr.chartUnavailable : tr.noChart}
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={toggleOpen}
                      aria-expanded={open}
                      title={tr.showDetails}
                      className="min-w-0 flex-1 basis-[calc(100%-84px)] text-left sm:basis-0"
                    >
                      <span className="flex min-w-0 items-center gap-2 text-[15px] font-semibold text-[var(--text-primary)]">
                        <AssetMark symbol={symbol} size={18} />
                        <span className="min-w-0 truncate">
                        <span className="tabular-nums">{symbol}</span>
                        {timeframe && timeframe !== '-' ? <span key="tf" className="font-normal text-[var(--text-faint)]">{` ${timeframe}`}</span> : null}
                        {side ? <span key="side" className="font-normal text-[var(--text-faint)]">{` · ${side === 'buy' ? tr.sideLong : tr.sideShort}`}</span> : null}
                        </span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--text-secondary)]" title={fullDate}>
                        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: statusDot(verdict) }} />
                        <span key={String(verdict)}>{`${statusLabel(verdict)} · ${formatSetupDay(a.createdAt, dateLocale)}`}</span>
                      </span>
                      {staleOpenDays.has(a.id) ? (
                        <span key="open-for-days" data-testid="open-for-days" className="mt-1 inline-flex rounded-full bg-[var(--fill-3)] px-2 py-0.5 tabular-nums text-[11px] text-[var(--text-primary)]">
                          {tr.openForDays.replace('{n}', String(staleOpenDays.get(a.id)))}
                        </span>
                      ) : null}
                    </button>

                    {/* No celular, valor e acoes descem para a segunda linha, alinhados ao texto (MobileTrades). */}
                    <div className="flex items-center gap-2 pl-[84px] sm:shrink-0 sm:pl-0">
                    <div className="min-w-[56px] shrink-0 text-right tabular-nums">
                      {pnl !== null ? (
                        <p key="pnl" className="text-sm font-semibold" style={{ color: pnl < 0 ? 'var(--signal-sell)' : 'var(--signal-buy)' }}>{fmtPnl(pnl, language)}</p>
                      ) : !closed ? <p key="dash" className="text-sm text-[var(--text-faint)]">–</p> : null}
                      {rowR !== null ? (
                        <p key="r" className="text-[11px] text-[var(--text-secondary)]">{fmtR(rowR)}</p>
                      ) : plannedR !== null ? (
                        <p key="planned" className="text-[11px] text-[var(--text-faint)]">{fmtR(plannedR).replace('+', '')}</p>
                      ) : null}
                    </div>

                    {!isDemo && (
                      <button
                        type="button"
                        onClick={() => handleFavorite(a)}
                        title={getFavorite(a) ? tr.unfavorite : tr.favorite}
                        aria-label={getFavorite(a) ? tr.unfavorite : tr.favorite}
                        aria-pressed={getFavorite(a)}
                        className={squareBtn}
                      >
                        <Star className={`h-4 w-4 ${getFavorite(a) ? 'fill-[var(--text-primary)]' : ''}`} />
                      </button>
                    )}
                    {closed ? (
                      shareTrade ? (
                        <ShareComposerButton
                          key="share"
                          source="trades"
                          seed={[shareTrade]}
                          start={{ mode: 'single', id: shareTrade.id }}
                          label={t.analysis.share.shareResult}
                          iconOnly
                          className={squareBtn}
                        />
                      ) : null
                    ) : (
                      <button
                        key="mark"
                        type="button"
                        onClick={toggleOpen}
                        aria-expanded={open}
                        className="h-9 shrink-0 rounded-[10px] bg-[var(--inverse-bg)] px-3 text-[13px] font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90"
                      >
                        {tr.markResultBtn}
                      </button>
                    )}
                    </div>
                  </div>

                  {/* Aberta: tudo o que a linha antiga mostrava (leitura, niveis, resultado, valor, calculadora). */}
                  {open ? (
                    <div key="details" data-testid="trade-details" className="mt-3 flex flex-col gap-3 rounded-[14px] bg-[var(--fill-2)] p-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline" className={`rounded-full border text-xs font-medium ${signalBg}`}>
                            {signalStateLabel(t.analysis, state, side)}
                          </Badge>
                          <span className="text-xs text-[var(--text-secondary)]">
                            {t.analysis.bias}: <span className="font-semibold text-[var(--text-primary)]">{t.scenarioLabels[scenario.label]}</span>
                          </span>
                          {confluence !== null && (
                            <span className="text-xs text-[var(--text-secondary)]">
                              {`${Number(factorsPresent)}/7 ${tr.factors}`}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-0.5 tabular-nums text-xs">
                          {entry !== null && (
                            <span className="text-[var(--text-secondary)]">
                              {t.analysis.entry} <span className="text-[var(--text-primary)]"><CopyPrice value={entry} text={fmt(entry, language)} field="entry" /></span>
                            </span>
                          )}
                          {stopLoss !== null && (
                            <span className="text-[var(--text-secondary)]">
                              SL <span className="text-[var(--signal-sell)]"><CopyPrice value={stopLoss} text={fmt(stopLoss, language)} field="stop" /></span>
                            </span>
                          )}
                          {takeProfit1 !== null && (
                            <span className="text-[var(--text-secondary)]">
                              TP1 <span className="text-[var(--signal-buy)]"><CopyPrice value={takeProfit1} text={fmt(takeProfit1, language)} field="tp1" /></span>
                            </span>
                          )}
                          {takeProfit2 !== null && (
                            <span className="text-[var(--text-secondary)]">
                              TP2 <span className="text-[var(--signal-buy)]"><CopyPrice value={takeProfit2} text={fmt(takeProfit2, language)} field="tp2" /></span>
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="tabular-nums text-[11px] text-[var(--text-secondary)]">{fullDate}</span>
                          {a.watchEntry ? (
                            <Link
                              key="watch-entry"
                              data-testid="from-watch-plan"
                              to={`/dashboard/analysis/${encodeURIComponent(a.id)}`}
                              className="rounded-full bg-[var(--fill-3)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                            >
                              {tr.fromWatchPlan}
                            </Link>
                          ) : null}
                          {a.fromWatch ? (
                            <Link
                              key="from-watch"
                              data-testid="from-watch"
                              to={`/dashboard/analysis/${encodeURIComponent(a.fromWatch.analysisId)}`}
                              className="text-[11px] text-[var(--text-secondary)] underline underline-offset-2 transition-colors hover:text-[var(--text-primary)]"
                            >
                              {tr.fromWatch.replace('{date}', formatSetupDay(a.fromWatch.createdAt, dateLocale))}
                            </Link>
                          ) : null}
                          {hasLevels && (
                            <button
                              type="button"
                              onClick={toggleCalc}
                              aria-expanded={showCalc}
                              className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                            >
                              <Calculator className="h-3 w-3" />
                              {tr.calcToggle}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Resultado: TP1 / TP2 / Stop, ainda aberta, entrada nao atingida, limpar */}
                      <div className="flex flex-shrink-0 flex-col gap-2 sm:items-end">
                        <span className="text-xs text-[var(--text-secondary)]">{tr.markResult}</span>
                        <div className="flex gap-1.5">
                          {resultButtons.map((b) => {
                            const active = verdict === b.value;
                            const c = VERDICT_CFG[b.value];
                            return (
                              <button
                                key={b.value}
                                type="button"
                                data-active={active}
                                aria-pressed={active}
                                aria-label={b.label}
                                title={b.label}
                                onClick={() => handleVerdict(a, active ? null : b.value)}
                                className="tk-verdict-btn inline-flex h-9 min-w-[56px] flex-1 items-center justify-center gap-1 rounded-[10px] border px-3 tabular-nums text-xs font-semibold sm:flex-none"
                                style={
                                  active
                                    ? { background: c.bg, borderColor: c.border, color: c.text }
                                    : { background: 'var(--bg-card)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }
                                }
                              >
                                {active && <Check className="h-3 w-3" />}
                                {b.short}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap gap-1.5 text-xs sm:justify-end">
                          <button
                            type="button"
                            onClick={() => handleVerdict(a, verdict === 'OPEN' ? null : 'OPEN')}
                            aria-pressed={verdict === 'OPEN'}
                            className="inline-flex h-8 items-center rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 transition-colors hover:text-[var(--text-primary)]"
                            style={{ color: verdict === 'OPEN' ? VERDICT_CFG.OPEN.text : 'var(--text-secondary)' }}
                          >
                            {verdict === 'OPEN' ? `● ${tr.open}` : tr.markOpen}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleVerdict(a, verdict === 'NO_FILL' ? null : 'NO_FILL')}
                            aria-pressed={verdict === 'NO_FILL'}
                            className="inline-flex h-8 items-center rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 transition-colors hover:text-[var(--text-primary)]"
                            style={{ color: verdict === 'NO_FILL' ? VERDICT_CFG.NO_FILL.text : 'var(--text-secondary)' }}
                          >
                            {verdict === 'NO_FILL' ? `● ${tr.noFill}` : tr.noFill}
                          </button>
                          {verdict !== null && (
                            <button
                              type="button"
                              onClick={() => handleVerdict(a, null)}
                              className="inline-flex h-8 items-center px-2 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                            >
                              {tr.clearResult}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {/* Painel: valor da operacao + calculadora de posicao */}
                  {open && (closed || showCalc) && (
                    <div className={`tk-verdict-panel mt-2 grid gap-4 rounded-[14px] bg-[var(--fill-2)] p-3 ${closed && showCalc ? 'md:grid-cols-2' : ''}`}>
                      {closed && (
                        <div className="space-y-2">
                          <PnlField
                            key={`${a.id}-${verdict}`}
                            verdict={verdict}
                            saved={getPnl(a)}
                            labels={tr}
                            onSave={(amount) => handleSavePnl(a, amount)}
                          />
                          {hasLevels && !showCalc && (
                            <button
                              type="button"
                              onClick={toggleCalc}
                              className="inline-flex items-start gap-1.5 text-left text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                            >
                              <Calculator className="mt-0.5 h-3 w-3 shrink-0" />
                              <span className="underline decoration-dotted underline-offset-2">{tr.calcNudge}</span>
                            </button>
                          )}
                          {shareTrade ? (
                            <div>
                              <ShareComposerButton
                                source="trades"
                                seed={[shareTrade]}
                                start={{ mode: 'single', id: shareTrade.id }}
                                label={t.analysis.share.shareResult}
                              />
                            </div>
                          ) : null}
                        </div>
                      )}
                      {showCalc && (
                        <PositionSizingCalculator entry={entry} stopLoss={stopLoss} defaultOpen />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Historico paginado. Sem isto o usuario so alcancava a primeira pagina:
            uma conta com centenas de analises exibia 40 e o resto era invisivel.
            O botao some sozinho quando a ultima pagina chega incompleta. */}
      </div>
        {hasMore && (
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              onClick={loadMore}
              disabled={loadingMore}
              className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-50"
            >
              {loadingMore ? tr.loadingMore : tr.loadMore}
            </button>
          </div>
        )}

      {/* Visualizador da print. A URL e assinada (vale 1h); se expirar, o onError
          da miniatura ja marca como indisponivel e o refetch traz uma nova. */}
      <Dialog open={viewer !== null} onOpenChange={(open) => { if (!open) setViewer(null); }}>
        <DialogContent className="max-w-5xl border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <DialogTitle className="tabular-nums text-sm text-[var(--text-primary)]">{viewer?.title}</DialogTitle>
          <DialogDescription className="sr-only">{tr.viewChart}</DialogDescription>
          {viewer && (
            <>
              <img
                src={viewer.url}
                alt={viewer.title}
                className="max-h-[75vh] w-full rounded-md object-contain"
              />
              <a
                href={viewer.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 justify-self-start text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {tr.openFull}
              </a>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default MyTrades;

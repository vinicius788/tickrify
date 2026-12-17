import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useAuth } from '@clerk/clerk-react';
import { Send, Trash2 } from 'lucide-react';
import AssetMark from '@/components/dashboard/AssetMark';
import { LoadingState } from '@/components/dashboard/EmptyState';
import { useIncrementAnalysis } from '@/hooks/useAnalysisLimit';
import { useToast } from '@/hooks/use-toast';
import { track } from '@/lib/analytics';
import { APIError } from '@/lib/api';
import { interpolate } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import {
  MARKET_CHAT_MAX_CHARS,
  fetchMarketChatFree,
  historyForModel,
  isEvaluation,
  loadMarketChat,
  marketChatFreeUsedUp,
  parseMarketChatFree,
  saveMarketChat,
  streamMarketChat,
  warmMarketChat,
  type MarketChatFree,
  type MarketEvaluation,
  type MarketTurn,
} from '@/lib/market-chat';

/**
 * Market chat (16/12/2026): cripto spot, numeros das velas da Binance, o modelo
 * so explica. Texto SEMPRE como texto (nunca HTML/markdown). Assinante paga 1
 * Tick por pergunta; quem nao assina tem 3 perguntas de boas-vindas na conta e,
 * depois delas, 1 por dia UTC (plano Free, 17/12), contadas no servidor. Usou a
 * do dia: campo bloqueado, "volte amanha" e o Paywall (vem pronto do painel em
 * `paywall`) embaixo da conversa.
 */
type Props = {
  eyebrow?: ReactNode;
  isSubscriber: boolean;
  planLoading: boolean;
  paywall: () => ReactNode;
  /** Botao "See plans" ao lado do contador da pergunta do dia. */
  onSeePlans?: () => void;
};

const newId = () => Math.random().toString(36).slice(2, 10);

function EvaluationCard({ data }: { data: MarketEvaluation }) {
  const { t } = useLanguage();
  const m = t.marketChat;
  const dir = data.tendencia.direcao;
  const tone = dir === 'alta' ? 'var(--signal-buy)' : dir === 'baixa' ? 'var(--signal-sell)' : 'var(--text-secondary)';
  return (
    <div className="mt-2 w-full rounded-[14px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5" data-testid="market-card">
      <div className="flex items-center gap-2">
        <AssetMark symbol={data.ativo} size={20} />
        <span className="text-sm font-semibold text-[var(--text-primary)]">{`${data.ativo.replace('USDT', '')} · ${data.tempo_grafico}`}</span>
        <span className="ml-auto text-sm font-semibold tabular-nums text-[var(--text-primary)]">{data.preco}</span>
      </div>
      <div className="mt-2 flex items-center justify-between text-[13px]">
        <span className="text-[var(--text-secondary)]">{m.trend}</span>
        <span key={dir} className="font-medium" style={{ color: tone }}>
          {m.trendDir[dir]}
        </span>
      </div>
      {data.faixa_do_dia ? (
        <div className="mt-1.5 flex items-center justify-between text-[13px]">
          <span className="text-[var(--text-secondary)]">{m.dayRange}</span>
          <span className="tabular-nums text-[var(--text-primary)]">{`${m.low} ${data.faixa_do_dia.minima} · ${m.high} ${data.faixa_do_dia.maxima}${data.faixa_do_dia.posicao_pct === null ? '' : ` · ${data.faixa_do_dia.posicao_pct}%`}`}</span>
        </div>
      ) : null}
      <p className="mt-3 text-[11px] text-[var(--text-faint)]">{m.levels}</p>
      <ul className="mt-1 flex flex-col gap-1">
        {data.niveis.map((lv, i) => (
          <li key={`${lv.tipo}-${i}`} className="flex items-center justify-between gap-2 text-[13px]">
            <span className="min-w-0 truncate text-[var(--text-secondary)]">{m.levelNames[lv.tipo as keyof typeof m.levelNames] ?? lv.tipo}</span>
            <span className="shrink-0 tabular-nums text-[var(--text-primary)]">{`${lv.preco} · ${lv.dist_pct > 0 ? '+' : ''}${lv.dist_pct}% · ${lv.dist_atr} ATR`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function MarketChatPage({ eyebrow, isSubscriber, planLoading, paywall, onSeePlans }: Props) {
  const { t, language } = useLanguage();
  const m = t.marketChat;
  const { getToken } = useAuth();
  const { toast } = useToast();
  const refreshBalance = useIncrementAnalysis();
  const [turns, setTurns] = useState<MarketTurn[]>(() => loadMarketChat());
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [free, setFree] = useState<MarketChatFree | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => saveMarketChat(turns.filter((x) => x.content || x.failed)), [turns]);
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [turns]);
  useEffect(() => () => abortRef.current?.abort(), []);
  // Aba aberta: velas no cache antes da 1a pergunta (sem Tick, em segundo plano).
  useEffect(() => {
    if (!planLoading) warmMarketChat(getToken);
  }, [planLoading, getToken]);
  // Quem nao assina: quantas das gratis ja foram, uma leitura por abertura (depois o stream atualiza).
  // Falhou a leitura: o chat segue aberto e o servidor decide.
  const tokenRef = useRef(getToken);
  tokenRef.current = getToken;
  useEffect(() => {
    if (planLoading || isSubscriber) return;
    let alive = true;
    void tokenRef.current()
      .then(fetchMarketChatFree)
      .then((value) => {
        if (alive) setFree((current) => current ?? value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [planLoading, isSubscriber]);
  // Meia-noite UTC com a aba aberta: rele o contador (a pergunta do dia renovou).
  const resetsAt = free?.resetsAt ?? null;
  useEffect(() => {
    if (!resetsAt || isSubscriber) return;
    const delay = new Date(resetsAt).getTime() - Date.now();
    if (!Number.isFinite(delay) || delay <= 0) return;
    const timer = window.setTimeout(() => {
      void tokenRef.current().then(fetchMarketChatFree).then(setFree).catch(() => undefined);
    }, Math.min(delay + 1000, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [resetsAt, isSubscriber]);

  if (planLoading) return <LoadingState label={m.title} />;
  const isFree = !isSubscriber;
  const freeUsedUp = isFree && marketChatFreeUsedUp(free);
  const freeLabel = !free
    ? null
    : free.used < free.limit
      ? interpolate(m.freeCount, { used: Math.min(free.used, free.limit), limit: free.limit })
      : free.dailyUsed < free.daily
        ? t.freePlan.chatToday
        : t.freePlan.chatTomorrow;

  const patch = (id: string, fn: (turn: MarketTurn) => MarketTurn) => setTurns((list) => list.map((x) => (x.id === id ? fn(x) : x)));

  const send = async (text: string) => {
    const question = text.trim().slice(0, MARKET_CHAT_MAX_CHARS);
    if (!question || busy || freeUsedUp) return;
    const userTurn: MarketTurn = { id: newId(), role: 'user', content: question };
    const answerId = newId();
    const next = [...turns, userTurn];
    setTurns([...next, { id: answerId, role: 'assistant', content: '' }]);
    setDraft('');
    setBusy(true);
    track('market_chat_message_sent', { history: historyForModel(next).length, free: isFree });
    const controller = new AbortController();
    abortRef.current = controller;
    const started = performance.now();
    let firstAt: number | null = null;
    let failed: string | null = null;
    let done: { tools_used: string[]; symbol: string | null; timeframe: string | null } | null = null;
    try {
      await streamMarketChat({
        token: await getToken(),
        messages: historyForModel(next),
        lang: language,
        signal: controller.signal,
        onEvent: (ev) => {
          if (ev.type === 'delta') {
            if (firstAt === null && ev.text.trim()) firstAt = performance.now() - started;
            patch(answerId, (x) => ({ ...x, content: x.content + ev.text }));
          } else if (ev.type === 'reset') {
            firstAt = null;
            patch(answerId, (x) => ({ ...x, content: '' }));
          } else if (ev.type === 'tool' && ev.name === 'avaliacao' && isEvaluation(ev.result)) {
            const card = ev.result;
            patch(answerId, (x) => ({ ...x, card }));
          } else if (ev.type === 'done') {
            done = ev;
          } else if (ev.type === 'error') {
            failed = ev.code;
          } else if (ev.type === 'free') {
            setFree(parseMarketChatFree(ev));
          }
        },
      });
    } catch (error) {
      const code = error instanceof APIError ? error.code : undefined;
      if (code === 'INSUFFICIENT_TICKS') {
        toast({ title: t.dashboardCopy.ticksOutTitle, description: t.dashboardCopy.ticksOutDesc, variant: 'destructive' });
        setTurns(turns);
        setBusy(false);
        return;
      }
      if (code === 'FREE_QUESTIONS_USED') {
        // O servidor recusou (outra aba ou contador velho): a pergunta some, o
        // contador e relido e o Paywall aparece.
        setFree((value) => ({ used: value?.limit || 3, limit: value?.limit || 3, dailyUsed: value?.daily || 1, daily: value?.daily || 1, resetsAt: value?.resetsAt ?? null }));
        void tokenRef.current().then(fetchMarketChatFree).then(setFree).catch(() => undefined);
        setTurns(turns);
        setBusy(false);
        return;
      }
      failed = code || (error instanceof APIError && error.status === 429 ? 'rate_limited' : 'network');
    }
    // Mesmo aviso da analise por print: o contador do menu rele o saldo. O servidor
    // ja debitou (resposta) ou devolveu o Tick (erro) antes de fechar o stream.
    refreshBalance();
    if (failed || !done) {
      patch(answerId, (x) => ({ ...x, content: failed === 'rate_limited' ? m.rateLimited : isFree ? m.failedFree : m.failed, card: null, failed: true }));
    } else {
      const d = done as { tools_used: string[]; symbol: string | null; timeframe: string | null };
      track('market_chat_answer_received', {
        symbol: d.symbol,
        timeframe: d.timeframe,
        tools_used: d.tools_used,
        ms_first_token: firstAt === null ? null : Math.round(firstAt),
        ms_total: Math.round(performance.now() - started),
        free: isFree,
      });
    }
    setBusy(false);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send(draft);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        {eyebrow}
        <div className="mt-0.5 flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h1 className="tk-display text-2xl md:text-[30px]">{m.title}</h1>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{m.subtitle}</p>
          </div>
          {turns.length ? (
            <button
              type="button"
              onClick={() => setTurns([])}
              disabled={busy}
              aria-label={m.clear}
              className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-[var(--text-faint)] hover:bg-[var(--fill-2)] disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex h-[calc(100dvh-260px)] min-h-[380px] flex-col overflow-hidden rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] md:h-[min(680px,calc(100dvh-220px))]">
        <div ref={listRef} data-sentry-mask className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-[var(--fill-1)] px-3.5 py-4 sm:px-5">
          {turns.length === 0 && !freeUsedUp ? (
            <div key="empty" className="m-auto flex w-full max-w-[460px] flex-col items-center gap-3 text-center">
              <p className="text-sm text-[var(--text-secondary)]">{m.empty}</p>
              <div className="flex flex-wrap justify-center gap-2">
                {[m.chipToday, m.chipWeek, m.chipEval].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => void send(chip)}
                    className="rounded-full border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-2 text-[13px] text-[var(--text-primary)] hover:border-[var(--border-heavy)]"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            turns.map((turn) =>
              turn.role === 'user' ? (
                <p key={turn.id} className="max-w-[85%] self-end whitespace-pre-wrap break-words rounded-[16px] rounded-br-[4px] bg-[var(--inverse-bg)] px-3.5 py-2.5 text-sm text-[var(--inverse-fg)]">
                  {turn.content}
                </p>
              ) : (
                <div key={turn.id} className="flex w-full max-w-[92%] flex-col self-start">
                  <div className="rounded-[16px] rounded-bl-[4px] bg-[var(--fill-2)] px-3.5 py-2.5">
                    {turn.content ? (
                      <p key="text" className={`whitespace-pre-wrap break-words text-sm ${turn.failed ? 'text-[var(--tone-down-1)]' : 'text-[var(--text-primary)]'}`}>
                        {turn.content}
                      </p>
                    ) : (
                      <p key="wait" className="text-sm text-[var(--text-faint)]">
                        {m.thinking}
                      </p>
                    )}
                  </div>
                  {turn.card ? <EvaluationCard data={turn.card} /> : null}
                </div>
              ),
            )
          )}
        </div>
        <div className="border-t border-[var(--border-subtle)] px-3.5 py-3 sm:px-5">
          <div className="flex items-end gap-2">
            <textarea
              value={draft}
              disabled={freeUsedUp}
              onChange={(e) => setDraft(e.target.value.slice(0, MARKET_CHAT_MAX_CHARS))}
              onKeyDown={onKey}
              rows={1}
              placeholder={m.placeholder}
              aria-label={m.placeholder}
              data-sentry-mask
              className="max-h-32 min-h-[48px] w-full flex-1 resize-none rounded-[14px] border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-3 text-base text-[var(--text-primary)] placeholder:text-[var(--text-ghost)] focus:border-[var(--border-heavy)] focus:outline-none disabled:opacity-50"
            />
            <button
              type="button"
              onClick={() => void send(draft)}
              disabled={busy || freeUsedUp || !draft.trim()}
              aria-label={m.send}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-[var(--inverse-bg)] text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-3 text-[11px]">
            <span key={isFree ? 'note-free' : 'note'} className="text-[var(--text-ghost)]">
              {isFree ? m.footnoteFree : m.footnote}
            </span>
            {isFree && freeLabel ? (
              <span key="free-count" className="flex shrink-0 items-center gap-2">
                <span data-testid="market-free-count" className="font-medium tabular-nums text-[var(--text-secondary)]">
                  {freeLabel}
                </span>
                {free && free.used >= free.limit && onSeePlans ? (
                  <button type="button" onClick={onSeePlans} className="font-semibold text-[var(--text-primary)] underline underline-offset-2">
                    {t.freePlan.seePlans}
                  </button>
                ) : null}
              </span>
            ) : null}
          </div>
        </div>
      </div>
      {freeUsedUp ? <div key="paywall">{paywall()}</div> : null}
    </div>
  );
}

import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { formatNumber } from '@/lib/i18n';
import { track } from '@/lib/analytics';
import { useAPIClient } from '@/lib/api';
import { SectionSkeleton } from './SectionSkeleton';

type Card = 'context' | 'habit';

/**
 * "Seu espelho" (02/12/2026): dois cartoes no topo do painel, calculados no
 * servidor (`GET /trades/mirror`) so com os resultados que a pessoa marcou.
 * Aqui so exibe. Sem amostra minima por grupo, estado vazio com link ao Diario.
 */
const MirrorSection = ({ base }: { base: string }) => {
  const { t, language } = useLanguage();
  const m = t.mirror;
  const api = useAPIClient();
  const query = useQuery({
    queryKey: ['trade-mirror'],
    queryFn: () => api.getTradeMirror(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const data = query.data;
  const viewed = useRef(false);

  useEffect(() => {
    if (!data || viewed.current) return;
    viewed.current = true;
    const cards: Card[] = [];
    if (data.bestContext) cards.push('context');
    if (data.costlyHabit) cards.push('habit');
    track('mirror_viewed', { cards, closed: data.closed });
  }, [data]);

  if (query.isPending) return <SectionSkeleton testId="mirror-skeleton" />;
  if (!data) return null;

  const pct = (v: number) => formatNumber(v, language, { style: 'percent', maximumFractionDigits: 0 });
  const journal = `${base}/journal`;
  const clicked = (card: Card) => track('mirror_card_clicked', { card });
  const more = (n: number) => (n === 1 ? m.emptyOne : m.emptyMore.replace('{n}', String(n)));
  const stats = (wins: number, trades: number, rate: number) =>
    m.stats.replace('{wins}', String(wins)).replace('{trades}', String(trades)).replace('{rate}', pct(rate));

  return (
    <section aria-label={m.title} data-testid="mirror" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-[18px] py-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">{m.title}</h2>
        <Link to={journal} className="text-xs text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]">{m.openJournal}</Link>
      </div>
      <MirrorRow
        card="context"
        title={m.bestTitle}
        dot="var(--signal-buy)"
        to={journal}
        onClick={clicked}
        filled={data.bestContext ? (
          <span key="context-filled">
            <span className="mt-1 block text-sm font-semibold tabular-nums text-[var(--text-primary)]">
              {`${data.bestContext.symbol} ${data.bestContext.timeframe}`}
              {data.bestContext.hourBandUtc !== null
                ? ` · ${m.hourBand.replace('{from}', String(data.bestContext.hourBandUtc).padStart(2, '0')).replace('{to}', String(data.bestContext.hourBandUtc + 6).padStart(2, '0'))}`
                : ''}
            </span>
            <span className="block text-xs tabular-nums text-[var(--text-secondary)]">
              {stats(data.bestContext.wins, data.bestContext.trades, data.bestContext.winRate)}
            </span>
          </span>
        ) : null}
        empty={<span key="context-empty">{more(data.contextMissing)}</span>}
      />
      <MirrorRow
        card="habit"
        title={m.habitTitle}
        dot="var(--signal-sell)"
        to={journal}
        onClick={clicked}
        last
        filled={data.costlyHabit ? (
          <span key="habit-filled">
            <span className="mt-1 block text-sm font-semibold text-[var(--text-primary)]">{m.habits[data.costlyHabit.habit]}</span>
            <span className="block text-xs tabular-nums text-[var(--text-secondary)]">
              {`${stats(data.costlyHabit.wins, data.costlyHabit.trades, data.costlyHabit.winRate)} · ${m.others.replace('{rate}', pct(data.costlyHabit.othersWinRate))}`}
            </span>
          </span>
        ) : null}
        empty={data.habitMissing > 0
          ? <span key="habit-more">{more(data.habitMissing)}</span>
          : <span key="habit-none">{m.noHabit}</span>}
      />
      <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-faint)]">{m.note}</p>
    </section>
  );
};

// Linha do modelo (Your mirror): ponto colorido, rotulo, o contexto e o numero. Leva ao Diario.
function MirrorRow({ card, title, dot, to, onClick, filled, empty, last = false }: {
  card: Card;
  title: string;
  dot: string;
  to: string;
  onClick: (card: Card) => void;
  filled: ReactNode;
  empty: ReactNode;
  last?: boolean;
}) {
  return (
    <Link
      to={to}
      data-testid={`mirror-${card}`}
      onClick={() => onClick(card)}
      className={`-mx-2 block rounded-[10px] px-2 py-3 transition-colors hover:bg-[var(--fill-1)] ${last ? '' : 'border-b border-[var(--border-subtle)]'}`}
    >
      <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dot }} aria-hidden />
        {title}
      </span>
      {filled ?? (
        <span key="empty" data-testid={`mirror-${card}-empty`} className="mt-1 block text-xs leading-relaxed text-[var(--text-secondary)]">
          {empty}
        </span>
      )}
    </Link>
  );
}

export default MirrorSection;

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
    <section aria-label={m.title} data-testid="mirror" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
      <h2 className="text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">{m.title}</h2>
      <p className="mt-1 text-xs text-[var(--text-tertiary)]">{m.subtitle}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <MirrorCard
          card="context"
          title={m.bestTitle}
          to={journal}
          onClick={clicked}
          filled={data.bestContext ? (
            <span key="context-filled">
              <span className="block tabular-nums text-base font-semibold text-[var(--text-primary)]">
                {`${data.bestContext.symbol} ${data.bestContext.timeframe}`}
              </span>
              {data.bestContext.hourBandUtc !== null ? (
                <span key="band" className="mt-0.5 block tabular-nums text-xs text-[var(--text-secondary)]">
                  {m.hourBand.replace('{from}', String(data.bestContext.hourBandUtc).padStart(2, '0')).replace('{to}', String(data.bestContext.hourBandUtc + 6).padStart(2, '0'))}
                </span>
              ) : null}
              <span className="mt-2 block tabular-nums text-sm text-[var(--accent-green)]">
                {stats(data.bestContext.wins, data.bestContext.trades, data.bestContext.winRate)}
              </span>
            </span>
          ) : null}
          empty={<span key="context-empty">{more(data.contextMissing)}</span>}
        />
        <MirrorCard
          card="habit"
          title={m.habitTitle}
          to={journal}
          onClick={clicked}
          filled={data.costlyHabit ? (
            <span key="habit-filled">
              <span className="block text-base font-semibold text-[var(--text-primary)]">{m.habits[data.costlyHabit.habit]}</span>
              <span className="mt-2 block tabular-nums text-sm text-[var(--accent-red)]">
                {stats(data.costlyHabit.wins, data.costlyHabit.trades, data.costlyHabit.winRate)}
              </span>
              <span className="mt-0.5 block tabular-nums text-xs text-[var(--text-secondary)]">
                {m.others.replace('{rate}', pct(data.costlyHabit.othersWinRate))}
              </span>
            </span>
          ) : null}
          empty={data.habitMissing > 0
            ? <span key="habit-more">{more(data.habitMissing)}</span>
            : <span key="habit-none">{m.noHabit}</span>}
        />
      </div>
      <p className="mt-3 text-[11px] text-[var(--text-tertiary)]">{m.note}</p>
    </section>
  );
};

function MirrorCard({ card, title, to, onClick, filled, empty }: {
  card: Card;
  title: string;
  to: string;
  onClick: (card: Card) => void;
  filled: ReactNode;
  empty: ReactNode;
}) {
  const { t } = useLanguage();
  return (
    <Link
      to={to}
      data-testid={`mirror-${card}`}
      onClick={() => onClick(card)}
      className="block rounded-xl border border-[var(--border-subtle)] p-4 transition-colors hover:bg-[var(--fill-2)]"
    >
      <span className="tk-eyebrow block text-[var(--text-secondary)]">{title}</span>
      <span className="mt-2 block">
        {filled ?? (
          <span key="empty" data-testid={`mirror-${card}-empty`} className="block text-sm leading-relaxed text-[var(--text-secondary)]">
            {empty}
            <span className="mt-2 block text-xs text-[var(--text-primary)] underline underline-offset-2">{t.mirror.openJournal}</span>
          </span>
        )}
      </span>
    </Link>
  );
}

export default MirrorSection;

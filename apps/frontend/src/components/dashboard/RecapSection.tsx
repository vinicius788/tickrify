import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { LOCALES, formatNumber } from '@/lib/i18n';
import { track } from '@/lib/analytics';
import { useAPIClient } from '@/lib/api';
import type { RecapShareData } from '@/lib/share-card';
import { RecapShareButton } from './ShareCard';
import { SectionSkeleton } from './SectionSkeleton';

/** Dias 1 a 7 do mes, em UTC (o mesmo corte do servidor e do aviso). */
export const RECAP_SHOW_DAYS = 7;
export const isRecapWindow = (now: Date) => now.getUTCDate() <= RECAP_SHOW_DAYS;

/**
 * "Seu mes no Tickrify" (02/12/2026): recap do mes fechado anterior no topo do
 * painel, nos 7 primeiros dias do mes, quando a pessoa analisou nele. Calculado
 * no servidor (`GET /trades/recap`); aqui so exibe e abre o card de compartilhar.
 * Taxa so com o minimo de fechadas; nunca valor em dinheiro.
 */
const RecapSection = ({ now = new Date() }: { now?: Date }) => {
  const { t, language } = useLanguage();
  const r = t.recap;
  const api = useAPIClient();
  const inWindow = isRecapWindow(now);
  const query = useQuery({
    queryKey: ['monthly-recap'],
    queryFn: () => api.getMonthlyRecap(),
    enabled: inWindow,
    staleTime: 30 * 60_000,
    retry: false,
  });
  const recap = inWindow ? query.data?.recap ?? null : null;
  const viewed = useRef(false);

  useEffect(() => {
    if (!recap || viewed.current) return;
    viewed.current = true;
    track('recap_viewed', { month: recap.month, analyses: recap.analyses, closed: recap.closed, rate: recap.winRate !== null });
  }, [recap]);

  const share: RecapShareData | null = useMemo(
    () => (recap ? {
      month: recap.month,
      analyses: recap.analyses,
      setupsFollowed: recap.setupsFollowed,
      closed: recap.closed,
      wins: recap.wins,
      winRate: recap.winRate,
      topSymbol: recap.topSymbol?.symbol ?? null,
      bestTrade: recap.bestTrade,
    } : null),
    [recap],
  );

  if (inWindow && query.isPending) return <SectionSkeleton testId="recap-skeleton" />;
  if (!recap || !share || recap.analyses < 1) return null;

  const [year, month] = recap.month.split('-').map(Number);
  const monthName = new Intl.DateTimeFormat(LOCALES[language], { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
  const num = (v: number) => formatNumber(v, language);
  const stats: Array<{ key: string; label: string; value: string }> = [
    { key: 'analyses', label: r.analyses, value: num(recap.analyses) },
    { key: 'setups', label: r.setups, value: num(recap.setupsFollowed) },
    { key: 'closed', label: r.closed, value: num(recap.closed) },
  ];
  if (recap.winRate !== null) {
    stats.push({ key: 'rate', label: r.rate, value: formatNumber(recap.winRate, language, { style: 'percent', maximumFractionDigits: 0 }) });
  }
  if (recap.topSymbol) stats.push({ key: 'top', label: r.top, value: recap.topSymbol.symbol });
  if (recap.bestTrade) {
    const rValue = `+${formatNumber(recap.bestTrade.r, language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}R`;
    stats.push({ key: 'best', label: r.best, value: recap.bestTrade.symbol ? `${rValue} ${recap.bestTrade.symbol}` : rValue });
  }

  return (
    <section aria-label={r.title.replace('{month}', monthName)} data-testid="recap" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">{r.title.replace('{month}', monthName)}</h2>
          <p className="mt-1 text-xs text-[var(--text-tertiary)]">{r.subtitle}</p>
        </div>
        <RecapShareButton data={share} label={r.share} title={r.shareTitle} note={r.shareNote} />
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map((s) => (
          <div key={s.key} data-testid={`recap-${s.key}`} className="rounded-xl bg-[var(--fill-2)] p-3">
            <dt className="tk-eyebrow text-[var(--text-secondary)]">{s.label}</dt>
            <dd className="mt-1 tabular-nums text-base font-semibold text-[var(--text-primary)]">{s.value}</dd>
          </div>
        ))}
      </dl>
      {recap.winRate === null ? (
        <p key="rate-hidden" data-testid="recap-rate-hidden" className="mt-3 text-xs text-[var(--text-secondary)]">
          {r.rateHidden.replace('{n}', String(recap.minClosedForRate))}
        </p>
      ) : null}
      <p className="mt-3 text-[11px] text-[var(--text-tertiary)]">{r.note}</p>
    </section>
  );
};

export default RecapSection;

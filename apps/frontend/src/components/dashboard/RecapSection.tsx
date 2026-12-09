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
  const best = recap.bestTrade
    ? `+${formatNumber(recap.bestTrade.r, language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}R${recap.bestTrade.symbol ? ` ${recap.bestTrade.symbol}` : ''}`
    : null;
  const head: Array<{ key: string; text: string }> = [
    { key: 'analyses', text: r.nAnalyses.replace('{n}', num(recap.analyses)) },
    { key: 'closed', text: r.nClosed.replace('{n}', num(recap.closed)) },
  ];
  if (recap.winRate !== null) head.push({ key: 'rate', text: r.rateLine.replace('{rate}', formatNumber(recap.winRate, language, { style: 'percent', maximumFractionDigits: 0 })) });
  if (best) head.push({ key: 'best', text: r.bestLine.replace('{r}', best) });
  const rest: Array<{ key: string; text: string }> = [{ key: 'setups', text: `${r.setups} ${num(recap.setupsFollowed)}` }];
  if (recap.topSymbol) rest.push({ key: 'top', text: `${r.top} ${recap.topSymbol.symbol}` });

  // Card do modelo (Dashboard.dc.html): mes, uma linha de numeros e "Share" largo.
  return (
    <section aria-label={r.title.replace('{month}', monthName)} data-testid="recap" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
      <h2 className="text-xs font-normal text-[var(--text-secondary)]">{r.title.replace('{month}', monthName)}</h2>
      <p className="mt-[3px] text-sm font-semibold tabular-nums text-[var(--text-primary)]">
        {head.map((item, i) => (
          <span key={item.key} data-testid={`recap-${item.key}`}>{i > 0 ? ` · ${item.text}` : item.text}</span>
        ))}
      </p>
      <p className="mt-0.5 text-[11px] tabular-nums text-[var(--text-secondary)]">
        {rest.map((item, i) => (
          <span key={item.key} data-testid={`recap-${item.key}`}>{i > 0 ? ` · ${item.text}` : item.text}</span>
        ))}
      </p>
      {recap.winRate === null ? (
        <p key="rate-hidden" data-testid="recap-rate-hidden" className="mt-1 text-[11px] text-[var(--text-secondary)]">
          {r.rateHidden.replace('{n}', String(recap.minClosedForRate))}
        </p>
      ) : null}
      <RecapShareButton
        data={share}
        label={r.share}
        title={r.shareTitle}
        note={r.shareNote}
        className="mt-2.5 inline-flex h-auto w-full items-center justify-center gap-1.5 rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5 text-[13px] font-semibold text-[var(--text-primary)] hover:bg-[var(--fill-2)]"
      />
      <p className="mt-2 text-[11px] text-[var(--text-faint)]">{r.note}</p>
    </section>
  );
};

export default RecapSection;

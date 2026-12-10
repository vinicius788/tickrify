import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import OnboardingQuiz, { readQuizState } from '@/components/dashboard/OnboardingQuiz';
import { track } from '@/lib/analytics';
import { formatAlertLevel, formatUtcTime, useAlertActions, useSaveWatchAssets, useWatchAssetAlert, useWatchAssets, type DayLevel, type WatchAsset } from '@/lib/setups';

const DATE_LOCALES: Record<string, string> = {
  pt: 'pt-BR', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ja: 'ja-JP',
};
const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));

/**
 * "My assets" no topo do inicio (10/11/2026): a pessoa escolhe os ativos uma
 * vez e ve os niveis do dia de cada um, calculados so pelo codigo das velas
 * reais. Motivo para abrir o painel sem gastar analise. Conta travada ou
 * servidor fora: o bloco nao aparece.
 */
const MyAssets = ({ base, newAccount = false }: { base: string; newAccount?: boolean }) => {
  const { t, language } = useLanguage();
  const a = t.assets;
  const locale = DATE_LOCALES[language] ?? 'en-US';
  const query = useWatchAssets(true);
  const save = useSaveWatchAssets();
  const alert = useWatchAssetAlert();
  const { seen } = useAlertActions();
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [timeframe, setTimeframe] = useState('15m');
  const [quiz, setQuiz] = useState(readQuizState);
  const data = query.data;
  // Resposta sem a lista (servidor antigo durante o deploy): o bloco nao aparece.
  if (!data || !Array.isArray(data.assets)) return null;

  const startEdit = () => {
    setPicked(data.assets.map((asset) => asset.symbol));
    setTimeframe(data.timeframe);
    save.reset();
    setEditing(true);
  };
  // Conta nova, sem lista e sem analise: o quiz monta o painel (uma vez por aparelho).
  if (newAccount && !quiz.done && !editing && data.assets.length === 0) {
    return <OnboardingQuiz data={data} onDone={() => setQuiz(readQuizState())} />;
  }
  const quizLine = newAccount && quiz.pain
    ? quiz.pain === 'miss'
      ? (quiz.alertsOn ? t.quiz.doneMiss : t.quiz.doneMissOff)
      : { late: t.quiz.doneLate, stop: t.quiz.doneStop, over: t.quiz.doneOver }[quiz.pain]
    : null;
  const picking = editing || data.assets.length === 0;
  const chosen = picked;
  const options = [...new Set([...data.suggested, ...chosen])];
  const toggle = (symbol: string) =>
    setPicked((current) => (current.includes(symbol) ? current.filter((s) => s !== symbol) : current.length >= data.maxAssets ? current : [...current, symbol]));
  const submit = () =>
    save.mutate({ symbols: chosen, timeframe }, {
      onSuccess: () => {
        track('watch_assets_saved', { count: chosen.length, timeframe });
        setEditing(false);
      },
    });

  const chip = (active: boolean) =>
    `rounded-full border px-3.5 py-1.5 text-sm transition-colors ${
      active
        ? 'border-transparent bg-[var(--inverse-bg)] text-[var(--inverse-fg)]'
        : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)]'
    }`;
  const card = 'rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5';

  if (picking) {
    return (
      <section className={card} aria-labelledby="my-assets-title">
        <h2 id="my-assets-title" className="tk-stat-label mb-1">{a.title}</h2>
        <p className="mb-4 text-sm text-[var(--text-secondary)]">{fill(a.sub, { max: data.maxAssets })}</p>
        <div className="mb-4 flex flex-wrap gap-2">
          {options.map((symbol) => (
            <button key={symbol} type="button" aria-pressed={chosen.includes(symbol)} onClick={() => toggle(symbol)} className={chip(chosen.includes(symbol))}>
              {symbol}
            </button>
          ))}
        </div>
        <p className="tk-meta mb-2">{a.timeframe}</p>
        <div role="radiogroup" aria-label={a.timeframe} className="mb-4 flex flex-wrap gap-2">
          {data.timeframes.map((tf) => (
            <button key={tf} type="button" role="radio" aria-checked={timeframe === tf} onClick={() => setTimeframe(tf)} className={chip(timeframe === tf)}>
              {tf}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="tk-meta tabular-nums">{fill(a.count, { n: chosen.length, max: data.maxAssets })}</span>
          <div className="flex gap-2">
            {editing ? (
              <button key="cancel" type="button" onClick={() => setEditing(false)} className="rounded-lg border border-[var(--border-default)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--fill-2)]">
                {a.cancel}
              </button>
            ) : null}
            <button
              key="save"
              type="button"
              onClick={submit}
              disabled={save.isPending || (!editing && chosen.length === 0)}
              className="rounded-lg bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <span key={save.isPending ? 'saving' : 'save'}>{save.isPending ? a.saving : a.save}</span>
            </button>
          </div>
        </div>
        {save.isError ? (
          <p role="status" className="mt-3 text-sm" style={{ color: 'var(--signal-sell)' }}>{a.failed}</p>
        ) : null}
      </section>
    );
  }

  const trendText = { uptrend: a.up, downtrend: a.down, range: a.range } as const;
  const trendDot = { uptrend: 'var(--signal-buy)', downtrend: 'var(--signal-sell)', range: 'var(--text-faint)' } as const;
  const pct = (value: DayLevel) => `${value.pct > 0 ? '+' : ''}${value.pct.toLocaleString(locale, { maximumFractionDigits: 2 })}%`;
  // Card do modelo (Dashboard.dc.html): ativo e tendencia, preco, nivel acima e abaixo, Alert e Analyze.
  const levelLine = (label: string, value: DayLevel | null, watched: number | null) => (
    <span className="flex items-baseline justify-between gap-1.5">
      <span>{label}</span>
      {value ? (
        <span key="v" className="tabular-nums text-[var(--text-primary)]">
          {formatAlertLevel(value.price, locale)} <span className="text-[var(--text-faint)]">{pct(value)}</span>
          {watched !== null ? (
            <span key="w" role="img" aria-label={fill(a.alertAt, { level: formatAlertLevel(watched, locale) })} title={fill(a.alertAt, { level: formatAlertLevel(watched, locale) })} className="ml-1 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: 'var(--signal-hold)' }} />
          ) : null}
        </span>
      ) : (
        <span key="none" className="text-[var(--text-faint)]">{a.none}</span>
      )}
    </span>
  );
  const cell = (asset: WatchAsset) => {
    const alerts = asset.alerts ?? [];
    const active = alerts.filter((item) => item.status === 'active');
    const reached = alerts.filter((item) => item.status === 'triggered');
    const on = active.length > 0;
    const watchedAt = (side: 'above' | 'below') => active.find((item) => item.side === side)?.level ?? null;
    const canAlert = data.alertsAvailable === true && Boolean(asset.levels && (asset.levels.above || asset.levels.below));
    const busy = alert.isPending && alert.variables?.symbol === asset.symbol;
    const analyzeUrl = `${base}/new?asset=${encodeURIComponent(asset.symbol)}`;
    const btn = 'flex-1 rounded-[9px] border px-1 py-2 text-center text-xs font-semibold transition-colors disabled:opacity-50';
    return (
      <li key={asset.symbol} className="flex flex-col rounded-[14px] border border-[var(--border-subtle)] bg-[var(--fill-1)] p-3">
        <div className="flex items-center justify-between gap-1.5">
          <span className="truncate text-sm font-bold text-[var(--text-primary)]">{asset.symbol}</span>
          {asset.levels?.trend ? (
            <span key="trend" className="inline-flex shrink-0 items-center gap-[5px] text-[11px] font-semibold text-[var(--text-secondary)]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: trendDot[asset.levels.trend] }} aria-hidden />
              {trendText[asset.levels.trend]}
            </span>
          ) : null}
        </div>
        {asset.levels ? (
          <div key="lv" className="contents">
            <div className="mt-1.5 flex items-baseline justify-between gap-1.5">
              <span className="text-lg font-semibold tabular-nums tracking-[-0.02em] text-[var(--text-primary)]">{formatAlertLevel(asset.levels.price, locale)}</span>
              <span className="text-[10px] tabular-nums text-[var(--text-faint)]">{formatUtcTime(new Date(asset.levels.candleAt).toISOString())}</span>
            </div>
            <div className="mt-2 flex flex-col gap-[3px] text-[11px] text-[var(--text-secondary)]">
              {levelLine(a.above, asset.levels.above, watchedAt('above'))}
              {levelLine(a.below, asset.levels.below, watchedAt('below'))}
            </div>
          </div>
        ) : null}
        {reached.map((item) => (
          <div key={item.id} role="status" className="mt-2 rounded-[10px] bg-[var(--fill-2)] px-2.5 py-2 text-[11px] font-medium tabular-nums text-[var(--text-primary)]">
            <p>{fill(a.alertReached, { level: formatAlertLevel(item.level, locale), time: item.triggeredAt ? formatUtcTime(item.triggeredAt) : '' })}</p>
            <div className="mt-1.5 flex gap-1.5">
              <Link
                to={`${analyzeUrl}&alert=${encodeURIComponent(item.id)}`}
                onClick={() => track('setup_alert_update_clicked', { alertId: item.id, setupId: null, surface: 'assets' })}
                className={`${btn} border-transparent bg-[var(--inverse-bg)] text-[var(--inverse-fg)] hover:opacity-90`}
              >
                {a.analyze}
              </Link>
              <button type="button" onClick={() => seen.mutate(item.id, { onSuccess: () => query.refetch() })} className={`${btn} border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)]`}>
                {a.alertDismiss}
              </button>
            </div>
          </div>
        ))}
        {alert.isError && alert.variables?.symbol === asset.symbol ? (
          <p key="err" role="status" className="mt-2 text-[11px]" style={{ color: 'var(--signal-sell)' }}>{a.alertFailed}</p>
        ) : null}
        {asset.status !== 'ok' ? <p key="st" className="mt-2 text-[11px] text-[var(--text-faint)]">{asset.status === 'stale' ? a.stale : a.unavailable}</p> : null}
        {asset.reference && asset.levels ? <p key="ref" className="mt-2 text-[11px] text-[var(--text-faint)]">{a.reference}</p> : null}
        <div className="mt-auto flex gap-1.5 pt-2.5">
          {canAlert || on ? (
            <button
              type="button"
              aria-pressed={on}
              disabled={busy}
              title={on ? a.alertHint : undefined}
              onClick={() => {
                track('watch_asset_alert_toggled', { symbol: asset.symbol, on: !on });
                alert.mutate({ symbol: asset.symbol, on: !on });
              }}
              className={`${btn} ${on ? 'border-transparent bg-[var(--inverse-bg)] text-[var(--inverse-fg)]' : 'border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--fill-2)]'}`}
            >
              <span key={on ? 'on' : 'off'}>{on ? a.alertOn : a.alertOff}</span>
            </button>
          ) : null}
          <Link
            to={analyzeUrl}
            onClick={() => track('watch_assets_analyze_clicked', { symbol: asset.symbol })}
            className={`${btn} border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--fill-2)]`}
          >
            {a.analyze}
          </Link>
        </div>
      </li>
    );
  };
  // Grade do modelo sem vaga vazia: abaixo do teto, o "Add asset" ocupa o resto da fileira
  // (4 colunas no computador, 2 no celular); fileira cheia nao ganha o cartao (fica o Edit assets);
  // no teto, 6 ativos viram 3 por fileira.
  const count = data.assets.length;
  const canAdd = count < data.maxAssets && count % 4 !== 0;
  const lgRest = (4 - (count % 4)) % 4;
  const lgCols = count >= data.maxAssets && count % 4 !== 0 && count % 3 === 0 ? 'lg:grid-cols-3' : 'lg:grid-cols-4';
  const addSpan = `${count % 2 === 0 ? 'col-span-2' : 'col-span-1'} ${lgRest === 3 ? 'lg:col-span-3' : lgRest === 2 ? 'lg:col-span-2' : 'lg:col-span-1'}`;
  const anyOn = data.assets.some((asset) => (asset.alerts ?? []).some((item) => item.status === 'active'));

  return (
    <section className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-[18px] py-4" aria-labelledby="my-assets-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h2 id="my-assets-title" className="inline text-sm font-semibold text-[var(--text-primary)]">{a.title}</h2>
          <span className="ml-2.5 text-xs text-[var(--text-faint)]">{fill(a.meta, { tf: data.timeframe })}</span>
        </div>
        <button
          type="button"
          onClick={() => {
            track('watch_assets_edit_clicked', {});
            startEdit();
          }}
          className="text-xs text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]"
        >
          {a.edit}
        </button>
      </div>
      {quizLine ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[14px] bg-[var(--fill-2)] px-4 py-3">
          <p className="min-w-0 flex-1 text-sm text-[var(--text-primary)]">{quizLine}</p>
          <Link
            to={`${base}/new${data.assets[0] ? `?asset=${encodeURIComponent(data.assets[0].symbol)}` : ''}`}
            onClick={() => track('onboarding_quiz_cta_clicked', { pain: quiz.pain })}
            className="rounded-[10px] bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] hover:opacity-90"
          >
            {t.quiz.cta}
          </Link>
        </div>
      ) : null}
      <ul className={`mt-3 grid grid-cols-2 gap-2 ${lgCols}`}>
        {data.assets.map(cell)}
        {canAdd ? (
          <li key="add" className={`${addSpan} flex`}>
            <button
              type="button"
              onClick={() => {
                track('watch_assets_edit_clicked', {});
                startEdit();
              }}
              className="flex min-h-[132px] w-full flex-col items-center justify-center gap-1.5 rounded-[14px] border border-dashed border-[var(--border-default)] text-sm font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {a.add}
            </button>
          </li>
        ) : null}
      </ul>
      {anyOn ? <p key="hint" className="mt-2.5 text-[11px] text-[var(--text-faint)]">{a.alertHint}</p> : null}
    </section>
  );
};

export default MyAssets;

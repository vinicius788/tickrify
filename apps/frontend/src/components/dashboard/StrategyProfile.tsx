import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sliders } from 'lucide-react';
import EmptyState, { ErrorState, LoadingState } from '@/components/dashboard/EmptyState';
import { APIError, useAPIClient, type RiskProfile, type StrategyProfileDto } from '@/lib/api';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { formatNumber } from '@/lib/i18n';

/**
 * Tela do perfil de estratégia (Tarefa 6 do plano de perfil).
 *
 * Arquivo próprio, não dentro do `DashboardPage.tsx`: o painel já passa de
 * mil linhas, e um formulário com seis grupos de campos só pioraria isso.
 * Mesmo padrão de `MyTrades.tsx`/`JournalCalendar.tsx` (componente próprio em
 * `components/dashboard/`, navegação por `activeView`, sem rota nova).
 *
 * REGRA DE SEGURANÇA (não é preferência de interface): nenhum campo de texto
 * livre. O conteúdo deste perfil entra no prompt do motor
 * (`buildStrategyBlock`, backend), e texto livre do usuário ali é injeção de
 * prompt — o alvo mais valioso do ataque é a taxa de abstenção (39%), o maior
 * diferencial medido do produto e a base da página pública `/accuracy`. Por
 * isso todo campo abaixo é multipla escolha fechada ou número limitado.
 *
 * As opções batem EXATAMENTE com a whitelist do backend
 * (`apps/backend/src/common/strategy/strategy-profile.ts`), copiadas de lá e
 * não do brief da tarefa. Um valor que exista aqui e não lá é descartado em
 * silêncio por `sanitizeStrategyProfile`, e o usuário veria a opção marcada
 * sumir sozinha depois de salvar.
 */

export const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const;
const SESSIONS = ['asian', 'london', 'new_york', 'overlap'] as const;
const INSTRUMENTS = ['crypto', 'forex', 'metals', 'indices', 'stocks'] as const;
const SETUPS = ['breakout', 'pullback', 'reversal', 'range', 'trend_continuation'] as const;
const DIRECTIONS = ['long', 'short', 'both'] as const;

type Direction = (typeof DIRECTIONS)[number];

const RISK_PROFILES = ['conservative', 'balanced', 'aggressive'] as const;

const MIN_RR = 1;
const MAX_RR = 10;

const EMPTY_PROFILE: StrategyProfileDto = {
  timeframes: [],
  sessions: [],
  instruments: [],
  setups: [],
  direction: 'both',
  minRiskReward: MIN_RR,
};

function toggle(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

interface ChipGroupProps {
  label: string;
  values: readonly string[];
  selected: string[];
  labelFor: (value: string) => string;
  onToggle: (value: string) => void;
}

const ChipGroup = ({ label, values, selected, labelFor, onToggle }: ChipGroupProps) => (
  <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
    <div className="text-sm font-semibold text-[var(--text-primary)]">{label}</div>
    <div className="mt-2.5 flex flex-wrap gap-1.5">
      {values.map((value) => {
        const active = selected.includes(value);
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            onClick={() => onToggle(value)}
            className={`rounded-full border px-3.5 py-2 text-[13px] font-medium transition-colors ${
              active
                ? 'border-transparent bg-[var(--inverse-bg)] text-[var(--inverse-fg)]'
                : 'border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--fill-2)]'
            }`}
          >
            {labelFor(value)}
          </button>
        );
      })}
    </div>
  </div>
);

const StrategyProfile = () => {
  const navigate = useNavigate();
  const { t, language } = useLanguage();
  const st = t.strategy;
  const { getStrategy, saveStrategy } = useAPIClient();

  const [loading, setLoading] = useState(true);
  const [paid, setPaid] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [profile, setProfile] = useState<StrategyProfileDto>(EMPTY_PROFILE);
  const [riskProfile, setRiskProfile] = useState<RiskProfile>('balanced');
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError(false);
      try {
        const res = await getStrategy();
        if (cancelled) return;
        setPaid(res.paid);
        if (res.profile) setProfile(res.profile);
        if (res.riskProfile) setRiskProfile(res.riskProfile);
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const sessionLabel = (v: string): string => {
    switch (v) {
      case 'asian': return st.sessionAsian;
      case 'london': return st.sessionLondon;
      case 'new_york': return st.sessionNewYork;
      case 'overlap': return st.sessionOverlap;
      default: return v;
    }
  };

  const instrumentLabel = (v: string): string => {
    switch (v) {
      case 'crypto': return st.instrumentCrypto;
      case 'forex': return st.instrumentForex;
      case 'metals': return st.instrumentMetals;
      case 'indices': return st.instrumentIndices;
      case 'stocks': return st.instrumentStocks;
      default: return v;
    }
  };

  const setupLabel = (v: string): string => {
    switch (v) {
      case 'breakout': return st.setupBreakout;
      case 'pullback': return st.setupPullback;
      case 'reversal': return st.setupReversal;
      case 'range': return st.setupRange;
      case 'trend_continuation': return st.setupTrendContinuation;
      default: return v;
    }
  };

  const directionLabel = (v: Direction): string => {
    switch (v) {
      case 'long': return st.directionLong;
      case 'short': return st.directionShort;
      default: return st.directionBoth;
    }
  };

  const riskLabel = (v: RiskProfile): string =>
    v === 'conservative' ? st.riskConservative : v === 'aggressive' ? st.riskAggressive : st.riskBalanced;
  const riskHint = (v: RiskProfile): string =>
    v === 'conservative' ? st.riskConservativeHint : v === 'aggressive' ? st.riskAggressiveHint : st.riskBalancedHint;

  const handleSave = async () => {
    setSaving(true);
    setSaveMessage(null);
    setSaveErrorMessage(null);
    try {
      const res = await saveStrategy({ ...profile, riskProfile });
      if (res.profile) {
        setProfile(res.profile);
      }
      if (res.riskProfile) setRiskProfile(res.riskProfile);
      setSaveMessage(st.saved);
    } catch (error) {
      setSaveErrorMessage(error instanceof APIError ? error.message : st.saveError);
    } finally {
      setSaving(false);
    }
  };

  const header = (
    <div className="min-w-0">
      <p className="text-[13px] text-[var(--text-secondary)]">{t.nav.strategy}</p>
      <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">{st.title}</h1>
    </div>
  );

  if (loading) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
          <LoadingState label={st.loading} />
        </div>
      </div>
    );
  }

  // Sem carregar o perfil, o formulario nao aparece: salvar os valores padrao apagaria o que a pessoa ja tinha.
  if (loadError) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
          <ErrorState title={t.common.loadFailedTitle} description={st.loadError} retryLabel={t.common.retry} onRetry={() => setAttempt((n) => n + 1)} />
        </div>
      </div>
    );
  }

  if (!paid) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
          <EmptyState
            icon={Sliders}
            title={st.emptyTitle}
            description={st.emptyDesc}
            ctaLabel={st.emptyCta}
            onCta={() => navigate('/dashboard/plans')}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {header}
      <p className="mt-2.5 max-w-[720px] text-sm leading-relaxed text-[var(--text-secondary)]">{st.subtitle}</p>


      <div className="mt-4 grid gap-2.5 md:grid-cols-2">
        <ChipGroup
          label={st.instrumentsLabel}
          values={INSTRUMENTS}
          selected={profile.instruments}
          labelFor={instrumentLabel}
          onToggle={(v) => setProfile((p) => ({ ...p, instruments: toggle(p.instruments, v) }))}
        />
        <ChipGroup
          label={st.timeframesLabel}
          values={TIMEFRAMES}
          selected={profile.timeframes}
          labelFor={(v) => v}
          onToggle={(v) => setProfile((p) => ({ ...p, timeframes: toggle(p.timeframes, v) }))}
        />
        <ChipGroup
          label={st.sessionsLabel}
          values={SESSIONS}
          selected={profile.sessions}
          labelFor={sessionLabel}
          onToggle={(v) => setProfile((p) => ({ ...p, sessions: toggle(p.sessions, v) }))}
        />
        <ChipGroup
          label={st.setupsLabel}
          values={SETUPS}
          selected={profile.setups}
          labelFor={setupLabel}
          onToggle={(v) => setProfile((p) => ({ ...p, setups: toggle(p.setups, v) }))}
        />
      </div>

      <div className="mt-2.5 grid gap-2.5 md:grid-cols-2">
        <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="text-sm font-semibold text-[var(--text-primary)]">{st.directionLabel}</div>
          <div className="mt-2.5 flex rounded-xl bg-[var(--fill-2)] p-[3px]">
            {DIRECTIONS.map((value) => {
              const active = profile.direction === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setProfile((p) => ({ ...p, direction: value }))}
                  className={`flex-1 rounded-[10px] px-3 py-2 text-[13px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {directionLabel(value)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          {/* Controle do Strategy.dc.html (09/12): slider de 1 a 10, passo 0,1; o valor salvo e o mesmo. */}
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="strategy-min-rr" className="text-sm font-semibold text-[var(--text-primary)]">{st.minRiskRewardLabel}</label>
            <span data-testid="strategy-min-rr-value" className="tabular-nums text-sm font-semibold text-[var(--text-primary)]">
              {`1:${formatNumber(profile.minRiskReward, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })}`}
            </span>
          </div>
          <input
            id="strategy-min-rr"
            type="range"
            min={MIN_RR}
            max={MAX_RR}
            step={0.1}
            value={profile.minRiskReward}
            onChange={(e) => {
              const raw = Number(e.target.value);
              const clamped = Number.isFinite(raw) ? Math.min(MAX_RR, Math.max(MIN_RR, Math.round(raw * 10) / 10)) : MIN_RR;
              setProfile((p) => ({ ...p, minRiskReward: clamped }));
            }}
            className="mt-3 w-full cursor-pointer accent-[var(--text-primary)]"
          />
          <p className="mt-1.5 text-xs text-[var(--text-secondary)]">{st.minRrHint}</p>
        </div>
      </div>

      <div className="mt-2.5 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
        <div className="text-sm font-semibold text-[var(--text-primary)]">{st.riskLabel}</div>
        <div className="mt-2.5 grid gap-2 sm:grid-cols-3">
          {RISK_PROFILES.map((value) => {
            const active = riskProfile === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                onClick={() => setRiskProfile(value)}
                className={`rounded-[14px] border p-3.5 text-left transition-colors ${
                  active
                    ? 'border-transparent bg-[var(--inverse-bg)] text-[var(--inverse-fg)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--fill-2)]'
                }`}
              >
                <span className="block text-[15px] font-semibold">{riskLabel(value)}</span>
                <span className="mt-1 block text-xs leading-snug opacity-75">{riskHint(value)}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-3.5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="rounded-[14px] bg-[var(--inverse-bg)] px-6 py-3.5 text-[15px] font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          <span key={saving ? 'saving' : 'save'}>{saving ? st.saving : st.save}</span>
        </button>
        {saveMessage && <span className="text-sm font-semibold text-[var(--accent-green)]">{saveMessage}</span>}
        {saveErrorMessage && <span className="text-sm text-[var(--tone-down-3)]">{saveErrorMessage}</span>}
      </div>
    </div>
  );
};

export default StrategyProfile;

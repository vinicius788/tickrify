import { useEffect, useState } from "react";
import { Check, Gift } from "lucide-react";
import { Link } from "react-router-dom";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { track } from "@/lib/analytics";
import { loadOwnReferral, referralLink, useOwnReferral } from "@/lib/referral";

/**
 * "Indique e ganhe" nas Configuracoes (02/12/2026): link proprio, copiar e o
 * placar. As regras de verdade moram no servidor (referral-rewards.ts); o
 * texto daqui le os numeros que ele devolve.
 */
const ReferralCard = ({ getToken, className }: { getToken: () => Promise<string | null>; className: string }) => {
  const { t } = useLanguage();
  const s = t.settings.referral;
  const referral = useOwnReferral();
  const [failed, setFailed] = useState(false);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    // Abre sempre com o placar atualizado.
    void loadOwnReferral(getToken, true).then((data) => setFailed(!data));
  }, [getToken]);

  if (referral?.affiliate) {
    return (
      <section className={className} aria-labelledby="settings-referral">
        <h2 id="settings-referral" className="text-[15px] font-bold tracking-[-0.01em] text-[var(--text-primary)] mb-1">{s.title}</h2>
        <p className="text-sm text-[var(--text-secondary)]">
          <Link to="/dashboard/affiliate" className="underline underline-offset-2 hover:text-[var(--text-primary)]">{s.affiliate}</Link>
        </p>
      </section>
    );
  }

  const code = referral?.code ?? null;
  const link = code ? referralLink(code) : null;

  const onCopy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(`https://${link}`);
      setCopy('copied');
      track('referral_link_copied', { surface: 'settings' });
    } catch {
      setCopy('failed');
    }
  };

  const stats = referral?.stats;
  const rules = referral?.rules;

  return (
    <section className={className} aria-labelledby="settings-referral">
      <div className="mb-4 flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--inverse-bg)] text-[var(--inverse-fg)]" aria-hidden="true">
          <Gift className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <h2 id="settings-referral" className="text-[15px] font-bold tracking-[-0.01em] text-[var(--text-primary)]">{s.title}</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">{s.sub}</p>
        </div>
      </div>

      {link ? (
        <div key="link" className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label className="sr-only" htmlFor="referral-link">{s.linkLabel}</label>
          <input
            id="referral-link"
            readOnly
            value={link}
            onFocus={(e) => e.currentTarget.select()}
            className="h-10 min-w-0 flex-1 rounded-[10px] border-0 bg-[var(--fill-2)] px-3 text-base tabular-nums text-[var(--text-primary)] outline-none md:text-sm"
          />
          <button
            type="button"
            onClick={() => void onCopy()}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-[10px] bg-[var(--inverse-bg)] px-4 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90"
          >
            {copy === 'copied' ? <Check className="h-4 w-4" /> : null}
            <span key={copy}>{copy === 'copied' ? s.copied : s.copy}</span>
          </button>
        </div>
      ) : failed ? (
        <p key="failed" role="status" className="text-sm text-[var(--signal-sell)]">{s.loadFailed}</p>
      ) : null}

      {copy === 'failed' ? (
        <p key="copy-failed" role="status" className="mt-2 text-sm text-[var(--signal-sell)]">{s.copyFailed}</p>
      ) : null}

      {stats ? (
        <dl key="stats" className="mt-2.5 grid grid-cols-3 gap-2">
          {([
            ['subscribed', s.statSubscribed, stats.subscribed],
            ['waiting', s.statWaiting, stats.waiting],
            ['months', s.statMonths, stats.monthsEarned],
          ] as const).map(([key, label, value]) => (
            <div key={key} className="flex flex-col-reverse items-center rounded-xl bg-[var(--fill-2)] px-2 py-3.5 text-center">
              <dt className="mt-1 text-[11px] text-[var(--text-secondary)]">{label}</dt>
              <dd className="tk-display text-[22px] font-bold tabular-nums text-[var(--text-primary)]">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {stats && stats.monthsHeld > 0 ? (
        <p key="held" className="mt-3 text-sm text-[var(--text-secondary)]">{s.held.replace('{n}', String(stats.monthsHeld))}</p>
      ) : null}

      {rules ? (
        <p key="rules" className="mt-4 text-xs leading-relaxed text-[var(--text-secondary)]">
          {s.rules
            .replace('{days}', String(rules.holdDays))
            .replace('{analysisDays}', String(rules.minAnalysisDays))
            .replace('{max}', String(rules.maxRewardsPerYear))}
        </p>
      ) : null}
    </section>
  );
};

export default ReferralCard;

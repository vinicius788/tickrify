import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { buildApiUrl } from "@/lib/api";

type Ritual = 'weeklyDigest' | 'premarketLevels';
type Prefs = Record<Ritual, boolean>;

/**
 * Rituais (02/12/2026): resumo semanal no domingo a noite e niveis do dia na
 * abertura do mercado. Ligados por padrao; a escolha fica na conta
 * (/auth/preferences, o evento ritual_toggled sai do servidor). Cada estado
 * num elemento com `key` (Google Translate derruba texto solto que muda).
 */
const RitualsCard = ({ getToken, className }: { getToken: () => Promise<string | null>; className: string }) => {
  const { t } = useLanguage();
  const s = t.settings;
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [busy, setBusy] = useState<Ritual | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch(buildApiUrl('/api/auth/preferences'), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<Prefs>;
      setPrefs({ weeklyDigest: data.weeklyDigest !== false, premarketLevels: data.premarketLevels !== false });
    } catch {
      /* sem resposta: o card fica desabilitado */
    }
  }, [getToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (ritual: Ritual) => {
    if (!prefs) return;
    const next = !prefs[ritual];
    setBusy(ritual);
    setFailed(false);
    setPrefs({ ...prefs, [ritual]: next });
    try {
      const token = await getToken();
      if (!token) throw new Error('no token');
      const res = await fetch(buildApiUrl('/api/auth/preferences'), {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ [ritual]: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setPrefs((current) => (current ? { ...current, [ritual]: !next } : current));
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  const rows: Array<{ id: Ritual; title: string; sub: string }> = [
    { id: 'weeklyDigest', title: s.ritualWeeklyTitle, sub: s.ritualWeeklySub },
    { id: 'premarketLevels', title: s.ritualPremarketTitle, sub: s.ritualPremarketSub },
  ];

  return (
    <section className={className} aria-labelledby="settings-rituals">
      <h2 id="settings-rituals" className="text-[15px] font-bold tracking-[-0.01em] text-[var(--text-primary)] mb-1">
        {s.ritualsTitle}
      </h2>
      <p className="mb-4 text-sm text-[var(--text-secondary)]">{s.ritualsSub}</p>
      <ul className="flex flex-col gap-4">
        {rows.map((row) => {
          const on = prefs?.[row.id] ?? true;
          return (
            <li key={row.id} className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--text-primary)]">{row.title}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">{row.sub}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={row.title}
                disabled={!prefs || busy !== null}
                onClick={() => void toggle(row.id)}
                className={`inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
                  on
                    ? 'border-transparent bg-[var(--inverse-bg)] text-[var(--inverse-fg)]'
                    : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--fill-2)]'
                }`}
              >
                <span key={on ? 'on' : 'off'}>{on ? s.ritualOn : s.ritualOff}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {failed ? (
        <p role="status" className="mt-3 text-sm" style={{ color: 'var(--signal-sell)' }}>
          {s.actionFailed}
        </p>
      ) : null}
    </section>
  );
};

export default RitualsCard;

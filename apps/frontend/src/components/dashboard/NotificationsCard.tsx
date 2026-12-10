import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Bell, ExternalLink, Send, Smartphone, Sun } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { buildApiUrl } from "@/lib/api";
import { track } from "@/lib/analytics";
import { usePush } from "@/lib/push";

/**
 * Card de avisos das Configuracoes (Settings.dc.html, 10/12/2026): Telegram,
 * notificacao no celular, resumo semanal e niveis do dia, uma linha com icone
 * cada. Juntou o TelegramCard (10/11), o PushCard (30/11) e o RitualsCard
 * (02/12) sem mudar chamada nem evento. Cada estado que mude num elemento com
 * `key` (Google Translate derruba texto solto que muda).
 */

type GetToken = () => Promise<string | null>;

const secondary = "inline-flex items-center gap-2 rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-2 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60";
const primary = "inline-flex items-center gap-2 rounded-[10px] bg-[var(--inverse-bg)] px-3.5 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60";

function Row({ icon, title, sub, actions, children }: { icon: ReactNode; title: string; sub: string; actions?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex flex-col gap-3 border-b border-[var(--border-subtle)] py-4 first:pt-0 last:border-b-0 last:pb-0 sm:flex-row sm:items-start">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--fill-2)] text-[var(--text-primary)]" aria-hidden="true">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[var(--text-primary)]">{title}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">{sub}</p>
          {children}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2 pl-12 sm:pl-0">{actions}</div> : null}
    </li>
  );
}

function Switch({ on, label, disabled, onClick }: { on: boolean; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${
        on ? 'bg-[var(--inverse-bg)]' : 'bg-[var(--fill-5)]'
      }`}
    >
      <span
        className={`absolute top-0.5 h-6 w-6 rounded-full bg-[var(--bg-card)] shadow-sm transition-[left] ${on ? 'left-[22px]' : 'left-0.5'}`}
        aria-hidden="true"
      />
    </button>
  );
}

function Failed() {
  const { t } = useLanguage();
  return (
    <p role="status" className="mt-2 text-xs" style={{ color: 'var(--signal-sell)' }}>
      {t.settings.actionFailed}
    </p>
  );
}

type TelegramStatus = { available: boolean; linked: boolean; botUsername: string | null };

async function call<T>(getToken: GetToken, method: 'GET' | 'POST' | 'DELETE', path: string): Promise<T> {
  const token = await getToken();
  if (!token) throw new Error('no token');
  const res = await fetch(buildApiUrl(path), { method, headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

/**
 * Alertas pelo Telegram: so aparece com o bot configurado no servidor. Ligar =
 * abrir o bot pelo link com o codigo da conta e tocar em Start; a tela confere
 * de novo quando a pessoa volta para a aba.
 */
export function TelegramRow({ getToken }: { getToken: GetToken }) {
  const { t } = useLanguage();
  const s = t.settings;
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const next = await call<TelegramStatus>(getToken, 'GET', '/api/telegram/status');
      setStatus(next);
      if (next.linked) setLink(null);
    } catch {
      setStatus((current) => current);
    }
  }, [getToken]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!link) return;
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [link, refresh]);

  if (!status?.available) return null;

  const run = async (action: 'connect' | 'disconnect') => {
    setBusy(true);
    setFailed(false);
    try {
      if (action === 'connect') {
        track('telegram_connect_clicked', {});
        setLink((await call<{ url: string }>(getToken, 'POST', '/api/telegram/link')).url);
      } else {
        track('telegram_disconnect_clicked', {});
        setStatus(await call<TelegramStatus>(getToken, 'DELETE', '/api/telegram/link'));
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const actions = status.linked ? (
    <button key="disconnect" type="button" onClick={() => void run('disconnect')} disabled={busy} className={secondary}>
      {s.telegramDisconnect}
    </button>
  ) : link ? (
    <div key="link" className="flex flex-wrap gap-2">
      <a href={link} target="_blank" rel="noreferrer" className={primary}>
        <span>{s.telegramOpen}</span>
        <ExternalLink className="h-3.5 w-3.5" />
      </a>
      <button type="button" onClick={() => void refresh()} className={secondary}>
        {s.telegramCheck}
      </button>
    </div>
  ) : (
    <button key="connect" type="button" onClick={() => void run('connect')} disabled={busy} className={primary}>
      {s.telegramConnect}
    </button>
  );

  return (
    <Row icon={<Send className="h-4 w-4" />} title={s.telegramTitle} sub={status.linked ? s.telegramConnected : s.telegramSub} actions={actions}>
      {link && !status.linked ? <p key="hint" className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">{s.telegramHint}</p> : null}
      {failed ? <Failed /> : null}
    </Row>
  );
}

type PushNotice = 'test_sent' | 'test_none' | 'failed' | null;

/**
 * Notificacao no celular: so aparece com as chaves VAPID no servidor. No
 * iPhone fora da Tela de Inicio ensina a instalar; com a permissao negada,
 * ensina a liberar. A chave liga e desliga neste aparelho.
 */
function PushRow() {
  const { t } = useLanguage();
  const s = t.settings;
  const push = usePush();
  const [notice, setNotice] = useState<PushNotice>(null);
  const { sync, available, support } = push;

  useEffect(() => {
    if (available) void sync();
  }, [available, sync]);

  useEffect(() => {
    if (available && support === 'install_ios') track('push_install_hint_viewed', { surface: 'settings' });
  }, [available, support]);

  if (!push.available) return null;
  const busy = push.enable.isPending || push.disable.isPending || push.test.isPending;
  const canToggle = push.support !== 'install_ios' && push.support !== 'unsupported' && (push.subscribed || !push.denied);

  const toggle = () => {
    setNotice(null);
    if (push.subscribed) push.disable.mutate(undefined, { onError: () => setNotice('failed') });
    else push.enable.mutate('settings', { onError: () => setNotice('failed') });
  };
  const test = () => {
    setNotice(null);
    push.test.mutate(undefined, {
      onSuccess: (res) => setNotice(res.sent > 0 ? 'test_sent' : 'test_none'),
      onError: () => setNotice('failed'),
    });
  };

  const help =
    push.support === 'install_ios' ? s.pushInstallIos
      : push.support === 'unsupported' ? s.pushUnsupported
        : !push.subscribed && push.denied ? s.pushDenied
          : null;
  const noticeText = notice === 'test_sent' ? s.pushTestSent : notice === 'test_none' ? s.pushTestNone : notice === 'failed' ? s.actionFailed : null;

  return (
    <Row
      icon={<Smartphone className="h-4 w-4" />}
      title={s.pushTitle}
      sub={s.pushSub}
      actions={canToggle ? (
        <>
          {push.subscribed ? (
            <button key="test" type="button" onClick={test} disabled={busy} className={secondary}>
              {s.pushTest}
            </button>
          ) : null}
          <Switch on={push.subscribed} label={push.subscribed ? s.pushTitle : s.pushEnable} disabled={busy} onClick={toggle} />
        </>
      ) : null}
    >
      {help ? <p key="help" className="mt-2 text-xs leading-relaxed text-[var(--text-primary)]">{help}</p> : null}
      {noticeText ? (
        <p key={`notice-${notice}`} role="status" className="mt-2 text-xs" style={{ color: notice === 'test_sent' ? 'var(--signal-buy)' : 'var(--signal-sell)' }}>
          {noticeText}
        </p>
      ) : null}
    </Row>
  );
}

type Ritual = 'weeklyDigest' | 'premarketLevels';
type Prefs = Record<Ritual, boolean>;

/**
 * Rituais: resumo semanal no domingo a noite e niveis do dia na abertura do
 * mercado. Ligados por padrao; a escolha fica na conta (/auth/preferences, o
 * evento ritual_toggled sai do servidor).
 */
export function RitualRows({ getToken }: { getToken: GetToken }) {
  const { t } = useLanguage();
  const s = t.settings;
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [busy, setBusy] = useState<Ritual | null>(null);
  const [failed, setFailed] = useState<Ritual | null>(null);

  const load = useCallback(async () => {
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch(buildApiUrl('/api/auth/preferences'), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<Prefs>;
      setPrefs({ weeklyDigest: data.weeklyDigest !== false, premarketLevels: data.premarketLevels !== false });
    } catch {
      /* sem resposta: as chaves ficam desabilitadas */
    }
  }, [getToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (ritual: Ritual) => {
    if (!prefs) return;
    const next = !prefs[ritual];
    setBusy(ritual);
    setFailed(null);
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
      setFailed(ritual);
    } finally {
      setBusy(null);
    }
  };

  const rows: Array<{ id: Ritual; icon: ReactNode; title: string; sub: string }> = [
    { id: 'weeklyDigest', icon: <Bell className="h-4 w-4" />, title: s.ritualWeeklyTitle, sub: s.ritualWeeklySub },
    { id: 'premarketLevels', icon: <Sun className="h-4 w-4" />, title: s.ritualPremarketTitle, sub: s.ritualPremarketSub },
  ];

  return (
    <>
      {rows.map((row) => (
        <Row
          key={row.id}
          icon={row.icon}
          title={row.title}
          sub={row.sub}
          actions={<Switch on={prefs?.[row.id] ?? true} label={row.title} disabled={!prefs || busy !== null} onClick={() => void toggle(row.id)} />}
        >
          {failed === row.id ? <Failed /> : null}
        </Row>
      ))}
    </>
  );
}

const NotificationsCard = ({ getToken, className }: { getToken: GetToken; className: string }) => (
  <section className={className}>
    <ul className="flex flex-col">
      <TelegramRow getToken={getToken} />
      <PushRow />
      <RitualRows getToken={getToken} />
    </ul>
  </section>
);

export default NotificationsCard;

import { useCallback, useEffect, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { buildApiUrl } from "@/lib/api";
import { track } from "@/lib/analytics";
import { createPushSubscription, currentPushSubscription, detectPushSupport, subscriptionBody, type PushSupport } from "@/lib/push";

type Status = { available: boolean; publicKey: string | null; devices: number };
type Notice = 'test_sent' | 'test_none' | 'failed' | null;

async function call<T>(getToken: () => Promise<string | null>, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const token = await getToken();
  if (!token) throw new Error('no token');
  const res = await fetch(buildApiUrl(path), {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

/**
 * Notificacao no celular (30/11/2026). So aparece quando o servidor tem as
 * chaves VAPID. No iPhone fora da Tela de Inicio, ensina a instalar; com a
 * permissao negada, ensina a liberar. Cada estado num elemento com `key`
 * (Google Translate derruba texto solto que muda).
 */
const PushCard = ({ getToken, className }: { getToken: () => Promise<string | null>; className: string }) => {
  const { t } = useLanguage();
  const s = t.settings;
  const [status, setStatus] = useState<Status | null>(null);
  const [support] = useState<PushSupport>(() => detectPushSupport());
  const [subscribed, setSubscribed] = useState(false);
  const [denied, setDenied] = useState(() => support === 'supported' && Notification.permission === 'denied');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await call<Status>(getToken, 'GET', '/api/push/status');
      setStatus(next);
      if (!next.available || support !== 'supported') return;
      const local = await currentPushSubscription();
      setSubscribed(!!local);
      // Aparelho inscrito: reenvia para o servidor (pode ter sido apagado ou trocado de conta).
      if (local) await call<Status>(getToken, 'POST', '/api/push/subscribe', subscriptionBody(local)).then(setStatus).catch(() => undefined);
    } catch {
      setStatus((current) => current);
    }
  }, [getToken, support]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (status?.available && support === 'install_ios') track('push_install_hint_viewed', {});
  }, [status?.available, support]);

  if (!status?.available) return null;

  const enable = async () => {
    if (!status.publicKey) return;
    setBusy(true);
    setNotice(null);
    track('push_enable_clicked', {});
    try {
      const result = await createPushSubscription(status.publicKey);
      if (result === 'denied') {
        setDenied(Notification.permission === 'denied');
        track('push_permission_denied', {});
        return;
      }
      setStatus(await call<Status>(getToken, 'POST', '/api/push/subscribe', subscriptionBody(result)));
      setSubscribed(true);
    } catch {
      setNotice('failed');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setNotice(null);
    track('push_disable_clicked', {});
    try {
      const local = await currentPushSubscription();
      if (local) {
        await call<Status>(getToken, 'DELETE', '/api/push/subscribe', { endpoint: local.endpoint }).then(setStatus).catch(() => undefined);
        await local.unsubscribe();
      }
      setSubscribed(false);
    } catch {
      setNotice('failed');
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setNotice(null);
    track('push_test_clicked', {});
    try {
      const res = await call<{ sent: number }>(getToken, 'POST', '/api/push/test');
      setNotice(res.sent > 0 ? 'test_sent' : 'test_none');
    } catch {
      setNotice('failed');
    } finally {
      setBusy(false);
    }
  };

  const primary = "inline-flex items-center gap-2 rounded-lg bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60";
  const secondary = "inline-flex items-center gap-2 rounded-lg border border-[var(--border-default)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60";
  const noticeText = notice === 'test_sent' ? s.pushTestSent : notice === 'test_none' ? s.pushTestNone : notice === 'failed' ? s.actionFailed : null;

  return (
    <section className={className} aria-labelledby="settings-push">
      <h2 id="settings-push" className="tk-stat-label mb-1">
        {s.pushTitle}
      </h2>
      <p className="mb-4 text-sm text-[var(--text-secondary)]">{s.pushSub}</p>
      {support === 'install_ios' ? (
        <p key="install" className="text-sm leading-relaxed text-[var(--text-primary)]">{s.pushInstallIos}</p>
      ) : support === 'unsupported' ? (
        <p key="unsupported" className="text-sm text-[var(--text-secondary)]">{s.pushUnsupported}</p>
      ) : subscribed ? (
        <div key="on" className="flex flex-wrap items-center gap-3">
          <span className="text-sm" style={{ color: 'var(--signal-buy)' }}>{s.pushEnabled}</span>
          <button type="button" onClick={() => void test()} disabled={busy} className={secondary}>
            <Bell className="h-4 w-4" />
            <span>{s.pushTest}</span>
          </button>
          <button type="button" onClick={() => void disable()} disabled={busy} className={secondary}>
            <BellOff className="h-4 w-4" />
            <span>{s.pushDisable}</span>
          </button>
        </div>
      ) : denied ? (
        <p key="denied" className="text-sm leading-relaxed text-[var(--text-primary)]">{s.pushDenied}</p>
      ) : (
        <button key="enable" type="button" onClick={() => void enable()} disabled={busy} className={primary}>
          <Bell className="h-4 w-4" />
          <span>{s.pushEnable}</span>
        </button>
      )}
      {noticeText ? (
        <p key={`notice-${notice}`} role="status" className="mt-3 text-sm" style={{ color: notice === 'test_sent' ? 'var(--signal-buy)' : 'var(--signal-sell)' }}>
          {noticeText}
        </p>
      ) : null}
    </section>
  );
};

export default PushCard;

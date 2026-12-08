import { useEffect, useState } from "react";
import { Bell, BellOff, X } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { track } from "@/lib/analytics";
import { usePush } from "@/lib/push";

type Notice = 'test_sent' | 'test_none' | 'failed' | null;

const primary = "inline-flex items-center gap-2 rounded-lg bg-[var(--inverse-bg)] px-4 py-2 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60";
const secondary = "inline-flex items-center gap-2 rounded-lg border border-[var(--border-default)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60";

/**
 * Notificacao no celular (30/11/2026). So aparece quando o servidor tem as
 * chaves VAPID. No iPhone fora da Tela de Inicio, ensina a instalar; com a
 * permissao negada, ensina a liberar. Cada estado num elemento com `key`
 * (Google Translate derruba texto solto que muda).
 */
const PushCard = ({ className }: { className: string }) => {
  const { t } = useLanguage();
  const s = t.settings;
  const push = usePush();
  const [notice, setNotice] = useState<Notice>(null);
  const { sync, available, support } = push;

  useEffect(() => {
    if (available) void sync();
  }, [available, sync]);

  useEffect(() => {
    if (available && support === 'install_ios') track('push_install_hint_viewed', { surface: 'settings' });
  }, [available, support]);

  if (!push.available) return null;
  const busy = push.enable.isPending || push.disable.isPending || push.test.isPending;

  const enable = () => {
    setNotice(null);
    push.enable.mutate('settings', { onError: () => setNotice('failed') });
  };
  const disable = () => {
    setNotice(null);
    push.disable.mutate(undefined, { onError: () => setNotice('failed') });
  };
  const test = () => {
    setNotice(null);
    push.test.mutate(undefined, {
      onSuccess: (res) => setNotice(res.sent > 0 ? 'test_sent' : 'test_none'),
      onError: () => setNotice('failed'),
    });
  };

  const noticeText = notice === 'test_sent' ? s.pushTestSent : notice === 'test_none' ? s.pushTestNone : notice === 'failed' ? s.actionFailed : null;

  return (
    <section className={className} aria-labelledby="settings-push">
      <h2 id="settings-push" className="text-[15px] font-bold tracking-[-0.01em] text-[var(--text-primary)] mb-1">
        {s.pushTitle}
      </h2>
      <p className="mb-4 text-sm text-[var(--text-secondary)]">{s.pushSub}</p>
      {push.support === 'install_ios' ? (
        <p key="install" className="text-sm leading-relaxed text-[var(--text-primary)]">{s.pushInstallIos}</p>
      ) : push.support === 'unsupported' ? (
        <p key="unsupported" className="text-sm text-[var(--text-secondary)]">{s.pushUnsupported}</p>
      ) : push.subscribed ? (
        <div key="on" className="flex flex-wrap items-center gap-3">
          <span className="text-sm" style={{ color: 'var(--signal-buy)' }}>{s.pushEnabled}</span>
          <button type="button" onClick={test} disabled={busy} className={secondary}>
            <Bell className="h-4 w-4" />
            <span>{s.pushTest}</span>
          </button>
          <button type="button" onClick={disable} disabled={busy} className={secondary}>
            <BellOff className="h-4 w-4" />
            <span>{s.pushDisable}</span>
          </button>
        </div>
      ) : push.denied ? (
        <p key="denied" className="text-sm leading-relaxed text-[var(--text-primary)]">{s.pushDenied}</p>
      ) : (
        <button key="enable" type="button" onClick={enable} disabled={busy} className={primary}>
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

const INVITE_DISMISSED_KEY = 'tk.pushInviteDismissed';

function inviteDismissed(): boolean {
  try {
    return window.localStorage.getItem(INVITE_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Convite no resultado Watch (30/11/2026): o momento em que a notificacao faz
 * sentido para o trader ("me avisa quando chegar no nivel"). Some quando ja
 * esta ligada, negada, sem suporte ou dispensada neste aparelho.
 */
export function PushInvite() {
  const { t } = useLanguage();
  const w = t.analysis.result.watch;
  const push = usePush();
  const [dismissed, setDismissed] = useState(inviteDismissed);
  const show = push.available && push.known && push.support !== 'unsupported' && !push.subscribed && !push.denied && !dismissed;

  useEffect(() => {
    if (show) track('push_invite_viewed', { support: push.support });
  }, [show, push.support]);

  if (!show) return null;

  const dismiss = () => {
    track('push_invite_dismissed', {});
    try {
      window.localStorage.setItem(INVITE_DISMISSED_KEY, '1');
    } catch {
      /* so nesta sessao */
    }
    setDismissed(true);
  };

  return (
    <div data-testid="push-invite" className="flex w-full items-start gap-3 rounded-lg border border-[var(--border-default)] px-3 py-2.5 sm:basis-full">
      <Bell className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
      {push.support === 'install_ios' ? (
        <p key="ios" className="min-w-0 flex-1 text-sm leading-relaxed text-[var(--text-primary)]">{w.pushInviteIos}</p>
      ) : (
        <div key="enable" className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm leading-relaxed text-[var(--text-primary)]">{w.pushInvite}</p>
          <button
            type="button"
            onClick={() => push.enable.mutate('watch')}
            disabled={push.enable.isPending}
            className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg bg-[var(--inverse-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <span>{t.settings.pushEnable}</span>
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={dismiss}
        aria-label={w.pushInviteDismiss}
        title={w.pushInviteDismiss}
        className="shrink-0 rounded-md p-1 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export default PushCard;

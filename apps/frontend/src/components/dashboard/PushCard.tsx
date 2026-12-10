import { useEffect, useState } from "react";
import { Bell, X } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { track } from "@/lib/analytics";
import { usePush } from "@/lib/push";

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


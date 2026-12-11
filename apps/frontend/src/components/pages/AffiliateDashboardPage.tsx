import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useUser } from '@clerk/clerk-react';
import { useToast } from '@/hooks/use-toast';
import { Copy } from 'lucide-react';
import { AffiliateKit } from '@/components/dashboard/ShareCard';
import { ErrorState, LoadingState } from '@/components/dashboard/EmptyState';
import { track } from '@/lib/analytics';
import { buildAffiliateCaption, type AffiliateCaption, type AffiliateShareData } from '@/lib/share-card';
import {
  AFFILIATE_CODE_PATTERN,
  cleanAffiliateCode,
  formatUsd,
  suggestAffiliateCode,
  useAffiliateDashboard,
  type AffiliateApplication,
  type CommissionStatus,
} from '@/hooks/useAffiliates';

/**
 * Painel do afiliado (/dashboard/affiliate, dentro da area logada: lateral,
 * tema e ilha do celular vem da casca; /affiliate redireciona para ca).
 *
 * So exibe o que o servidor calculou: saldo, comissoes e saques chegam em
 * centavos de USD de /api/affiliates/me. O pedido de saque manda apenas PARA
 * ONDE pagar; o valor e todo o saldo disponivel, decidido no backend.
 * Texto em ingles, como /accuracy: a pagina publica do programa so existe em
 * ingles e o painel segue a mesma lingua.
 */

const STATUS_LABEL: Record<CommissionStatus, string> = {
  PENDING: 'Pending',
  AVAILABLE: 'Available',
  PAID: 'Paid',
  CANCELLED: 'Cancelled',
};

const PLATFORMS: Array<{ value: AffiliateApplication['platform']; label: string }> = [
  { value: 'youtube', label: 'YouTube' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'x', label: 'X (Twitter)' },
  { value: 'telegram', label: 'Telegram' },
  { value: 'discord', label: 'Discord' },
  { value: 'website', label: 'Website or blog' },
  { value: 'other', label: 'Other' },
];

const AUDIENCES: Array<{ value: AffiliateApplication['audience']; label: string }> = [
  { value: 'under_1k', label: 'Under 1,000' },
  { value: '1k_10k', label: '1,000 to 10,000' },
  { value: '10k_50k', label: '10,000 to 50,000' },
  { value: '50k_plus', label: 'More than 50,000' },
];

const inputClass =
  'w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-2.5 text-base text-[var(--text-primary)] outline-none';
const card = 'rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]';
const inkButton =
  'inline-flex items-center justify-center rounded-xl bg-[var(--inverse-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-50';
const smallButton =
  'inline-flex shrink-0 items-center rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]';
const eyebrow = 'mb-2 block text-xs text-[var(--text-secondary)]';
const note = 'text-sm text-[var(--text-secondary)]';
const th = 'px-3 py-2.5 text-left text-xs font-medium text-[var(--text-secondary)]';
const td = 'px-3 py-2.5 tabular-nums text-[var(--text-primary)]';

type CodeState = 'idle' | 'checking' | 'available' | 'taken' | 'invalid' | 'unknown';

const CODE_HINT: Record<CodeState, string> = {
  idle: '',
  checking: 'Checking...',
  available: 'Available.',
  taken: 'This code is already in use. Try another one.',
  invalid: 'Use 4 to 20 letters (A to Z) or numbers.',
  unknown: '',
};

/**
 * Pedido de entrada. So o codigo de cupom e obrigatorio (23/11/2026): vem
 * sugerido com o primeiro nome + o desconto do cupom (ex.: EIGLA10) e a tela
 * diz na hora se ja esta em uso. O resto continua opcional (dono, 13/10/2026);
 * so vai ao servidor o que foi preenchido, e o link, se vier, precisa ser https
 * (JoinAffiliateDto confere o mesmo).
 */
function ApplicationForm({
  sending,
  onSubmit,
  suggestedCode,
  checkCode,
}: {
  sending: boolean;
  onSubmit: (a: AffiliateApplication) => void;
  suggestedCode: string;
  checkCode: (code: string) => Promise<{ available: boolean; reason?: 'invalid' | 'taken' }>;
}) {
  const [code, setCode] = useState(suggestedCode);
  const [edited, setEdited] = useState(false);
  const [codeState, setCodeState] = useState<CodeState>('idle');
  const [platform, setPlatform] = useState<AffiliateApplication['platform'] | ''>('');
  const [url, setUrl] = useState('');
  const [audience, setAudience] = useState<AffiliateApplication['audience'] | ''>('');
  const [note, setNote] = useState('');
  const urlOk = url.trim() === '' || /^https:\/\/[^\s.]+\.[^\s]{2,}$/.test(url.trim());
  const codeOk = AFFILIATE_CODE_PATTERN.test(code) && codeState !== 'taken';

  // O nome e o desconto chegam depois do 1o render: a sugestao acompanha ate a pessoa mexer.
  useEffect(() => {
    if (!edited) setCode(suggestedCode);
  }, [suggestedCode, edited]);

  // Checagem com pausa de 400 ms: a rota tem teto de 20 por minuto.
  useEffect(() => {
    if (!code) return setCodeState('idle');
    if (!AFFILIATE_CODE_PATTERN.test(code)) return setCodeState('invalid');
    setCodeState('checking');
    let live = true;
    const timer = window.setTimeout(() => {
      checkCode(code)
        .then((r) => live && setCodeState(r.available ? 'available' : r.reason === 'invalid' ? 'invalid' : 'taken'))
        .catch(() => live && setCodeState('unknown'));
    }, 400);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // checkCode muda a cada render do hook; o que importa e o codigo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  return (
    <form
      className="mt-4 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!urlOk || !codeOk) return;
        onSubmit({
          couponCode: code,
          ...(platform ? { platform } : {}),
          ...(url.trim() ? { url: url.trim() } : {}),
          ...(audience ? { audience } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        });
      }}
    >
      <label className="block text-sm">
        <span className="mb-1 block text-[var(--text-primary)]">Your coupon code</span>
        <input
          type="text"
          value={code}
          onChange={(e) => {
            setEdited(true);
            setCode(cleanAffiliateCode(e.target.value));
          }}
          maxLength={20}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          aria-describedby="affiliate-code-hint"
          className={`${inputClass} font-mono uppercase`}
        />
        <span id="affiliate-code-hint" className="mt-1 block text-xs text-[var(--text-secondary)]" aria-live="polite">
          <span key={codeState}>{CODE_HINT[codeState] || 'Letters A to Z and numbers, 4 to 20 characters. It is also your link code.'}</span>
        </span>
      </label>
      <p className="text-sm text-[var(--text-secondary)]">Everything below is optional. We already have the email on your account.</p>
      <label className="block text-sm">
        <span className="mb-1 block text-[var(--text-primary)]">Where is your audience? (optional)</span>
        <select value={platform} onChange={(e) => setPlatform(e.target.value as AffiliateApplication['platform'] | '')} className={inputClass}>
          <option value="">Not specified</option>
          {PLATFORMS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-[var(--text-primary)]">Link to your profile, channel or community (optional)</span>
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://"
          maxLength={300}
          className={inputClass}
        />
        {!urlOk ? <span className="mt-1 block text-xs text-[var(--text-secondary)]">Use the full link, starting with https://, or leave it empty.</span> : null}
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-[var(--text-primary)]">How many followers or members? (optional)</span>
        <select value={audience} onChange={(e) => setAudience(e.target.value as AffiliateApplication['audience'] | '')} className={inputClass}>
          <option value="">Not specified</option>
          {AUDIENCES.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-[var(--text-primary)]">Anything you want to tell us? (optional)</span>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
          rows={3}
          placeholder="For example: I post daily gold analysis and would show Tickrify in my weekly live."
          className={inputClass}
        />
      </label>
      <button type="submit" disabled={sending || !urlOk || !codeOk} className={inkButton}>
        {sending ? 'Sending...' : 'Send application'}
      </button>
    </form>
  );
}

const date = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');

function useCopy() {
  const { toast } = useToast();
  return async (value: string, label: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: `${label} copied` });
      return true;
    } catch {
      toast({ title: 'Could not copy. Select the text and copy it manually.' });
      return false;
    }
  };
}

function CopyField({ label, value }: { label: string; value: string }) {
  const copy = useCopy();
  return (
    <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
      <div className="text-xs text-[var(--text-secondary)]">{label}</div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <code className="min-w-0 flex-1 truncate rounded-[10px] bg-[var(--fill-2)] px-3 py-2.5 font-mono text-[13px] text-[var(--text-primary)]">{value}</code>
        <button type="button" onClick={() => void copy(value, label)} className={smallButton}>
          Copy
        </button>
      </div>
    </div>
  );
}

const CAPTIONS: Array<{ kind: AffiliateCaption; label: string; hint: string }> = [
  { kind: 'post', label: 'Post caption', hint: 'For X, Instagram, TikTok or a community post, with the image.' },
  { kind: 'bio', label: 'Bio line', hint: 'For your profile bio or a pinned comment.' },
  { kind: 'dm', label: 'Direct message', hint: 'For when someone asks what you use.' },
];

/** Tres legendas prontas para copiar (o post vem do AffiliateKit). Nada e gravado nem publicado daqui. */
function Captions({ data }: { data: AffiliateShareData }) {
  const copy = useCopy();
  return (
    <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
      <div className="text-sm font-semibold text-[var(--text-primary)]">Captions</div>
      <div className="mt-2.5 flex flex-col gap-2">
        {CAPTIONS.map((c) => {
          const text = buildAffiliateCaption(data, c.kind);
          return (
            <div key={c.kind} className="flex items-start gap-2 rounded-[14px] bg-[var(--fill-2)] p-3">
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold text-[var(--text-secondary)]" title={c.hint}>{c.label}</div>
                <p className="mt-1 whitespace-pre-line text-[13px] text-[var(--text-primary)]">{text}</p>
              </div>
              <button
                type="button"
                onClick={() => void copy(text, c.label).then((ok) => { if (ok) track('affiliate_caption_copied', { kind: c.kind }); })}
                aria-label={`Copy ${c.label.toLowerCase()}`}
                title={`Copy ${c.label.toLowerCase()}`}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const AffiliateDashboardPage = () => {
  const { toast } = useToast();
  const { query, join, requestPayout, checkCode } = useAffiliateDashboard();
  const { user } = useUser();
  const [params] = useSearchParams();
  // Codigo escolhido na previa da pagina publica (/affiliates): vale se passa no formato.
  const codeFromPreview = cleanAffiliateCode(params.get('code') ?? '');
  const [method, setMethod] = useState('');
  const data = query.data;
  const program = data?.program;
  const copyText = useCopy();
  const affiliate = data?.affiliate;
  const active = affiliate?.status === 'ACTIVE' && Boolean(affiliate.couponCode && affiliate.referralCode);
  const shareData = useMemo<AffiliateShareData | null>(
    () =>
      affiliate?.couponCode && affiliate.referralCode
        ? { couponCode: affiliate.couponCode, referralCode: affiliate.referralCode, discountPercent: program?.customerDiscountPercent ?? null, handle: user?.username ?? null }
        : null,
    [affiliate?.couponCode, affiliate?.referralCode, program?.customerDiscountPercent, user?.username],
  );

  const onJoin = (application: AffiliateApplication) =>
    join.mutate(application, {
      onError: (e) => toast({ title: 'Could not send your application', description: e.message, variant: 'destructive' }),
    });

  const onPayout = () =>
    requestPayout.mutate(method.trim(), {
      onSuccess: () => {
        setMethod('');
        toast({ title: 'Payout requested', description: 'We review payouts manually and will contact you by email.' });
      },
      onError: (e) => toast({ title: 'Payout not requested', description: e.message, variant: 'destructive' }),
    });

  return (
    <div className="flex flex-col">
      {data?.affiliate && data.balances && data.stats ? null : (
      <div>
        <p className="text-[13px] text-[var(--text-secondary)]">Affiliate dashboard</p>
        <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">Your referrals and earnings</h1>
        {query.isLoading ? (
          <div key="loading" className={`${card} mt-4`}>
            <LoadingState label="Loading your dashboard." />
          </div>
        ) : null}
        {query.isError && !data ? (
          <div key="error" className={`${card} mt-4`}>
            <ErrorState title="Your dashboard did not load" description="Check your connection and try again." retryLabel="Try again" onRetry={() => void query.refetch()} />
          </div>
        ) : null}
      </div>
      )}

      {data && !data.affiliate ? (
        <div className="mt-4">
            <div className={`${card} p-5`}>
              <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">You are not in the affiliate program yet</h3>
              <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
                Tell us about your audience. We review every application by hand and approve partners whose
                community is a good fit for Tickrify.{' '}
                <Link to="/affiliates" className="underline underline-offset-2 hover:text-[var(--text-primary)]">Read the program details.</Link>
              </p>
              <ApplicationForm
                sending={join.isPending}
                onSubmit={onJoin}
                checkCode={checkCode}
                suggestedCode={
                  AFFILIATE_CODE_PATTERN.test(codeFromPreview)
                    ? codeFromPreview
                    : suggestAffiliateCode(user?.firstName, program?.customerDiscountPercent)
                }
              />
            </div>
        </div>
      ) : null}

      {data?.affiliate?.status === 'PENDING' || data?.affiliate?.status === 'REJECTED' ? (
        <div className="mt-4">
            <div className={`${card} p-5`}>
              {data.affiliate.status === 'PENDING' ? (
                <>
                  <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">Request received. We'll review it and email you.</h3>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">Your coupon code and referral link will appear here once you are approved.</p>
                </>
              ) : (
                <>
                  <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">Your application was not approved</h3>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">If you think this is a mistake, contact support@tickrify.com.</p>
                </>
              )}
            </div>
        </div>
      ) : null}

      {data?.affiliate && data.balances && data.stats ? (
        <div className="mt-4">
            {/* AffiliateHome.dc.html (10/12/2026): faixa com o codigo, 4 numeros, kit e legendas. */}
            <div className="relative flex flex-wrap items-center gap-5 overflow-hidden rounded-[22px] bg-[var(--panel-bg)] p-6 text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-ring)] md:p-[26px]">
              <span aria-hidden="true" className="pointer-events-none absolute -right-20 -top-[120px] h-[360px] w-[360px] rounded-full bg-[radial-gradient(circle,rgba(46,230,107,.25),rgba(0,102,255,.1)_45%,transparent_70%)]" />
              <img src="/logo.png" alt="" aria-hidden="true" className="relative hidden h-14 w-14 shrink-0 object-contain sm:block" />
              <div className="relative min-w-0 flex-[1_1_320px]">
                {active ? (
                  <h1 key="live" className="text-2xl font-bold leading-tight tracking-[-0.045em] md:text-[30px]">You&apos;re in. Your code is live.</h1>
                ) : (
                  <h1 key="dash" className="text-2xl font-bold leading-tight tracking-[-0.045em] md:text-[30px]">Your referrals and earnings</h1>
                )}
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--panel-muted)]">
                  {active ? 'Share the post below. ' : ''}Your commission: {data.affiliate.commissionPercent}% of what each referred customer pays for{' '}
                  {program?.commissionMonths ?? 12} months.
                </p>
              </div>
              {data.affiliate.couponCode ? (
                <div className="relative flex items-center gap-3 rounded-[16px] bg-[var(--panel-chip)] px-4 py-3 shadow-[inset_0_0_0_1px_var(--panel-ring)]">
                  <div className="min-w-0">
                    <div className="text-[11px] text-[var(--panel-muted)]">Your code</div>
                    <div className="mt-0.5 font-mono text-[22px] font-semibold tracking-[0.04em]">{data.affiliate.couponCode}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(data.affiliate?.couponCode ?? '', 'Coupon code')}
                    className="rounded-[10px] bg-[var(--panel-fg)] px-3 py-1.5 text-xs font-semibold text-[var(--panel-bg)] transition-opacity hover:opacity-90"
                  >
                    Copy
                  </button>
                </div>
              ) : null}
            </div>

            {data.affiliate.status === 'SUSPENDED' ? (
              <div className={`${card} mt-2.5 p-5`}>
                <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">Your affiliate account is suspended</h3>
                <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">New referrals and payouts are paused. Contact support@tickrify.com if you think this is a mistake.</p>
              </div>
            ) : null}

            <div className="mt-2.5 grid grid-cols-2 gap-2.5 md:grid-cols-4">
              {([
                ['Link visits', String(data.stats.clicks)],
                ['Sign-ups', String(data.stats.signups)],
                ['Subscribers', String(data.stats.paidCustomers)],
                ['Total earned', formatUsd(data.balances.totalEarnedCents)],
              ] as const).map(([label, value]) => (
                <div key={label} className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
                  <div className="text-xs text-[var(--text-secondary)]">{label}</div>
                  <div className="mt-1 text-[26px] font-bold leading-none tracking-[-0.05em] tabular-nums text-[var(--text-primary)]">{value}</div>
                </div>
              ))}
            </div>

            {active && shareData ? (
              <div className="mt-2.5 grid grid-cols-1 items-start gap-2.5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
                <AffiliateKit data={shareData} className={`${card} p-[18px]`} />
                <div className="flex flex-col gap-2.5">
                  <CopyField label="Your link" value={`${window.location.origin}/?ref=${data.affiliate.referralCode}`} />
                  <Captions data={shareData} />
                </div>
              </div>
            ) : data.affiliate.referralCode ? (
              <div className="mt-2.5">
                <CopyField label="Your link" value={`${window.location.origin}/?ref=${data.affiliate.referralCode}`} />
              </div>
            ) : null}

            <div className="mt-6">
              <span className={eyebrow}>Earnings</span>
              <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
                  <div className="text-xs text-[var(--text-secondary)]">Revenue generated</div>
                  <div className="mt-1 text-xl font-bold tracking-[-0.04em] tabular-nums text-[var(--text-primary)]">{formatUsd(data.stats.revenueCents)}</div>
                </div>
                <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
                  <div className="text-xs text-[var(--text-secondary)]">Pending</div>
                  <div className="mt-1 text-xl font-bold tracking-[-0.04em] tabular-nums text-[var(--text-primary)]">{formatUsd(data.balances.pendingCents)}</div>
                  <div className="mt-1 text-[11px] text-[var(--text-secondary)]">Clears {program?.holdDays ?? 30} days after payment</div>
                </div>
                <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
                  <div className="text-xs text-[var(--text-secondary)]">Available</div>
                  <div className="mt-1 text-xl font-bold tracking-[-0.04em] tabular-nums text-[var(--text-primary)]">{formatUsd(data.balances.availableCents)}</div>
                  {data.balances.inPayoutCents > 0 ? (<div className="mt-1 text-[11px] text-[var(--text-secondary)]">{formatUsd(data.balances.inPayoutCents)} in a payout request</div>) : null}
                </div>
                <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
                  <div className="text-xs text-[var(--text-secondary)]">Paid out</div>
                  <div className="mt-1 text-xl font-bold tracking-[-0.04em] tabular-nums text-[var(--text-primary)]">{formatUsd(data.balances.paidCents)}</div>
                </div>
              </div>
            </div>

            <div className="mt-6">
              <span className={eyebrow}>Payout</span>
              {data.canRequestPayout ? (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={method}
                    onChange={(e) => setMethod(e.target.value)}
                    maxLength={200}
                    placeholder="Where to send it, e.g. PayPal: you@email.com"
                    aria-label="Payout destination"
                    className={`${inputClass} min-w-[240px] flex-1`}
                  />
                  <button
                    type="button"
                    onClick={onPayout}
                    disabled={requestPayout.isPending || method.trim().length < 5}
                    className={inkButton}
                  >
                    {requestPayout.isPending ? 'Requesting...' : `Request ${formatUsd(data.balances.availableCents)}`}
                  </button>
                </div>
              ) : (
                <p className={note}>
                  {data.payouts?.some((p) => p.status === 'REQUESTED' || p.status === 'APPROVED')
                    ? 'You have a payout in progress. We will contact you when it is sent.'
                    : `You can request a payout once you have ${formatUsd((program?.minPayoutUsd ?? 50) * 100)} available.`}
                </p>
              )}
            </div>

            <div className="mt-6">
              <span className={eyebrow}>Commission history</span>
              {data.commissions && data.commissions.length > 0 ? (
                <div className={`${card} overflow-x-auto`}>
                  <table className="w-full text-sm">
                    <thead>
                      <tr>
                        <th className={th}>Date</th>
                        <th className={th}>Customer</th>
                        <th className={th}>Paid</th>
                        <th className={th}>Status</th>
                        <th className={th}>Commission</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.commissions.map((c) => (
                        <tr key={c.id} className="border-t border-[var(--border-subtle)]">
                          <td className={td}>{date(c.createdAt)}</td>
                          <td className={td}>{c.customer}</td>
                          <td className={td}>{formatUsd(c.amountPaidCents)}</td>
                          <td className={td}>
                            {STATUS_LABEL[c.status]}
                            {c.status === 'PENDING' ? ` until ${date(c.availableAt)}` : ''}
                          </td>
                          <td className={td}>{formatUsd(c.commissionCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className={note}>No commissions yet. They appear here when a referred customer pays.</p>
              )}
            </div>

            {data.payouts && data.payouts.length > 0 ? (
              <div className="mt-6">
                <span className={eyebrow}>Payout history</span>
                <div className={`${card} overflow-x-auto`}>
                  <table className="w-full text-sm">
                    <thead>
                      <tr>
                        <th className={th}>Requested</th>
                        <th className={th}>Status</th>
                        <th className={th}>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.payouts.map((p) => (
                        <tr key={p.id} className="border-t border-[var(--border-subtle)]">
                          <td className={td}>{date(p.requestedAt)}</td>
                          <td className={td}>{p.status.charAt(0) + p.status.slice(1).toLowerCase()}{p.paidAt ? ` on ${date(p.paidAt)}` : ''}</td>
                          <td className={td}>{formatUsd(p.amountCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
        </div>
      ) : null}
    </div>
  );
};

export default AffiliateDashboardPage;

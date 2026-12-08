import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useUser } from '@clerk/clerk-react';
import SiteLayout from '@/components/layout/SiteLayout';
import { seoFor, useSeo } from '@/hooks/useSeo';
import { useToast } from '@/hooks/use-toast';
import { AffiliateShareButton } from '@/components/dashboard/ShareCard';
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
 * Painel do afiliado (/affiliate, logado, noindex).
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
  'w-full rounded-lg border border-[var(--s-hair)] bg-transparent px-3 py-2 text-base text-[var(--s-ink)]';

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
        <span className="mb-1 block text-[var(--s-ink)]">Your coupon code</span>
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
        <span id="affiliate-code-hint" className="mt-1 block text-xs text-[var(--s-mute)]" aria-live="polite">
          <span key={codeState}>{CODE_HINT[codeState] || 'Letters A to Z and numbers, 4 to 20 characters. It is also your link code.'}</span>
        </span>
      </label>
      <p className="text-sm text-[var(--s-body)]">Everything below is optional. We already have the email on your account.</p>
      <label className="block text-sm">
        <span className="mb-1 block text-[var(--s-ink)]">Where is your audience? (optional)</span>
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
        <span className="mb-1 block text-[var(--s-ink)]">Link to your profile, channel or community (optional)</span>
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://"
          maxLength={300}
          className={inputClass}
        />
        {!urlOk ? <span className="mt-1 block text-xs text-[var(--s-mute)]">Use the full link, starting with https://, or leave it empty.</span> : null}
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-[var(--s-ink)]">How many followers or members? (optional)</span>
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
        <span className="mb-1 block text-[var(--s-ink)]">Anything you want to tell us? (optional)</span>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
          rows={3}
          placeholder="For example: I post daily gold analysis and would show Tickrify in my weekly live."
          className={inputClass}
        />
      </label>
      <button type="submit" disabled={sending || !urlOk || !codeOk} className="site-btn site-btn-primary">
        {sending ? 'Sending...' : 'Send application'}
      </button>
    </form>
  );
}

const date = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');

function CopyField({ label, value }: { label: string; value: string }) {
  const { toast } = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: `${label} copied` });
    } catch {
      toast({ title: 'Could not copy. Select the text and copy it manually.' });
    }
  };
  return (
    <div className="rounded-[18px] border border-[var(--s-hair)] bg-white p-4">
      <div className="text-xs text-[var(--s-mute)]">{label}</div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <code className="min-w-0 flex-1 truncate rounded-[10px] bg-[var(--s-soft)] px-3 py-2.5 font-mono text-[13px] text-[var(--s-ink)]">{value}</code>
        <button type="button" onClick={copy} className="site-btn site-btn-sm site-btn-glass">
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

/**
 * Kit pronto do afiliado ativo (02/12/2026): o post com o cupom (imagem ou
 * video, renderizado no navegador por `lib/share-card.ts`) e tres legendas
 * para copiar. Nada e gravado nem publicado daqui.
 */
function PostKit({ data }: { data: AffiliateShareData }) {
  const { toast } = useToast();
  const copy = async (kind: AffiliateCaption, label: string) => {
    try {
      await navigator.clipboard.writeText(buildAffiliateCaption(data, kind));
      track('affiliate_caption_copied', { kind });
      toast({ title: `${label} copied` });
    } catch {
      toast({ title: 'Could not copy. Select the text and copy it manually.' });
    }
  };
  return (
    <div className="flex flex-col gap-2.5 lg:flex-row">
      <div className="min-w-0 rounded-[18px] border border-[var(--s-hair)] bg-white p-[18px] lg:flex-[1_1_360px] lg:self-start">
        <span className="site-eyebrow">Your post kit</span>
        <h3 className="mt-1 text-[15px] font-semibold text-[var(--s-ink)]">Your code, ready to post</h3>
        <p className="mt-1 text-[13px] leading-relaxed text-[var(--s-mute)]">
          An image with your coupon code and your link, in the sizes of a post, a feed and a story, plus a short video
          version. Pair it with one of the captions below.
        </p>
        <div className="mt-4">
          <AffiliateShareButton data={data} />
        </div>
      </div>
      <div className="min-w-0 rounded-[18px] border border-[var(--s-hair)] bg-white p-4 lg:flex-[1_1_320px]">
        <div className="text-sm font-semibold text-[var(--s-ink)]">Captions</div>
        <div className="mt-2.5 flex flex-col gap-2">
          {CAPTIONS.map((c) => (
            <div key={c.kind} className="flex flex-col rounded-[14px] bg-[var(--s-soft)] p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[13px] font-semibold text-[var(--s-ink)]">{c.label}</div>
                <button
                  type="button"
                  onClick={() => copy(c.kind, c.label)}
                  aria-label={`Copy ${c.label.toLowerCase()}`}
                  className="site-btn site-btn-sm site-btn-glass"
                >
                  Copy
                </button>
              </div>
              <p className="mt-0.5 text-xs text-[var(--s-mute)]">{c.hint}</p>
              <p className="mt-2 whitespace-pre-line text-[13px] text-[var(--s-ink)]">{buildAffiliateCaption(data, c.kind)}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const AffiliateDashboardPage = () => {
  useSeo(seoFor('/affiliate'));
  const { toast } = useToast();
  const { query, join, requestPayout, checkCode } = useAffiliateDashboard();
  const { user } = useUser();
  const [params] = useSearchParams();
  // Codigo escolhido na previa da pagina publica (/affiliates): vale se passa no formato.
  const codeFromPreview = cleanAffiliateCode(params.get('code') ?? '');
  const [method, setMethod] = useState('');
  const data = query.data;
  const program = data?.program;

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
    <SiteLayout>
      {data?.affiliate && data.balances && data.stats ? null : (
      <section className="site-phead">
        <div className="site-wrap">
          <span className="site-eyebrow">Affiliate dashboard</span>
          <h1 className="site-h2 site-h2-52" style={{ marginInline: 'auto' }}>Your referrals and earnings</h1>
          {query.isLoading ? <p className="site-lead">Loading your dashboard.</p> : null}
          {query.isError ? <p className="site-lead">Your dashboard is not loading right now. Refresh in a moment.</p> : null}
        </div>
      </section>
      )}

      {data && !data.affiliate ? (
        <section className="site-aff-body">
          <div className="site-wrap">
            <div className="site-callout">
              <h3>You are not in the affiliate program yet</h3>
              <p>
                Tell us about your audience. We review every application by hand and approve partners whose
                community is a good fit for Tickrify.{' '}
                <Link to="/affiliates">Read the program details.</Link>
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
        </section>
      ) : null}

      {data?.affiliate?.status === 'PENDING' || data?.affiliate?.status === 'REJECTED' ? (
        <section className="site-aff-body">
          <div className="site-wrap">
            <div className="site-callout">
              {data.affiliate.status === 'PENDING' ? (
                <>
                  <h3>Request received. We'll review it and email you.</h3>
                  <p>Your coupon code and referral link will appear here once you are approved.</p>
                </>
              ) : (
                <>
                  <h3>Your application was not approved</h3>
                  <p>If you think this is a mistake, contact support@tickrify.com.</p>
                </>
              )}
            </div>
          </div>
        </section>
      ) : null}

      {data?.affiliate && data.balances && data.stats ? (
        <section className="site-aff-body">
          <div className="site-wrap">
            <div className="relative flex flex-wrap items-center gap-5 overflow-hidden rounded-[22px] bg-[var(--s-ink)] p-6 text-white md:p-[26px]">
              <span aria-hidden="true" className="pointer-events-none absolute -right-20 -top-[120px] h-[360px] w-[360px] rounded-full bg-[radial-gradient(circle,rgba(46,230,107,.25),rgba(0,102,255,.1)_45%,transparent_70%)]" />
              <div className="relative min-w-0 flex-[1_1_320px]">
                <span className="text-xs text-[var(--s-night-mute)]">Affiliate dashboard</span>
                <h1 className="mt-1 text-[28px] font-bold tracking-[-0.045em] md:text-[30px]">Your referrals and earnings</h1>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--s-night-mute)]">
                  Your commission: {data.affiliate.commissionPercent}% of what each referred customer pays for{' '}
                  {program?.commissionMonths ?? 12} months.
                </p>
              </div>
            </div>

            {data.affiliate.status === 'SUSPENDED' ? (
              <div className="site-callout">
                <h3>Your affiliate account is suspended</h3>
                <p>New referrals and payouts are paused. Contact support@tickrify.com if you think this is a mistake.</p>
              </div>
            ) : null}

            <div className="mt-2.5 grid gap-2.5 md:grid-cols-2">
              <CopyField label="Coupon code" value={data.affiliate.couponCode ?? ""} />
              <CopyField label="Referral link" value={`${window.location.origin}/?ref=${data.affiliate.referralCode}`} />
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2.5 md:grid-cols-4">
                <div className="rounded-[18px] border border-[var(--s-hair)] bg-white px-4 py-3.5">
                  <div className="text-xs text-[var(--s-mute)]">Link clicks</div>
                  <div className="mt-1 text-[26px] font-bold leading-none tracking-[-0.05em] tabular-nums text-[var(--s-ink)]">{data.stats.clicks}</div>
                </div>
                <div className="rounded-[18px] border border-[var(--s-hair)] bg-white px-4 py-3.5">
                  <div className="text-xs text-[var(--s-mute)]">Signups</div>
                  <div className="mt-1 text-[26px] font-bold leading-none tracking-[-0.05em] tabular-nums text-[var(--s-ink)]">{data.stats.signups}</div>
                </div>
                <div className="rounded-[18px] border border-[var(--s-hair)] bg-white px-4 py-3.5">
                  <div className="text-xs text-[var(--s-mute)]">Paying customers</div>
                  <div className="mt-1 text-[26px] font-bold leading-none tracking-[-0.05em] tabular-nums text-[var(--s-ink)]">{data.stats.paidCustomers}</div>
                </div>
                <div className="rounded-[18px] border border-[var(--s-hair)] bg-white px-4 py-3.5">
                  <div className="text-xs text-[var(--s-mute)]">Revenue generated</div>
                  <div className="mt-1 text-[26px] font-bold leading-none tracking-[-0.05em] tabular-nums text-[var(--s-ink)]">{formatUsd(data.stats.revenueCents)}</div>
                </div>
                <div className="rounded-[18px] border border-[var(--s-hair)] bg-white px-4 py-3.5">
                  <div className="text-xs text-[var(--s-mute)]">Total earned</div>
                  <div className="mt-1 text-[26px] font-bold leading-none tracking-[-0.05em] tabular-nums text-[var(--s-ink)]">{formatUsd(data.balances.totalEarnedCents)}</div>
                </div>
                <div className="rounded-[18px] border border-[var(--s-hair)] bg-white px-4 py-3.5">
                  <div className="text-xs text-[var(--s-mute)]">Pending</div>
                  <div className="mt-1 text-[26px] font-bold leading-none tracking-[-0.05em] tabular-nums text-[var(--s-ink)]">{formatUsd(data.balances.pendingCents)}</div>
                  <div className="mt-1 text-[11px] text-[var(--s-mute)]">Clears {program?.holdDays ?? 30} days after payment</div>
                </div>
                <div className="rounded-[18px] border border-[var(--s-hair)] bg-white px-4 py-3.5">
                  <div className="text-xs text-[var(--s-mute)]">Available</div>
                  <div className="mt-1 text-[26px] font-bold leading-none tracking-[-0.05em] tabular-nums text-[var(--s-ink)]">{formatUsd(data.balances.availableCents)}</div>
                  {data.balances.inPayoutCents > 0 ? (<div className="mt-1 text-[11px] text-[var(--s-mute)]">{formatUsd(data.balances.inPayoutCents)} in a payout request</div>) : null}
                </div>
                <div className="rounded-[18px] border border-[var(--s-hair)] bg-white px-4 py-3.5">
                  <div className="text-xs text-[var(--s-mute)]">Paid out</div>
                  <div className="mt-1 text-[26px] font-bold leading-none tracking-[-0.05em] tabular-nums text-[var(--s-ink)]">{formatUsd(data.balances.paidCents)}</div>
                </div>
            </div>

            {data.affiliate.status === 'ACTIVE' && data.affiliate.couponCode && data.affiliate.referralCode ? (
              <div className="mt-2.5">
                <PostKit
                  data={{
                    couponCode: data.affiliate.couponCode,
                    referralCode: data.affiliate.referralCode,
                    discountPercent: program?.customerDiscountPercent ?? null,
                  }}
                />
              </div>
            ) : null}

            <div className="mb-12 mt-10">
              <span className="site-eyebrow">Payout</span>
              {data.canRequestPayout ? (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={method}
                    onChange={(e) => setMethod(e.target.value)}
                    maxLength={200}
                    placeholder="Where to send it, e.g. PayPal: you@email.com"
                    aria-label="Payout destination"
                    className="min-w-[260px] flex-1 rounded-lg border border-[var(--s-hair)] bg-transparent px-3 py-2 text-base text-[var(--s-ink)]"
                  />
                  <button
                    type="button"
                    onClick={onPayout}
                    disabled={requestPayout.isPending || method.trim().length < 5}
                    className="site-btn site-btn-primary"
                  >
                    {requestPayout.isPending ? 'Requesting...' : `Request ${formatUsd(data.balances.availableCents)}`}
                  </button>
                </div>
              ) : (
                <p className="site-note">
                  {data.payouts?.some((p) => p.status === 'REQUESTED' || p.status === 'APPROVED')
                    ? 'You have a payout in progress. We will contact you when it is sent.'
                    : `You can request a payout once you have ${formatUsd((program?.minPayoutUsd ?? 50) * 100)} available.`}
                </p>
              )}
            </div>

            <div className="mb-12">
              <span className="site-eyebrow">Commission history</span>
              {data.commissions && data.commissions.length > 0 ? (
                <div className="site-tablewrap">
                  <table className="site-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Customer</th>
                        <th>Paid</th>
                        <th>Status</th>
                        <th>Commission</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.commissions.map((c) => (
                        <tr key={c.id}>
                          <td>{date(c.createdAt)}</td>
                          <td>{c.customer}</td>
                          <td>{formatUsd(c.amountPaidCents)}</td>
                          <td>
                            {STATUS_LABEL[c.status]}
                            {c.status === 'PENDING' ? ` until ${date(c.availableAt)}` : ''}
                          </td>
                          <td>{formatUsd(c.commissionCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="site-note">No commissions yet. They appear here when a referred customer pays.</p>
              )}
            </div>

            {data.payouts && data.payouts.length > 0 ? (
              <div className="mb-12">
                <span className="site-eyebrow">Payout history</span>
                <div className="site-tablewrap">
                  <table className="site-table">
                    <thead>
                      <tr>
                        <th>Requested</th>
                        <th>Status</th>
                        <th>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.payouts.map((p) => (
                        <tr key={p.id}>
                          <td>{date(p.requestedAt)}</td>
                          <td>{p.status.charAt(0) + p.status.slice(1).toLowerCase()}{p.paidAt ? ` on ${date(p.paidAt)}` : ''}</td>
                          <td>{formatUsd(p.amountCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}
    </SiteLayout>
  );
};

export default AffiliateDashboardPage;

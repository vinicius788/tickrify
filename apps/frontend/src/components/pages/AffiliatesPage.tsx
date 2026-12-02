import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@clerk/clerk-react';
import SiteLayout from '@/components/layout/SiteLayout';
import { seoFor, useSeo } from '@/hooks/useSeo';
import { AFFILIATE_CODE_PATTERN, cleanAffiliateCode, useAffiliateProgram } from '@/hooks/useAffiliates';
import { track } from '@/lib/analytics';

/**
 * Pagina publica do programa de afiliados (26/09/2026).
 *
 * SEM porcentagem de comissao (decisao do dono, 28/09): a taxa so aparece no
 * painel do proprio afiliado e no admin. Entrada por aprovacao manual.
 * Prazos e minimo vem de /api/affiliates/program (as mesmas constantes do
 * backend); sem resposta da API, a pagina diz que nao carregou.
 *
 * O desconto do cliente vem do cupom da Stripe (o mesmo que o checkout
 * aplica a quem chega pelo link ou pelo codigo do afiliado).
 *
 * Previa ao vivo (02/12/2026): a pessoa digita o @ e o codigo e ve a bio e o
 * post que vai receber. O codigo segue para o pedido em /affiliate?code=
 * (la o servidor confere se esta livre). O @ fica so na tela.
 */

const tagClass =
  'absolute -top-3 right-4 rounded-full bg-[var(--s-fg)] px-3 py-1 font-mono text-[10.5px] font-medium tracking-[0.12em] text-[var(--s-ink)]';
const inputClass =
  'w-full rounded-lg border border-[var(--s-hair)] bg-[var(--s-ink)] px-3 py-2.5 text-base text-[var(--s-fg)] placeholder:text-[var(--s-fg-3)]';

function cleanHandle(value: string): string {
  return value.replace(/^@+/, '').replace(/[^A-Za-z0-9._]/g, '').slice(0, 30);
}

function BioPreview({ handle, code }: { handle: string; code: string }) {
  const name = handle || 'yourname';
  return (
    <div className="relative rounded-2xl border border-[var(--s-hair)] bg-[var(--s-ink-2)] p-5">
      <span className={tagClass}>YOUR BIO</span>
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--s-hair)] text-lg font-semibold text-[var(--s-fg)]">
          {name.charAt(0).toUpperCase()}
        </span>
        <span className="truncate text-base font-semibold text-[var(--s-fg)]">{`@${name}`}</span>
      </div>
      <p className="mt-3 text-sm text-[var(--s-fg-2)]">AI second opinion on my charts.</p>
      <div className="mt-4 truncate rounded-lg border border-[var(--s-hair)] px-3 py-2 font-mono text-xs text-[var(--s-fg)]">
        {`tickrify.com/?ref=${code}`}
      </div>
    </div>
  );
}

function PostPreview({ code, discount }: { code: string; discount: number | null }) {
  return (
    <div
      className="relative overflow-hidden rounded-2xl border border-[var(--s-hair)] p-5"
      style={{ background: 'radial-gradient(120% 90% at 90% 0%, rgba(52, 199, 123, 0.22), rgba(52, 199, 123, 0) 60%), var(--s-ink-2)' }}
    >
      <span className={tagClass}>YOUR POST</span>
      <span className="block font-mono text-[11px] tracking-[0.12em] text-[var(--s-fg-2)]">USE MY CODE</span>
      <span
        className="mt-2 block break-all text-4xl font-extrabold leading-none text-[var(--s-long)]"
        style={{ textShadow: '0 0 28px rgba(52, 199, 123, 0.45)' }}
      >
        {code}
      </span>
      <p className="mt-3 text-sm font-semibold text-[var(--s-fg)]">
        <span key={discount ? 'discount' : 'pitch'}>
          {discount ? `${discount}% off your first payment` : 'An AI second opinion on your chart.'}
        </span>
      </p>
      <div className="mt-6 flex items-center justify-between gap-3 font-mono text-[11px] text-[var(--s-fg-3)]">
        <span className="font-sans text-sm font-bold text-[var(--s-fg)]">Tickrify</span>
        <span className="truncate">{`tickrify.com/?ref=${code}`}</span>
      </div>
    </div>
  );
}

const AffiliatesPage = () => {
  useSeo(seoFor('/affiliates'));
  const { isSignedIn } = useAuth();
  const { data: program, isError } = useAffiliateProgram();
  const [handle, setHandle] = useState('');
  const [code, setCode] = useState('');

  const codeOk = AFFILIATE_CODE_PATTERN.test(code);
  const target = codeOk ? `/affiliate?code=${code}` : '/affiliate';
  const joinHref = isSignedIn ? target : `/sign-up?redirect_url=${encodeURIComponent(target)}`;
  const shownCode = code || 'YOURCODE';
  const onApply = () => track('affiliate_apply_clicked', { withCode: codeOk, withHandle: handle !== '' });

  return (
    <SiteLayout>
      <section className="site-dark site-phead">
        <div className="site-wrap grid gap-12 lg:grid-cols-[minmax(0,1fr)_400px] lg:items-start">
          <div>
            <span className="site-eyebrow">Affiliate program</span>
            <h1>Earn recurring commissions by referring traders to Tickrify.</h1>
            {program ? (
              <p>
                <strong>
                  Approved partners receive recurring commissions for eligible customers they refer, on every billing
                  cycle of their first {program.commissionMonths} months.
                </strong>{' '}
                Commissions are based on what the customer actually pays.
              </p>
            ) : (
              <p>{isError ? 'The program details are not loading right now. Refresh in a moment.' : 'Loading the program details.'}</p>
            )}
            <div className="mt-10 grid gap-6 sm:grid-cols-2">
              <BioPreview handle={handle} code={shownCode} />
              <PostPreview code={shownCode} discount={program?.customerDiscountPercent ?? null} />
            </div>
            <p className="site-note mt-4">
              Once you are approved, your dashboard has this post ready to download as an image or a short video, with
              captions to copy.
            </p>
          </div>

          <form
            className="rounded-2xl border border-[var(--s-hair)] bg-[var(--s-ink-2)] p-6 lg:sticky lg:top-24"
            onSubmit={(e) => e.preventDefault()}
          >
            <h2 className="text-2xl font-semibold text-[var(--s-fg)]">See it with your name</h2>
            <p className="mt-2 text-sm text-[var(--s-fg-2)]">Free to apply. Type below and the preview updates.</p>

            <label className="mt-6 block">
              <span className="mb-2 flex items-baseline gap-2 font-mono text-[11px] tracking-[0.12em] text-[var(--s-fg-2)]">
                <b className="text-[var(--s-fg)]">01</b>YOUR @NAME
              </span>
              <input
                type="text"
                value={handle ? `@${handle}` : ''}
                onChange={(e) => setHandle(cleanHandle(e.target.value))}
                placeholder="@yourname"
                autoComplete="off"
                spellCheck={false}
                className={inputClass}
              />
            </label>

            <label className="mt-5 block">
              <span className="mb-2 flex items-baseline gap-2 font-mono text-[11px] tracking-[0.12em] text-[var(--s-fg-2)]">
                <b className="text-[var(--s-fg)]">02</b>YOUR COUPON CODE
              </span>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(cleanAffiliateCode(e.target.value))}
                placeholder="YOURCODE"
                maxLength={20}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="affiliate-preview-hint"
                className={`${inputClass} font-mono uppercase`}
              />
              <span id="affiliate-preview-hint" className="mt-2 block text-xs text-[var(--s-fg-3)]">
                Letters A to Z and numbers, 4 to 20 characters. It is also your link code. We check it is free when you
                apply.
              </span>
            </label>

            <Link to={joinHref} onClick={onApply} className="site-btn site-btn-primary mt-6 w-full justify-center">
              <span key={codeOk ? 'code' : 'plain'}>{codeOk ? 'Apply with this code' : 'Apply to join'}</span>
            </Link>
            <p className="mt-3 text-xs text-[var(--s-fg-3)]">We review every application by hand and email you the answer.</p>
          </form>
        </div>
      </section>

      {program ? (
        <>
          <section className="site-dark site-body-tight">
            <div className="site-wrap">
              {/* .site-sblk e so o cabecalho da secao (limitado a 34ch no desktop). */}
              <div className="site-sblk">
                <span className="site-eyebrow">For your audience</span>
                <h2>A fair start for the traders you send</h2>
              </div>
              <div className="site-prose">
                <p>
                  {program.customerDiscountPercent
                    ? `Your link and your code give them ${program.customerDiscountPercent}% off their first payment.`
                    : 'They get the same product and the same price as everyone else, with free access subject to account eligibility.'}{' '}
                  Tickrify reads their chart cold and returns a structured analysis, or tells them to wait. It is a
                  second opinion, not a signal service, and it never promises profits.
                </p>
              </div>

              <div className="site-sblk mt-16">
                <span className="site-eyebrow">How it works</span>
              </div>
              <div>
                <div className="site-step">
                  <span className="site-step-n">01</span>
                  <h3>Apply with your Tickrify account</h3>
                  <p>
                    It is free. Pick your own coupon code and tell us where your audience is. We review every
                    application; once approved, your code and your personal referral link go live and we email you.
                  </p>
                </div>
                <div className="site-step">
                  <span className="site-step-n">02</span>
                  <h3>Share your link or your code</h3>
                  <p>
                    A click on your link counts for {program.attributionDays} days. If someone types your coupon code, that
                    code wins over any link they clicked before.
                  </p>
                </div>
                <div className="site-step">
                  <span className="site-step-n">03</span>
                  <h3>Get paid on real payments</h3>
                  <p>
                    Each commission clears {program.holdDays} days after the payment, which covers refunds. Once you have
                    ${program.minPayoutUsd} available, request a payout from your dashboard.
                  </p>
                </div>
              </div>

              <div className="site-sblk mt-16">
                <span className="site-eyebrow">The fine print</span>
              </div>
              <div className="mb-16">
                <ul className="site-prose list-disc space-y-2 pl-5">
                  <li>
                    Commission is calculated on the amount the customer actually paid, excluding taxes, for{' '}
                    {program.commissionMonths} months from their first payment. Your rate is shown in your partner dashboard.
                  </li>
                  <li>Refunded or disputed payments do not earn commission.</li>
                  <li>Referring yourself, or a second account of your own, does not count.</li>
                  <li>
                    Payouts are reviewed and sent manually. The minimum payout is ${program.minPayoutUsd}.
                  </li>
                  <li>
                    Promote honestly: Tickrify is an analysis tool, not financial advice, and no one should be told it
                    guarantees returns.
                  </li>
                </ul>
              </div>

              <div className="site-callout">
                <h3>Ready to share it?</h3>
                <p>Apply in one click. We will review your application.</p>
                <Link to={joinHref} className="site-btn site-btn-primary">
                  Apply to join
                </Link>
              </div>
            </div>
          </section>
        </>
      ) : null}
    </SiteLayout>
  );
};

export default AffiliatesPage;

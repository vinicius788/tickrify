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

function cleanHandle(value: string): string {
  return value.replace(/^@+/, '').replace(/[^A-Za-z0-9._]/g, '').slice(0, 30);
}

/** O post que o afiliado aprovado baixa no painel (mesmo formato story). */
function StoryPreview({ handle, code, discount }: { handle: string; code: string; discount: number | null }) {
  return (
    <div className="site-float site-aff-story">
      <div className="site-aff-story-glow" aria-hidden="true" />
      <div className="site-aff-story-in">
        <small>{`@${handle || 'yourname'}`}</small>
        <img src="/mark-white.png" alt="" aria-hidden="true" />
        <strong>
          <span key={discount ? 'discount' : 'pitch'}>
            {discount ? `${discount}% off your first payment` : 'An AI second opinion on your chart.'}
          </span>
        </strong>
        <div className="site-aff-story-code">
          <small>Use my code</small>
          <b>{code}</b>
        </div>
        <p>{`tickrify.com/?ref=${code}`}</p>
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
    <SiteLayout active="affiliates">
      <section className="site-phead">
        <div className="site-dots" aria-hidden="true" />
        <div className="site-float site-hero-mark site-hero-mark-left" aria-hidden="true"><img src="/logo.png" width="507" height="607" decoding="async" fetchPriority="high" alt="" aria-hidden="true" /></div>
        <div className="site-float site-hero-mark site-hero-mark-right" aria-hidden="true"><img src="/logo.png" width="507" height="607" decoding="async" fetchPriority="high" alt="" aria-hidden="true" /></div>
        <div className="relative" style={{ maxWidth: 860, margin: '0 auto' }}>
          <div className="site-reveal site-chip">Affiliate program</div>
          <h1 className="site-reveal site-h1" style={{ marginTop: 26 }}>
            Earn recurring commissions by referring traders to Tickrify.
          </h1>
          {program ? (
            <p className="site-lead">
              Approved partners receive recurring commissions for eligible customers they refer, on every billing cycle
              of their first {program.commissionMonths} months. Commissions are based on what the customer actually pays.
            </p>
          ) : (
            <p className="site-lead">
              <span key={isError ? 'error' : 'loading'}>
                {isError ? 'The program details are not loading right now. Refresh in a moment.' : 'Loading the program details.'}
              </span>
            </p>
          )}
          <div className="site-reveal site-actions site-hero-actions">
            <Link to={joinHref} onClick={onApply} className="site-btn site-btn-primary">
              Apply to join
            </Link>
            <a href="#kit" className="site-btn site-btn-glass">
              See your post
            </a>
          </div>
        </div>
      </section>

      {program ? (
        <section className="site-sec site-sec-m" style={{ paddingTop: 30, paddingBottom: 100 }}>
          <div className="site-grid-3">
            <div className="site-step">
              <span>01</span>
              <h3>Apply with your Tickrify account</h3>
              <p>
                It is free. Pick your own coupon code and tell us where your audience is. We review every application;
                once approved, your code and your personal referral link go live and we email you.
              </p>
            </div>
            <div className="site-step">
              <span>02</span>
              <h3>Share your link or your code</h3>
              <p>
                A click on your link counts for {program.attributionDays} days. If someone types your coupon code, that
                code wins over any link they clicked before.
              </p>
            </div>
            <div className="site-step site-step-dark">
              <span>03</span>
              <h3>Get paid on real payments</h3>
              <p>
                Each commission clears {program.holdDays} days after the payment, which covers refunds. Once you have $
                {program.minPayoutUsd} available, request a payout from your dashboard.
              </p>
            </div>
          </div>

          <div className="site-aff-audience site-box-m">
            <div>
              <div className="site-eyebrow">For your audience</div>
              <h2 className="site-h2 site-h2-48" style={{ marginTop: 12 }}>A fair start for the traders you send</h2>
            </div>
            <p className="site-lead">
              {program.customerDiscountPercent
                ? `Your link and your code give them ${program.customerDiscountPercent}% off their first payment.`
                : 'They get the same product and the same price as everyone else, with free access subject to account eligibility.'}{' '}
              Tickrify reads their chart cold and returns a structured analysis, or tells them to wait. It is a second
              opinion, not a signal service, and it never promises profits.
            </p>
          </div>
        </section>
      ) : null}

      <section id="kit" className="site-aff-kit site-sec-m">
        <div className="site-aff-kit-in">
          <form className="site-aff-kit-form" onSubmit={(e) => e.preventDefault()}>
            <div className="site-eyebrow">Your post kit</div>
            <h2 className="site-h2 site-h2-52" style={{ marginTop: 12 }}>See it with your name</h2>
            <p className="site-lead" style={{ marginTop: 14 }}>
              Free to apply. Type below and the preview updates. Once you are approved, your dashboard has this post
              ready to download as an image or a short video, with captions to copy.
            </p>
            <div className="site-aff-fields">
              <label className="site-field">
                Your @name
                <input
                  type="text"
                  value={handle ? `@${handle}` : ''}
                  onChange={(e) => setHandle(cleanHandle(e.target.value))}
                  placeholder="@yourname"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="site-field">
                Your coupon code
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
                  className="site-aff-code-input"
                />
                <span id="affiliate-preview-hint" className="site-aff-hint">
                  Letters A to Z and numbers, 4 to 20 characters. It is also your link code. We check it is free when you
                  apply.
                </span>
              </label>
              <Link to={joinHref} onClick={onApply} className="site-btn site-btn-primary site-btn-block">
                <span key={codeOk ? 'code' : 'plain'}>{codeOk ? 'Apply with this code' : 'Apply to join'}</span>
              </Link>
              <p className="site-aff-hint">We review every application by hand and email you the answer.</p>
            </div>
          </form>
          <div className="site-aff-kit-preview">
            <StoryPreview handle={handle} code={shownCode} discount={program?.customerDiscountPercent ?? null} />
          </div>
        </div>
      </section>

      {program ? (
        <section className="site-narrow site-sec-m" style={{ paddingTop: 100, paddingBottom: 110 }}>
          <h2 className="site-h2 site-h2-44">The fine print</h2>
          <ul className="site-aff-fine">
            <li>
              Commission is calculated on the amount the customer actually paid, excluding taxes, for{' '}
              {program.commissionMonths} months from their first payment. Your rate is shown in your partner dashboard.
            </li>
            <li>Refunded or disputed payments do not earn commission.</li>
            <li>Referring yourself, or a second account of your own, does not count.</li>
            <li>Payouts are reviewed and sent manually. The minimum payout is ${program.minPayoutUsd}.</li>
            <li>
              Promote honestly: Tickrify is an analysis tool, not financial advice, and no one should be told it
              guarantees returns.
            </li>
          </ul>

          <div className="site-cta-dark" style={{ marginTop: 50 }}>
            <div className="relative">
              <h2>Ready to share it?</h2>
              <p>Apply in one click. We will review your application.</p>
            </div>
            <Link to={joinHref} onClick={onApply} className="site-btn site-btn-light relative">
              Apply to join
            </Link>
          </div>
        </section>
      ) : null}
    </SiteLayout>
  );
};

export default AffiliatesPage;

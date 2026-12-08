import { useMemo } from 'react';
import SiteLayout from '@/components/layout/SiteLayout';
import { PricingCards } from '@/components/pricing/PricingCards';
import SiteFaq from '@/components/landing/SiteFaq';
import { seoFor, useJsonLd, useSeo } from '@/hooks/useSeo';
import { useLanguage } from '@/lib/i18n/LanguageContext';

export default function PricingPage() {
  const { t } = useLanguage();
  const copy = t.pricingPage;

  // Intenção transacional pura, e até 10/08/2026 esta página servia o title e
  // a description do home, então não podia rankear para "pricing" nem para o
  // preço. Conferido ao vivo antes da correção.
  useSeo(seoFor('/pricing'));

  // Schema montado a partir do MESMO objeto que a tela renderiza. Se a copy
  // mudar, o markup muda junto, nunca diverge do que o visitante lê (regra
  // da auditoria de 27/07: nada afirmado que não seja verificável na página).
  //
  // O bloco FAQPage NÃO produz mais rich result: o Google desativou FAQ
  // rich results em 07/05/2026. Ele fica porque ainda é assim que buscador de
  // IA e agregador leem a página, não porque vai virar sanfona na SERP.
  //
  // Sem aggregateRating de propósito: não há avaliação real para declarar, e
  // inventar uma seria exatamente o tipo de claim que a Fase 1 removeu.
  const jsonLd = useMemo<Record<string, unknown>>(
    () => ({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'SoftwareApplication',
          name: 'Tickrify',
          applicationCategory: 'FinanceApplication',
          operatingSystem: 'Web',
          url: 'https://tickrify.com',
          description:
            'AI chart analysis for traders: upload a chart screenshot and get a buy or sell plan with entry, stop and target, an entry to wait for at a level, or Wait with the reason, as a second opinion before you enter.',
          offers: {
            '@type': 'Offer',
            price: '29',
            priceCurrency: 'USD',
            url: 'https://tickrify.com/pricing',
            availability: 'https://schema.org/InStock',
          },
        },
        {
          '@type': 'FAQPage',
          mainEntity: copy.faq.map((item) => ({
            '@type': 'Question',
            name: item.q,
            acceptedAnswer: { '@type': 'Answer', text: item.a },
          })),
        },
      ],
    }),
    [copy],
  );

  useJsonLd('pricing', jsonLd);

  return (
    <SiteLayout active="pricing">
      <section className="site-phead">
        <div className="site-dots" aria-hidden="true" />
        <div>
          <div className="site-reveal site-eyebrow">{copy.eyebrow}</div>
          <h1 className="site-reveal site-h1">{copy.title}</h1>
          <p className="site-lead">{copy.subtitle}</p>
        </div>
      </section>

      <section className="site-wrap" style={{ paddingBottom: 70 }}>
        <PricingCards />
      </section>

      <section className="site-narrow" style={{ paddingBottom: 100 }}>
        <h2 className="site-h3" style={{ marginBottom: 20 }}>{copy.faqTitle}</h2>
        <SiteFaq items={copy.faq} />
      </section>
    </SiteLayout>
  );
}

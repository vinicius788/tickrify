import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '@/lib/i18n/en';
import SEO_ROUTES from '@/lib/seo-routes.json';
// @ts-expect-error modulo .mjs do build, sem tipos
import { renderRoute } from '../../../scripts/prerender.mjs';
// @ts-expect-error modulo .mjs do build, sem tipos
import { readOffer, readPricingFaq } from '../../../scripts/geo-body.mjs';

// HTML como o servidor entrega (sem JS): o index.html passado pelo pre-render
// para / e /pricing, e a pagina estatica para /for/.
const ROOT = join(__dirname, '../../..');
const base = readFileSync(join(ROOT, 'index.html'), 'utf8');
const extras = { copy: en, accuracy: null, offer: readOffer(ROOT), pricingFaq: readPricingFaq(ROOT) };

const pages: Array<[string, string, string]> = [
  ['/', renderRoute(base, '/', SEO_ROUTES['/'], extras), 'https://tickrify.com/'],
  ['/pricing', renderRoute(base, '/pricing', SEO_ROUTES['/pricing'], extras), 'https://tickrify.com/pricing'],
  ['/for/', readFileSync(join(ROOT, 'public/for/index.html'), 'utf8'), 'https://tickrify.com/for/'],
];

const meta = (doc: Document, sel: string) => doc.querySelector(sel)?.getAttribute('content') ?? '';

describe.each(pages)('HTML entregue em %s', (_path, html, canonical) => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = doc.querySelector('title')?.textContent ?? '';
  const description = meta(doc, 'meta[name="description"]');

  it('title comeca com Tickrify e description tem 70 a 160 caracteres', () => {
    expect(title.startsWith('Tickrify')).toBe(true);
    expect(description.length).toBeGreaterThanOrEqual(70);
    expect(description.length).toBeLessThanOrEqual(160);
  });

  it('og:title e og:description iguais ao title e a description', () => {
    expect(meta(doc, 'meta[property="og:title"]')).toBe(title);
    expect(meta(doc, 'meta[property="og:description"]')).toBe(description);
    expect(meta(doc, 'meta[property="og:image"]')).toMatch(/^https:\/\/tickrify\.com\//);
  });

  it('canonical em https://tickrify.com, sem www e sem barra dupla', () => {
    const links = doc.querySelectorAll('link[rel="canonical"]');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe(canonical);
    expect(canonical.replace('https://', '')).not.toContain('//');
  });

  it('JSON-LD faz parse e nada de noindex', () => {
    const blocks = [...doc.querySelectorAll('script[type="application/ld+json"]')];
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) expect(() => JSON.parse(b.textContent ?? '')).not.toThrow();
    expect(html).not.toMatch(/noindex/i);
  });

  it('title e description sem promessa de sinal, garantia ou lucro', () => {
    for (const p of [/\bsignals?\b/i, /guarantee/i, /\bprofit/i, /win rate/i]) {
      expect(title).not.toMatch(p);
      expect(description).not.toMatch(p);
    }
  });
});

describe('JSON-LD da home', () => {
  const doc = new DOMParser().parseFromString(pages[0][1], 'text/html');
  const graph = [...doc.querySelectorAll('script[type="application/ld+json"]')]
    .map((b) => JSON.parse(b.textContent ?? '{}'))
    .flatMap((d) => d['@graph'] ?? [d]);

  it('Organization com logo e Instagram', () => {
    const org = graph.find((n) => n['@type'] === 'Organization');
    expect(org).toMatchObject({ name: 'Tickrify', url: 'https://tickrify.com' });
    expect(org.logo.url).toBe('https://tickrify.com/logo.png');
    expect(org.sameAs).toContain('https://www.instagram.com/tickrify');
  });

  it('SoftwareApplication com plano gratis a preco 0', () => {
    const app = graph.find((n) => n['@type'] === 'SoftwareApplication');
    expect(app).toMatchObject({ name: 'Tickrify', applicationCategory: 'FinanceApplication', operatingSystem: 'Web' });
    expect(app.offers).toContainEqual(expect.objectContaining({ price: '0', priceCurrency: 'USD' }));
  });
});

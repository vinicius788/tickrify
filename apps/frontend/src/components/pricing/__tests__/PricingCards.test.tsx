import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const auth = { isSignedIn: false, isLoaded: true, getToken: vi.fn() };
vi.mock('@clerk/clerk-react', () => ({ useAuth: () => auth }));

const createCheckoutSession = vi.fn();
const getSubscription = vi.fn().mockResolvedValue(null);
vi.mock('@/lib/stripe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/stripe')>();
  return {
    ...actual,
    createCheckoutSession: (...args: unknown[]) => createCheckoutSession(...args),
    getSubscription: (...args: unknown[]) => getSubscription(...args),
  };
});
vi.mock('../../../lib/api', () => ({ warmupPaymentsApi: vi.fn() }));
vi.mock('../../../lib/analytics', () => ({ track: vi.fn() }));
vi.mock('../../../hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/i18n/LanguageContext', async () => {
  const { getTranslations } = await import('@/lib/i18n');
  return { useLanguage: () => ({ language: 'en', t: getTranslations('en') }) };
});
const founder = { current: null as null | { active: boolean; priceUsd: number; seatsLeft: number | null; expiresAt: number | null }, lastCode: undefined as string | null | undefined };
vi.mock('@/hooks/useFoundingOffer', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/hooks/useFoundingOffer')>();
  return {
    ...mod,
    useLocalPrices: (language: Parameters<typeof mod.localPricesFrom>[1]) => mod.localPricesFrom(null, language),
    useFounderOffer: (code: string | null) => {
      founder.lastCode = code;
      return code ? founder.current : null;
    },
  };
});

import { PricingCards } from '@/components/pricing/PricingCards';
import { clearCheckoutIntent, loadCheckoutIntent } from '@/lib/checkoutIntent';
import { CheckoutError } from '@/lib/stripe';
import { track } from '../../../lib/analytics';

/** Troca `window.location` por um objeto que registra o destino do redirect. */
function stubLocation(url: string) {
  const location = new URL(url);
  const stub = {
    get href() { return location.href; },
    set href(value: string) { stub.assigned = value; },
    get search() { return location.search; },
    get pathname() { return location.pathname; },
    get hash() { return location.hash; },
    get origin() { return location.origin; },
    assigned: '' as string,
  };
  vi.stubGlobal('location', stub);
  Object.defineProperty(window, 'location', { value: stub, configurable: true });
  window.history.replaceState({}, '', location.pathname + location.search);
  return stub;
}

describe('PricingCards: Upgrade -> login -> checkout', () => {
  beforeEach(() => {
    clearCheckoutIntent();
    createCheckoutSession.mockReset();
    auth.getToken.mockReset().mockResolvedValue('tok');
  });

  afterEach(() => {
    // Sem config global do Vitest a tela nao desmonta sozinha entre testes.
    cleanup();
    vi.unstubAllGlobals();
  });

  it('deslogado: guarda a intencao e manda para o login com redirect de volta ao checkout', async () => {
    auth.isSignedIn = false;
    const location = stubLocation('https://tickrify.com/pricing');

    render(<PricingCards />);
    await userEvent.click(screen.getByRole('button', { name: 'Get yearly' }));

    expect(location.assigned).toBe(
      '/sign-in?redirect_url=%2Fdashboard%2Fplans%3Fcheckout%3Dstarter%26cycle%3Dyearly%26source%3Dpricing',
    );
    expect(loadCheckoutIntent()).toEqual({ plan: 'starter', cycle: 'yearly', source: 'pricing' });
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it('volta do login: abre o checkout do plano e ciclo escolhidos, sozinho, uma vez', async () => {
    auth.isSignedIn = true;
    createCheckoutSession.mockResolvedValue({ sessionId: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' });
    const location = stubLocation('https://tickrify.com/pricing?checkout=starter&cycle=yearly&source=pricing');

    render(<PricingCards />);

    await waitFor(() => expect(location.assigned).toBe('https://checkout.stripe.com/c/pay/cs_1'));
    expect(createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(createCheckoutSession).toHaveBeenCalledWith('starter', 'tok', 'yearly', 'usd', 'pricing', undefined, 'usd');
    expect(loadCheckoutIntent()).toBeNull();
  });

  it('volta sem a URL (One Tap, outra aba): usa a intencao guardada', async () => {
    auth.isSignedIn = true;
    localStorage.setItem(
      'tickrify_checkout_intent',
      JSON.stringify({ plan: 'starter', cycle: 'monthly', source: 'locked_value', savedAt: Date.now() }),
    );
    createCheckoutSession.mockResolvedValue({ sessionId: 'cs_2', url: 'https://checkout.stripe.com/c/pay/cs_2' });
    const location = stubLocation('https://tickrify.com/pricing');

    render(<PricingCards />);

    await waitFor(() => expect(location.assigned).toBe('https://checkout.stripe.com/c/pay/cs_2'));
    expect(createCheckoutSession).toHaveBeenCalledWith('starter', 'tok', 'monthly', 'usd', 'locked_value', undefined, 'usd');
  });

  it('logado sem intencao: nao abre checkout sozinho', async () => {
    auth.isSignedIn = true;
    stubLocation('https://tickrify.com/pricing');

    render(<PricingCards />);
    await new Promise((r) => setTimeout(r, 20));

    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it('ainda deslogado na volta: nao tenta checkout e mantem a intencao', async () => {
    auth.isSignedIn = false;
    localStorage.setItem(
      'tickrify_checkout_intent',
      JSON.stringify({ plan: 'starter', cycle: 'monthly', source: 'pricing', savedAt: Date.now() }),
    );
    stubLocation('https://tickrify.com/pricing?checkout=starter');

    render(<PricingCards />);
    await new Promise((r) => setTimeout(r, 20));

    expect(createCheckoutSession).not.toHaveBeenCalled();
    expect(loadCheckoutIntent()).not.toBeNull();
  });

  it.each([['weekly', 'Start weekly'], ['monthly', 'Get monthly'], ['yearly', 'Get yearly']] as const)('logado, cartao %s: checkout sem cupom (desconto so de afiliado, no servidor)', async (cycle, cta) => {
    auth.isSignedIn = true;
    createCheckoutSession.mockResolvedValue({ sessionId: 'cs_c', url: 'https://checkout.stripe.com/c/pay/cs_c' });
    stubLocation('https://tickrify.com/dashboard/plans');

    render(<PricingCards />);
    await userEvent.click(screen.getByRole('button', { name: cta }));

    await waitFor(() => expect(createCheckoutSession).toHaveBeenCalledTimes(1));
    expect(createCheckoutSession).toHaveBeenCalledWith('starter', 'tok', cycle, 'usd', 'pricing', undefined, 'usd');
  });

  it('conta que ja tem assinatura (past_due incluso): avisa e leva para Configuracoes, onde fica o cartao', async () => {
    auth.isSignedIn = true;
    sessionStorage.clear();
    createCheckoutSession.mockRejectedValue(new CheckoutError('already subscribed', 'already_subscribed', 409));
    const location = stubLocation('https://tickrify.com/dashboard/plans');

    render(<PricingCards />);
    await userEvent.click(screen.getByRole('button', { name: 'Get monthly' }));

    await waitFor(() => expect(location.assigned).toBe('/dashboard/settings'));
    const flash = JSON.parse(sessionStorage.getItem('tickrify_flash') ?? '{}');
    expect(flash.description).toBe('This account already has a subscription. Check its status or update your card in Settings.');
  });
});

describe('PricingCards: precos sem oferta de lancamento', () => {
  afterEach(() => cleanup());

  it('anual informa cobranca anual e franquia mensal', () => {
    const { container } = render(<PricingCards />);
    const yearly = container.querySelector('[data-plan="yearly"]') as HTMLElement;
    expect(within(yearly).getByText(/\$290 billed now and every year until canceled/)).toBeTruthy();
    expect(within(yearly).getByText('200 Ticks every month')).toBeTruthy();
    expect(within(yearly).getByRole('button', { name: 'Get yearly' })).toBeTruthy();
  });

  it('$29 sem risco e nenhuma promessa de desconto (EARLY35 saiu em 23/11/2026)', () => {
    const { container } = render(<PricingCards />);
    expect(container.querySelector('s')).toBeNull();
    expect(container.textContent).not.toMatch(/EARLY\d|35\s?%/);
    expect(container.querySelector('[data-plan="monthly"] .site-price b')?.textContent).toBe('$29');
    expect(screen.queryByText(/Billed .*now for the first month/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Get monthly' })).toBeTruthy();
  });
});

describe('PricingCards: tres cartoes com o mensal recomendado', () => {
  afterEach(() => cleanup());

  it('ordem Free, semanal, mensal, anual; so o mensal tem Recommended e o botao claro (principal); sem Most popular', () => {
    const { container } = render(<PricingCards />);
    const cards = [...container.querySelectorAll('[data-plan]')] as HTMLElement[];
    expect(cards.map((card) => card.getAttribute('data-plan'))).toEqual(['free', 'weekly', 'monthly', 'yearly']);
    const [free, weekly, monthly, yearly] = cards;
    expect(free.className).not.toContain('is-main');
    expect(within(free).queryByText(/Recommended|Best value/)).toBeNull();
    expect(monthly.className).toContain('is-main');
    expect(weekly.className).not.toContain('is-main');
    expect(within(monthly).getByText('Recommended')).toBeTruthy();
    expect(within(yearly).getByText('Best value')).toBeTruthy();
    expect(within(monthly).getByRole('button', { name: 'Get monthly' }).className).toContain('site-btn-light');
    expect(within(weekly).getByRole('button', { name: 'Start weekly' }).className).not.toContain('site-btn-light');
    expect(container.textContent).not.toMatch(/most popular/i);
  });

  it('preco por dia e economia batem com os precos do codigo (7,99 / 29 / 290)', () => {
    const { container } = render(<PricingCards />);
    const [, weekly, monthly, yearly] = [...container.querySelectorAll('[data-plan]')] as HTMLElement[];
    expect(within(weekly).getByText('$1.14/day')).toBeTruthy();
    expect(within(monthly).getByText('$0.95/day')).toBeTruthy();
    expect(within(yearly).getByText('$0.79/day')).toBeTruthy();
    expect(within(monthly).getByText('Save 9% vs 4 weekly payments')).toBeTruthy();
    expect(within(yearly).getByText('Save 16% vs paying monthly')).toBeTruthy();
    expect(within(weekly).queryByText(/^Save/)).toBeNull();
    expect(screen.getByText(/^What is a Tick\?/)).toBeTruthy();
    expect(screen.getByText('Cancel anytime')).toBeTruthy();
    expect(screen.getByText('Secure payment by Stripe')).toBeTruthy();
  });

  it('clique dispara pricing_plan_clicked com plan e source pricing_page', async () => {
    auth.isSignedIn = false;
    stubLocation('https://tickrify.com/pricing');
    vi.mocked(track).mockClear();
    render(<PricingCards />);
    await userEvent.click(screen.getByRole('button', { name: 'Get yearly' }));
    expect(track).toHaveBeenCalledWith('pricing_plan_clicked', { plan: 'annual', source: 'pricing_page', surface: 'pricing' });
    vi.unstubAllGlobals();
  });
});

describe('PricingCards: cartao Free e tabela de comparacao', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('cartao Free: US$ 0, limites do plano Free e Meus trades', () => {
    const { container } = render(<PricingCards />);
    const free = container.querySelector('[data-plan="free"]') as HTMLElement;
    expect(within(free).getByText('Free')).toBeTruthy();
    expect(within(free).getByText('$0')).toBeTruthy();
    expect(within(free).getByText('3 Market chat questions to start, then 1 free every day')).toBeTruthy();
    expect(within(free).getByText('1 chart analysis every week')).toBeTruthy();
    expect(within(free).getByText('My Trades and position calculator')).toBeTruthy();
  });

  it('"Start free" sem login leva ao cadastro com volta no Market chat e dispara free_plan_started', async () => {
    auth.isSignedIn = false;
    vi.mocked(track).mockClear();
    render(<PricingCards />);
    const link = screen.getByRole('link', { name: 'Start free' });
    expect(link.getAttribute('href')).toBe('/sign-up?redirect_url=%2Fdashboard%2Fmarket');
    link.addEventListener('click', (e) => e.preventDefault());
    await userEvent.click(link);
    expect(track).toHaveBeenCalledWith('free_plan_started', { source: 'pricing_page', surface: 'pricing' });
  });

  it('"Start free" logado (sem assinatura) vai direto ao Market chat; nos Planos do painel a fonte e plans', async () => {
    auth.isSignedIn = true;
    clearCheckoutIntent();
    stubLocation('https://tickrify.com/dashboard/plans');
    getSubscription.mockResolvedValue(null);
    vi.mocked(track).mockClear();
    render(<MemoryRouter><PricingCards layout="dash" /></MemoryRouter>);
    const link = screen.getByRole('link', { name: 'Start free' });
    expect(link.getAttribute('href')).toBe('/dashboard/market');
    await userEvent.click(link);
    expect(track).toHaveBeenCalledWith('free_plan_started', { source: 'plans', surface: 'plans' });
    auth.isSignedIn = false;
  });

  it('tabela compara Free, semanal, mensal e anual com os limites e os Ticks do codigo', () => {
    render(<PricingCards />);
    const table = screen.getByTestId('plan-compare');
    const header = within(table).getAllByRole('columnheader').map((th) => th.textContent);
    expect(header).toEqual(['Feature', 'Free', 'Weekly', 'Monthly', 'Yearly']);
    const row = (label: string) => within(table).getByRole('rowheader', { name: label }).closest('tr') as HTMLElement;
    const cells = (label: string) => [...row(label).querySelectorAll('td')].map((td) => td.textContent || td.querySelector('[aria-label]')?.getAttribute('aria-label'));
    expect(cells('Market chat questions')).toEqual(['3, then 1 a day', 'Up to 25 a week', 'Up to 200 a month', 'Up to 200 a month']);
    expect(cells('Chart analyses')).toEqual(['1 a week', 'Up to 25 a week', 'Up to 200 a month', 'Up to 200 a month']);
    expect(cells('My Trades and position calculator')).toEqual(['Included', 'Included', 'Included', 'Included']);
    for (const paid of ['Setup alerts by Telegram, push and e-mail', 'Full history and trading journal', 'Watching and setup tracking', 'Deep analysis and extra timeframes', 'Questions about an analysis', 'Strategy profile']) {
      expect(cells(paid)).toEqual(['Not included', 'Included', 'Included', 'Included']);
    }
  });
});

describe('PricingCards: oferta Founding Member de Natal (codigo CHRISTMAS)', () => {
  const CODE = 'CHRISTMAS';
  const active = { active: true, priceUsd: 14.99, seatsLeft: null, expiresAt: Math.floor(Date.UTC(2026, 10, 4, 12) / 1000) };

  beforeEach(() => {
    clearCheckoutIntent();
    createCheckoutSession.mockReset();
    auth.getToken.mockReset().mockResolvedValue('tok');
    founder.current = null;
    founder.lastCode = undefined;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('sem codigo na URL consulta o codigo publico CHRISTMAS (o cartao aparece enquanto o servidor diz que vale)', () => {
    founder.current = active;
    stubLocation('https://tickrify.com/pricing');
    render(<PricingCards />);
    expect(founder.lastCode).toBe(CODE);
    expect(screen.getByText('$14.99')).toBeTruthy();
  });

  it('codigo fora do formato e ignorado (EARLY35 na URL cai no codigo publico, nunca vira desconto)', () => {
    founder.current = null;
    stubLocation('https://tickrify.com/pricing?offer=EARLY35');
    render(<PricingCards />);
    expect(founder.lastCode).toBe(CODE);
    expect(document.body.textContent).not.toMatch(/EARLY\d/);
  });

  it('codigo recusado pelo servidor (vencido): pagina normal, sem cartao', () => {
    founder.current = null;
    stubLocation(`https://tickrify.com/pricing?offer=${CODE}`);
    render(<PricingCards />);
    expect(founder.lastCode).toBe(CODE);
    expect(screen.queryByText(/founding/i)).toBeNull();
  });

  it('codigo valido (mesmo em minusculas): mostra US$ 14,99 e o fim da oferta, sem vagas, e o plano normal segue abaixo', () => {
    founder.current = active;
    stubLocation(`https://tickrify.com/pricing?offer=${CODE.toLowerCase()}`);
    render(<PricingCards />);
    expect(founder.lastCode).toBe(CODE);
    expect(screen.getByText('$14.99')).toBeTruthy();
    expect(screen.queryByText(/spots left/)).toBeNull();
    expect(screen.getByText(/The offer ends on November 4/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /claim my christmas price/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Get monthly' })).toBeTruthy();
  });

  it('logado: o clique abre o checkout mensal com o codigo', async () => {
    auth.isSignedIn = true;
    founder.current = active;
    createCheckoutSession.mockResolvedValue({ sessionId: 'cs_f', url: 'https://checkout.stripe.com/c/pay/cs_f' });
    const location = stubLocation(`https://tickrify.com/dashboard/plans?offer=${CODE}`);

    render(<PricingCards />);
    await userEvent.click(screen.getByRole('button', { name: /claim my christmas price/i }));

    await waitFor(() => expect(location.assigned).toBe('https://checkout.stripe.com/c/pay/cs_f'));
    expect(createCheckoutSession).toHaveBeenCalledWith('starter', 'tok', 'monthly', 'usd', 'pricing', CODE, 'usd');
  });

  it('deslogado: guarda o codigo na intencao e o login devolve para o checkout com ele', async () => {
    auth.isSignedIn = false;
    founder.current = active;
    const location = stubLocation(`https://tickrify.com/pricing?offer=${CODE}`);

    render(<PricingCards />);
    await userEvent.click(screen.getByRole('button', { name: /claim my christmas price/i }));

    expect(location.assigned).toBe(
      `/sign-in?redirect_url=${encodeURIComponent(`/dashboard/plans?checkout=starter&cycle=monthly&source=pricing&offer=${CODE}`)}`,
    );
    expect(loadCheckoutIntent()).toEqual({ plan: 'starter', cycle: 'monthly', source: 'pricing', offer: CODE });
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it('volta do login com o codigo: abre o checkout sozinho, uma vez, com o codigo', async () => {
    auth.isSignedIn = true;
    founder.current = active;
    createCheckoutSession.mockResolvedValue({ sessionId: 'cs_r', url: 'https://checkout.stripe.com/c/pay/cs_r' });
    const location = stubLocation(
      `https://tickrify.com/dashboard/plans?checkout=starter&cycle=monthly&source=pricing&offer=${CODE}`,
    );

    render(<PricingCards />);

    await waitFor(() => expect(location.assigned).toBe('https://checkout.stripe.com/c/pay/cs_r'));
    expect(createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(createCheckoutSession).toHaveBeenCalledWith('starter', 'tok', 'monthly', 'usd', 'pricing', CODE, 'usd');
  });

  it('servidor recusa o codigo no checkout: erro na tela e nenhum redirect para o preco cheio', async () => {
    auth.isSignedIn = true;
    founder.current = active;
    createCheckoutSession.mockRejectedValue(new CheckoutError('This offer is no longer available.', 'founder_offer_unavailable', 409));
    const location = stubLocation(`https://tickrify.com/dashboard/plans?offer=${CODE}`);

    render(<PricingCards />);
    await userEvent.click(screen.getByRole('button', { name: /claim my christmas price/i }));

    await waitFor(() => expect(createCheckoutSession).toHaveBeenCalledTimes(1));
    expect(location.assigned).toBe('');
  });
});

describe('PricingCards no painel (layout dash, Plans.dc.html)', () => {
  beforeEach(() => {
    createCheckoutSession.mockReset();
  });

  afterEach(() => {
    cleanup();
    founder.current = null;
    getSubscription.mockReset().mockResolvedValue(null);
  });

  it('quem nao assina: tres cartoes, codigo de parceiro aberto e cartao de Natal so com a oferta valendo', async () => {
    auth.isSignedIn = true;
    auth.getToken.mockReset().mockResolvedValue('tok');
    founder.current = { active: true, priceUsd: 14.99, seatsLeft: null, expiresAt: null };
    render(<MemoryRouter><PricingCards layout="dash" /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Start weekly' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Get monthly' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Get yearly' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: /partner code/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /claim my christmas price/i })).toBeTruthy();
    expect(screen.queryByText('Current plan')).toBeNull();
  });

  it('assinante: selo Current plan no ciclo dele e Manage subscription leva a Configuracoes', async () => {
    auth.isSignedIn = true;
    auth.getToken.mockReset().mockResolvedValue('tok');
    founder.current = { active: true, priceUsd: 14.99, seatsLeft: null, expiresAt: null };
    getSubscription.mockResolvedValue({ id: 'sub_1', status: 'active', plan: 'starter', billingCycle: 'yearly', currentPeriodEnd: null, cancelAtPeriodEnd: false, accessEndsAt: null, nextChargeAt: null, amount: 290, currency: 'usd', manageable: true, canReactivate: false });
    const { container } = render(<MemoryRouter><PricingCards layout="dash" /></MemoryRouter>);
    const manage = await screen.findAllByRole('link', { name: 'Manage subscription' });
    expect(manage).toHaveLength(3);
    expect(manage[0].getAttribute('href')).toBe('/dashboard/settings');
    const yearly = container.querySelector('[data-plan="yearly"]') as HTMLElement;
    expect(within(yearly).getByText('Current plan')).toBeTruthy();
    expect(screen.getAllByText('Current plan')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /claim my christmas price/i })).toBeNull();
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });
});

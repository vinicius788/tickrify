import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { BAR_ITEMS, MORE_GROUPS, MobileNav, type MobileNavSection } from '@/components/dashboard/MobileNav';

const track = vi.fn();
vi.mock('@/lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/analytics')>()),
  trackCommunityClick: (location: string) => track(location),
}));

const PATHS: Record<MobileNavSection, string> = {
  home: '/dashboard', new: '/dashboard/new', trades: '/dashboard/trades', journal: '/dashboard/journal', watching: '/dashboard/watching', agenda: '/dashboard/agenda',
  strategy: '/dashboard/strategy', plans: '/dashboard/plans', settings: '/dashboard/settings', news: '/dashboard/news', affiliate: '/dashboard/affiliate',
  chat: '/dashboard/chat', market: '/dashboard/market',
};

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function show(activeNav: MobileNavSection | null, counts: { alerts: number; chat: number; news?: number } = { alerts: 0, chat: 0 }, onNewAnalysis = vi.fn()) {
  return render(
    <LanguageProvider>
      <MemoryRouter initialEntries={['/dashboard']}>
        <input aria-label="note" />
        <Routes>
          <Route path="*" element={<Where />} />
        </Routes>
        <MobileNav activeNav={activeNav} linkTo={(s) => PATHS[s]} onNewAnalysis={onNewAnalysis} counts={{ news: 0, ...counts }} signedIn />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

const nav = () => screen.getByTestId('bottom-nav');

describe('ilha de navegacao do celular', () => {
  beforeEach(() => {
    window.localStorage.setItem('tickrify-language', 'en');
  });
  afterEach(cleanup);

  it('barra na ordem combinada: Home, My Trades, +, Watching, Calendar e o Mais, numa nav com nome', () => {
    show('home');
    expect(screen.getByRole('navigation', { name: 'Dashboard navigation' })).toBe(nav());
    const items = [...nav().querySelectorAll('[data-nav]')].map((el) => el.getAttribute('data-nav'));
    expect(items).toEqual(['home', 'trades', 'new', 'watching', 'agenda', 'more']);
    expect(BAR_ITEMS).toHaveLength(5);
    expect(within(nav()).getByRole('link', { name: 'Calendar' }).getAttribute('href')).toBe('/dashboard/agenda');
  });

  it.each([['home'], ['trades'], ['new'], ['watching'], ['agenda']] as const)('item ativo pela URL: %s', (section) => {
    show(section);
    const current = nav().querySelectorAll('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute('data-nav')).toBe(section);
  });

  it.each([['journal'], ['strategy'], ['plans'], ['settings'], ['affiliate'], ['news'], ['chat']] as const)('area dentro do Mais (%s) marca o Mais, sem aria-current na ilha', (section) => {
    show(section);
    expect(nav().querySelector('[aria-current="page"]')).toBeNull();
    expect(nav().querySelector('[data-nav="more"]')?.className).toContain('text-[var(--island-fg-active)]');
  });

  it('cada item tem no minimo 44 px de toque e foco visivel', () => {
    show('home');
    for (const el of nav().querySelectorAll('[data-nav]')) {
      expect(el.className).toContain('min-h-[52px]');
      expect(el.className).toContain('focus-visible:outline');
    }
  });

  it('contadores: alertas no Watching da barra; chat no Mais, somado no botao do Mais', () => {
    show('home', { alerts: 2, chat: 3 });
    expect(within(nav()).getByLabelText('2 price alerts reached').textContent).toBe('2');
    expect(nav().querySelector('[data-nav="watching"] [data-testid="bottom-nav-counter"]')).not.toBeNull();
    expect(within(nav()).getByLabelText('3 new in More').textContent).toBe('3');
    fireEvent.click(within(nav()).getByRole('button', { name: /More/ }));
    const sheet = screen.getByTestId('bottom-nav-more');
    expect(within(sheet).getByLabelText(/3/).textContent).toBe('3');
    expect(within(sheet).queryByRole('link', { name: /Watching/ })).toBeNull();
    fireEvent.click(nav().querySelector('[data-nav="watching"]')!);
    expect(screen.getByTestId('where').textContent).toBe('/dashboard/watching');
  });

  it('novidades: linha no Mais com o numero de nao vistas, somada na ilha, e leva a /news', () => {
    show('home', { alerts: 0, chat: 0, news: 4 });
    expect(within(nav()).getByLabelText('4 new in More').textContent).toBe('4');
    fireEvent.click(within(nav()).getByRole('button', { name: /More/ }));
    const sheet = screen.getByTestId('bottom-nav-more');
    expect(within(sheet).getByLabelText('4 new').textContent).toBe('4');
    fireEvent.click(within(sheet).getByRole('link', { name: /What's new/ }));
    expect(screen.getByTestId('where').textContent).toBe('/dashboard/news');
  });

  it('sem contador, nenhum circulo vermelho', () => {
    show('home');
    expect(screen.queryByTestId('bottom-nav-counter')).toBeNull();
  });

  it('Mais abre a folha em 3 grupos com titulo, na ordem combinada, e navega pela URL', () => {
    show('home');
    fireEvent.click(within(nav()).getByRole('button', { name: 'More' }));
    const sheet = screen.getByTestId('bottom-nav-more');
    expect(within(sheet).getAllByRole('listitem')).toHaveLength(MORE_GROUPS.flatMap((g) => g.items).length);
    const groups = within(sheet).getAllByRole('region');
    expect(groups.map((g) => g.getAttribute('aria-labelledby'))).toEqual(MORE_GROUPS.map((g) => `more-group-${g.id}`));
    const names = groups.map((g) => [
      within(g).getByRole('heading').textContent,
      within(g).getAllByRole('link').map((a) => a.textContent),
    ]);
    expect(names).toEqual([
      ['Trading', ['Journal', 'Strategy', 'Market chat']],
      ['Account', ['Plans', 'Settings', 'Affiliate program']],
      ['Help', ["What's new", 'Chat with Vinícius', 'Join our Discord community']],
    ]);
    fireEvent.click(within(sheet).getByRole('link', { name: 'Plans' }));
    expect(screen.getByTestId('where').textContent).toBe('/dashboard/plans');
  });

  it('Mais: Discord na ultima linha do Help abre em nova aba com o evento; chat abre a pagina /dashboard/chat', () => {
    show('home');
    fireEvent.click(within(nav()).getByRole('button', { name: 'More' }));
    const discord = within(screen.getByTestId('bottom-nav-more')).getByRole('link', { name: 'Join our Discord community' });
    expect(discord.getAttribute('target')).toBe('_blank');
    expect(discord.getAttribute('rel')).toBe('noopener noreferrer');
    fireEvent.click(discord);
    expect(track).toHaveBeenCalledWith('app');
    fireEvent.click(within(nav()).getByRole('button', { name: 'More' }));
    fireEvent.click(within(screen.getByTestId('bottom-nav-more')).getByRole('link', { name: /Chat/ }));
    expect(screen.getByTestId('where').textContent).toBe('/dashboard/chat');
  });

  it('Analisar chama o envio limpo (o mesmo da barra lateral)', () => {
    const onNew = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    show('home', { alerts: 0, chat: 0 }, onNew);
    fireEvent.click(nav().querySelector('[data-nav="new"]')!);
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it('campo de texto em foco (teclado aberto): a ilha some e a bolha volta ao lugar', async () => {
    show('home');
    expect(nav().hidden).toBe(false);
    expect(document.documentElement.hasAttribute('data-bottom-nav')).toBe(true);
    const input = screen.getByLabelText('note');
    act(() => input.focus());
    expect(nav().hidden).toBe(true);
    expect(document.documentElement.hasAttribute('data-bottom-nav')).toBe(false);
    await act(async () => {
      input.blur();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(nav().hidden).toBe(false);
  });

  it('desmontar tira a marca do html (a bolha volta no resto do site)', () => {
    const { unmount } = show('home');
    unmount();
    expect(document.documentElement.hasAttribute('data-bottom-nav')).toBe(false);
  });
});

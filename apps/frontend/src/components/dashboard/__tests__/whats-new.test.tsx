import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WhatsNewPage, { GUIDE_STEPS, WHATS_NEW, unseenCount, useWhatsNewUnseen } from '@/components/dashboard/WhatsNew';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { getTranslations } from '@/lib/i18n';

const track = vi.fn();
vi.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => track(...a) }));

const renderPage = () =>
  render(
    <MemoryRouter>
      <LanguageProvider>
        <WhatsNewPage base="/dashboard" eyebrow={null} />
      </LanguageProvider>
    </MemoryRouter>,
  );

describe('novidades do painel', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('tickrify-language', 'en');
    track.mockClear();
  });
  afterEach(cleanup);

  it('lista do mais novo para o mais velho, ids unicos, datas validas', () => {
    const dates = WHATS_NEW.map((i) => i.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(new Set(WHATS_NEW.map((i) => i.id)).size).toBe(WHATS_NEW.length);
    for (const d of dates) expect(Number.isFinite(Date.parse(d))).toBe(true);
  });

  it('textos nos 6 idiomas para todo item, sem travessao', () => {
    for (const language of ['pt', 'en', 'es', 'fr', 'de', 'ja'] as const) {
      const w = getTranslations(language).whatsNew;
      for (const text of [w.menu, w.title, w.sub, w.newTag, w.badge]) expect(text).not.toMatch(/[—–]/);
      expect(w.badge).toContain('{n}');
      for (const item of WHATS_NEW) {
        expect(w.items[item.id].title).toBeTruthy();
        expect(w.items[item.id].body).toBeTruthy();
        expect(`${w.items[item.id].title}${w.items[item.id].body}`).not.toMatch(/[—–]/);
      }
    }
  });

  it('nao vistas: sem registro conta os ultimos 14 dias; com registro, so as mais novas', () => {
    const newest = Date.parse(`${WHATS_NEW[0].date}T12:00:00Z`);
    expect(unseenCount(WHATS_NEW[0].date, newest)).toBe(0);
    expect(unseenCount(null, newest + 60 * 24 * 3600_000)).toBe(0);
    const fresh = WHATS_NEW.filter((i) => newest - Date.parse(`${i.date}T12:00:00Z`) < 14 * 24 * 3600_000).length;
    expect(unseenCount(null, newest)).toBe(fresh);
    expect(unseenCount('2000-01-01', newest)).toBe(WHATS_NEW.length);
  });

  it('abrir a pagina marca tudo como visto e o contador do menu zera na hora', () => {
    window.localStorage.setItem('tk.whatsNewSeen', '2000-01-01');
    const { result } = renderHook(() => useWhatsNewUnseen());
    expect(result.current).toBe(WHATS_NEW.length);
    act(() => {
      renderPage();
    });
    expect(result.current).toBe(0);
    expect(window.localStorage.getItem('tk.whatsNewSeen')).toBe(WHATS_NEW[0].date);
    expect(track).toHaveBeenCalledWith('whats_new_viewed', { unseen: WHATS_NEW.length });
    // O que era novo ao abrir continua marcado nesta visita.
    expect(screen.getAllByText('New')).toHaveLength(WHATS_NEW.length);
  });

  it('item com destino abre a area do painel e registra o clique', () => {
    renderPage();
    const list = screen.getByTestId('whats-new-list');
    const first = within(list).getAllByRole('listitem')[WHATS_NEW.findIndex((item) => item.id === 'openTradeAlerts')];
    expect(within(first).getByText(getTranslations('en').whatsNew.items.openTradeAlerts.title)).toBeTruthy();
    const link = within(first).getByRole('link');
    expect(link.getAttribute('href')).toBe('/dashboard/trades');
    fireEvent.click(link);
    expect(track).toHaveBeenCalledWith('whats_new_item_clicked', { id: 'openTradeAlerts' });
  });

  it('blocos do "The new Tickrify" e passos do guia nos 6 idiomas, sem travessao, com "a second opinion, not a signal"', () => {
    const item = WHATS_NEW.find((i) => i.id === 'newTickrify');
    expect(item?.date).toBe('2026-12-10');
    expect(item?.blocks?.length).toBe(8);
    expect(GUIDE_STEPS.length).toBeGreaterThanOrEqual(8);
    expect(GUIDE_STEPS.length).toBeLessThanOrEqual(10);
    for (const language of ['pt', 'en', 'es', 'fr', 'de', 'ja'] as const) {
      const w = getTranslations(language).whatsNew;
      const texts = [w.open, w.guide.title, w.guide.sub, w.guide.show, w.guide.hide, w.guide.when];
      for (const block of item!.blocks!) texts.push(w.blocks[block.id].title, w.blocks[block.id].body);
      for (const step of GUIDE_STEPS) texts.push(w.guide.steps[step.id].title, w.guide.steps[step.id].what, w.guide.steps[step.id].when);
      for (const text of texts) {
        expect(text).toBeTruthy();
        expect(text).not.toMatch(/[—–]/);
      }
    }
    expect(getTranslations('en').whatsNew.guide.sub).toContain('a second opinion, not a signal');
  });

  it('bloco abre a tela e registra o clique com o bloco', () => {
    renderPage();
    const list = screen.getByTestId('whats-new-list');
    const index = WHATS_NEW.findIndex((item) => item.id === 'newTickrify');
    const first = within(list).getAllByRole('listitem')[index];
    const links = within(first).getAllByRole('link', { name: 'Open' });
    expect(links.map((a) => a.getAttribute('href'))).toEqual(WHATS_NEW[index].blocks!.map((b) => `/dashboard${b.to}`));
    fireEvent.click(links[2]);
    expect(track).toHaveBeenCalledWith('whats_new_item_clicked', { id: 'newTickrify', block: 'calendar' });
  });

  it('guia: aberto na primeira visita, fechado nas seguintes, lembra a escolha e registra os eventos', () => {
    const guide = () => screen.getByTestId('whats-new-guide');
    renderPage();
    expect(within(guide()).getAllByRole('listitem')).toHaveLength(GUIDE_STEPS.length);
    fireEvent.click(within(guide()).getAllByRole('link', { name: 'Open' })[0]);
    expect(track).toHaveBeenCalledWith('guide_step_clicked', { step: 'send' });
    cleanup();
    renderPage();
    expect(within(guide()).queryAllByRole('listitem')).toHaveLength(0);
    fireEvent.click(within(guide()).getByRole('button', { name: /How to use Tickrify/ }));
    expect(track).toHaveBeenCalledWith('guide_toggled', { open: true });
    expect(within(guide()).getAllByRole('listitem')).toHaveLength(GUIDE_STEPS.length);
    cleanup();
    renderPage();
    expect(within(guide()).getAllByRole('listitem')).toHaveLength(GUIDE_STEPS.length);
    fireEvent.click(within(guide()).getByRole('button', { name: /How to use Tickrify/ }));
    expect(track).toHaveBeenCalledWith('guide_toggled', { open: false });
    expect(window.localStorage.getItem('tk.guideOpen')).toBe('0');
  });
});

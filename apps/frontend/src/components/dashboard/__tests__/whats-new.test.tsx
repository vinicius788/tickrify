import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WhatsNewPage, { WHATS_NEW, unseenCount, useWhatsNewUnseen } from '@/components/dashboard/WhatsNew';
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
      for (const text of [w.menu, w.title, w.sub, w.newTag, w.open, w.badge]) expect(text).not.toMatch(/[—–]/);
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
    const link = within(first).getByRole('link', { name: 'Open' });
    expect(link.getAttribute('href')).toBe('/dashboard/trades');
    fireEvent.click(link);
    expect(track).toHaveBeenCalledWith('whats_new_item_clicked', { id: 'openTradeAlerts' });
  });
});

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RitualRows } from '@/components/dashboard/NotificationsCard';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { getTranslations } from '@/lib/i18n';

vi.mock('@/lib/api', () => ({ buildApiUrl: (p: string) => `https://api.test${p}` }));

const getToken = vi.fn().mockResolvedValue('tok');

function renderCard(language = 'en') {
  window.localStorage.setItem('tickrify-language', language);
  return render(
    <LanguageProvider>
      <ul><RitualRows getToken={getToken} /></ul>
    </LanguageProvider>,
  );
}

describe('rituais nas Configuracoes', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('le a conta: resumo desligado, niveis ligados por padrao', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ weeklyDigest: false }) }));
    renderCard();
    const weekly = screen.getByRole('switch', { name: 'Weekly summary' });
    await waitFor(() => expect(weekly.getAttribute('aria-checked')).toBe('false'));
    expect(screen.getByRole('switch', { name: "Today's levels" }).getAttribute('aria-checked')).toBe('true');
  });

  it('desligar grava na conta; falha volta ao estado anterior e avisa', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ weeklyDigest: true, premarketLevels: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ premarketLevels: false }) })
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    renderCard();
    const levels = screen.getByRole('switch', { name: "Today's levels" });
    await waitFor(() => expect((levels as HTMLButtonElement).disabled).toBe(false));
    await user.click(levels);
    expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/auth/preferences', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ premarketLevels: false }) }));
    await waitFor(() => expect(levels.getAttribute('aria-checked')).toBe('false'));
    const weekly = screen.getByRole('switch', { name: 'Weekly summary' });
    await waitFor(() => expect((weekly as HTMLButtonElement).disabled).toBe(false));
    await user.click(weekly);
    await waitFor(() => expect(weekly.getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByRole('status').textContent).toBe(getTranslations('en').settings.actionFailed);
  });

  it('textos nos 6 idiomas, sem travessao', () => {
    for (const language of ['pt', 'en', 'es', 'fr', 'de', 'ja'] as const) {
      const s = getTranslations(language).settings;
      for (const text of [s.ritualWeeklyTitle, s.ritualWeeklySub, s.ritualPremarketTitle, s.ritualPremarketSub]) {
        expect(text).toBeTruthy();
        expect(text).not.toMatch(/[—–]/);
      }
    }
  });
});

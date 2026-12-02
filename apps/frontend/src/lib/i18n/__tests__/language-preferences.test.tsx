import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountLanguageSync, LanguageProvider, useLanguage } from '../LanguageContext';
import { getStoredLanguage, getStoredLanguageAt, STORAGE_AT_KEY, STORAGE_KEY } from '../index';

const state = vi.hoisted(() => ({ isLoaded: true, userId: null as string | null, getToken: vi.fn(), toast: vi.fn() }));
vi.mock('@clerk/clerk-react', () => ({ useAuth: () => ({ isLoaded: state.isLoaded, userId: state.userId, getToken: state.getToken }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: state.toast }));
const fetchMock = vi.fn();
const response = (language: unknown, languageUpdatedAt: string | null = null) => ({ ok: true, json: async () => ({ language, languageUpdatedAt }) });
const OLD = '2026-11-01T10:00:00.000Z';
const NEW = '2026-12-02T18:00:00.000Z';
const patches = () => fetchMock.mock.calls.filter(([, init]) => init.method === 'PATCH').map(([, init]) => JSON.parse(init.body).language);
const renders: string[] = [];
function Choice() {
  const { language, setLanguage } = useLanguage();
  renders.push(language);
  return <><output data-testid="language">{language}</output><button onClick={() => setLanguage('es')}>ES</button><button onClick={() => setLanguage('ja')}>JA</button></>;
}
const tree = () => <LanguageProvider><AccountLanguageSync fallback={<span data-testid="loader" />}><Choice /></AccountLanguageSync></LanguageProvider>;
const choose = (language: string, at: string) => {
  localStorage.setItem(STORAGE_KEY, language);
  localStorage.setItem(STORAGE_AT_KEY, String(Date.parse(at)));
};
/** O que o navegador entrega a esta aba quando OUTRA aba grava (idioma primeiro, data depois). */
const otherTab = (language: string, at: string) => act(() => {
  localStorage.setItem(STORAGE_KEY, language);
  window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: language }));
  localStorage.setItem(STORAGE_AT_KEY, String(Date.parse(at)));
  window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_AT_KEY, newValue: String(Date.parse(at)) }));
});

beforeEach(() => {
  localStorage.clear();
  renders.length = 0;
  window.history.pushState({}, '', '/');
  state.isLoaded = true;
  state.userId = null;
  state.getToken.mockReset().mockImplementation(async () => `token-${state.userId}`);
  state.toast.mockReset();
  fetchMock.mockReset().mockResolvedValue(response(null));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.pushState({}, '', '/'); });

describe('language preference lifecycle', () => {
  it('defaults to English and keeps a dated guest choice after remount without API writes', () => {
    const view = render(tree());
    expect(screen.getByTestId('language').textContent).toBe('en');
    fireEvent.click(screen.getByText('ES'));
    expect(document.documentElement.lang).toBe('es');
    expect(getStoredLanguageAt()).toBeGreaterThan(0);
    view.unmount();
    render(tree());
    expect(screen.getByTestId('language').textContent).toBe('es');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('account choice newer than the device: the account wins and nothing is written back', async () => {
    choose('pt', OLD);
    state.userId = 'a';
    fetchMock.mockResolvedValue(response('en', NEW));
    render(tree());
    await waitFor(() => expect(screen.getByTestId('language').textContent).toBe('en'));
    expect(localStorage.getItem(STORAGE_KEY)).toBe('en');
    expect(getStoredLanguageAt()).toBe(Date.parse(NEW));
    expect(patches()).toEqual([]);
  });

  it('device choice newer than the account: the device wins and is saved to the account', async () => {
    choose('pt', NEW);
    state.userId = 'a';
    const serverAt = '2026-12-02T18:00:05.000Z';
    fetchMock.mockImplementation(async (_url, init) => (init.method === 'PATCH' ? response('pt', serverAt) : response('en', OLD)));
    render(tree());
    await waitFor(() => expect(patches()).toEqual(['pt']));
    expect(screen.getByTestId('language').textContent).toBe('pt');
    // A data do servidor vira a do aparelho: no proximo login empatam e nada e regravado.
    await waitFor(() => expect(getStoredLanguageAt()).toBe(Date.parse(serverAt)));
    expect(renders.every(language => language === 'pt')).toBe(true);
  });

  it('device without a dated choice (old visitor): the account wins, even an old undated account choice', async () => {
    localStorage.setItem(STORAGE_KEY, 'pt');
    state.userId = 'owner';
    fetchMock.mockResolvedValue(response('en', null));
    render(tree());
    await waitFor(() => expect(screen.getByTestId('language').textContent).toBe('en'));
    expect(localStorage.getItem(STORAGE_KEY)).toBe('en');
    expect(patches()).toEqual([]);
  });

  it('keeps an undated local choice when the account has never selected a language', async () => {
    localStorage.setItem(STORAGE_KEY, 'pt');
    state.userId = 'new-account';
    render(tree());
    await waitFor(() => expect(screen.getByTestId('language').textContent).toBe('pt'));
    expect(localStorage.getItem(STORAGE_KEY)).toBe('pt');
    expect(patches()).toEqual([]);
  });

  it('a dated local choice is saved to an account that has never selected a language', async () => {
    choose('fr', OLD);
    state.userId = 'new-account';
    render(tree());
    await waitFor(() => expect(patches()).toEqual(['fr']));
    expect(screen.getByTestId('language').textContent).toBe('fr');
  });

  it('a choice made on this device is restored on another device and after logout/login', async () => {
    const saved = new Map<string, { language: string; at: string }>([['a', { language: 'ja', at: OLD }]]);
    fetchMock.mockImplementation(async (_url, init) => {
      const user = init.headers.Authorization.replace('Bearer token-', '');
      if (init.method === 'PATCH') saved.set(user, { language: JSON.parse(init.body).language, at: new Date().toISOString() });
      const row = saved.get(user);
      return response(row?.language ?? null, row?.at ?? null);
    });
    state.userId = 'a';
    const view = render(tree());
    await waitFor(() => expect(screen.getByTestId('language').textContent).toBe('ja'));
    fireEvent.click(screen.getByText('ES'));
    await waitFor(() => expect(saved.get('a')?.language).toBe('es'));
    state.userId = null;
    view.rerender(tree());
    view.unmount();
    localStorage.clear(); // another device
    state.userId = 'a';
    render(tree());
    await waitFor(() => expect(screen.getByTestId('language').textContent).toBe('es'));
    expect(patches()).toEqual(['es']);
  });

  it('two tabs do not alternate: only a newer choice from another tab applies, and this tab never writes back', async () => {
    choose('pt', '2026-12-02T12:00:00.000Z');
    render(tree());
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    // Aba velha regrava um idioma com data mais antiga (o ping-pong de antes).
    otherTab('en', OLD);
    expect(screen.getByTestId('language').textContent).toBe('pt');
    // Escolha mais nova em outra aba vale aqui.
    otherTab('ja', NEW);
    expect(screen.getByTestId('language').textContent).toBe('ja');
    // Gravacao sem data (aba com o codigo antigo) nao mexe nesta aba.
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: 'de' })); });
    expect(screen.getByTestId('language').textContent).toBe('ja');
    // Repetir eventos nao alterna nada.
    otherTab('en', OLD);
    otherTab('ja', NEW);
    expect(screen.getByTestId('language').textContent).toBe('ja');
    expect(writes.mock.calls.filter(([key]) => key === STORAGE_KEY || key === STORAGE_AT_KEY)).toHaveLength(8); // so as do otherTab
  });

  it('never renders the logged area in the wrong language before the account is resolved', async () => {
    window.history.pushState({}, '', '/dashboard');
    localStorage.setItem(STORAGE_KEY, 'pt');
    state.isLoaded = false;
    let answer!: (value: unknown) => void;
    fetchMock.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    const view = render(tree());
    expect(screen.getByTestId('loader')).toBeTruthy();
    state.isLoaded = true;
    state.userId = 'owner';
    view.rerender(tree());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('loader')).toBeTruthy();
    expect(renders).toEqual([]);
    await act(async () => answer(response('en', NEW)));
    await waitFor(() => expect(screen.getByTestId('language').textContent).toBe('en'));
    expect(renders.every(language => language === 'en')).toBe(true);
  });

  it('public pages do not wait for Clerk', () => {
    state.isLoaded = false;
    localStorage.setItem(STORAGE_KEY, 'pt');
    render(tree());
    expect(screen.getByTestId('language').textContent).toBe('pt');
    expect(screen.queryByTestId('loader')).toBeNull();
  });

  it('does not apply a late response from the previous account', async () => {
    let finish!: (value: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(response('pt', NEW));
    state.userId = 'a';
    const view = render(tree());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    state.userId = 'b';
    view.rerender(tree());
    await waitFor(() => expect(screen.getByTestId('language').textContent).toBe('pt'));
    await act(async () => finish(response('ja', '2099-01-01T00:00:00.000Z')));
    expect(screen.getByTestId('language').textContent).toBe('pt');
  });

  it('serializes rapid changes so the last selection is what the server stores', async () => {
    state.userId = 'a';
    render(tree());
    await screen.findByTestId('language');
    fireEvent.click(screen.getByText('ES'));
    fireEvent.click(screen.getByText('JA'));
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()).toEqual(['es', 'ja']);
  });

  it('works with blocked localStorage and reports a failed account write', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    state.userId = 'a';
    fetchMock.mockResolvedValueOnce(response('ja')).mockRejectedValue(new Error('offline'));
    render(tree());
    await waitFor(() => expect(screen.getByTestId('language').textContent).toBe('ja'));
    fireEvent.click(screen.getByText('ES'));
    expect(screen.getByTestId('language').textContent).toBe('es');
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
  });

  it('rejects prototype names and invalid language values from localStorage', () => {
    for (const value of ['toString', '__proto__', 'EN', 'xx']) {
      localStorage.setItem(STORAGE_KEY, value);
      expect(getStoredLanguage()).toBe('en');
    }
    localStorage.setItem(STORAGE_AT_KEY, 'garbage');
    expect(getStoredLanguageAt()).toBeNull();
  });
});

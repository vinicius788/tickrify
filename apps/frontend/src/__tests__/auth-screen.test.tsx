import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const auth = { isLoaded: false, isSignedIn: false };
vi.mock('@clerk/clerk-react', () => ({
  useAuth: () => auth,
  ClerkFailed: () => null,
  SignIn: () => null,
  SignUp: () => null,
  GoogleOneTap: () => null,
  SignedOut: () => null,
}));
vi.mock('@/components/layout/SiteLayout', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@/hooks/useSeo', () => ({ useSeo: () => undefined, seoFor: () => ({}) }));
const track = vi.fn();
vi.mock('@/lib/analytics', () => ({ track: (...args: unknown[]) => track(...args) }));

import { AuthScreen } from '../App';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';

const ClerkForm = () => <div className="cl-rootBox">form</div>;

describe('AuthScreen: aviso de Clerk sem carregar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    track.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('nao avisa nem manda evento ao trocar de sign-in para sign-up depois de 10 s com o Clerk carregado', () => {
    auth.isLoaded = true;
    const { unmount } = render(<LanguageProvider><AuthScreen seoPath="/sign-in"><ClerkForm /></AuthScreen></LanguageProvider>);
    act(() => { vi.advanceTimersByTime(15_000); });
    unmount();
    render(<LanguageProvider><AuthScreen seoPath="/sign-up">{null}</AuthScreen></LanguageProvider>);
    act(() => { vi.advanceTimersByTime(11_000); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(track).not.toHaveBeenCalled();
  });

  it('conta os 10 s de novo depois que o Clerk montou no sign-in', () => {
    auth.isLoaded = false;
    const { unmount } = render(<LanguageProvider><AuthScreen seoPath="/sign-in"><ClerkForm /></AuthScreen></LanguageProvider>);
    act(() => { vi.advanceTimersByTime(15_000); });
    unmount();
    render(<LanguageProvider><AuthScreen seoPath="/sign-up">{null}</AuthScreen></LanguageProvider>);
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => { vi.advanceTimersByTime(6_000); });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(track).toHaveBeenCalledWith('clerk_load_failed', expect.objectContaining({ page: 'sign-up', reason: 'timeout' }));
  });
});

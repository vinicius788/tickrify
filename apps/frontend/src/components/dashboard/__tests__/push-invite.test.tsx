import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { PushInvite } from '@/components/dashboard/PushCard';

const enable = vi.fn();
let state: Record<string, unknown> = {};
vi.mock('@/lib/push', () => ({ usePush: () => state }));
vi.mock('@/lib/analytics', () => ({ track: vi.fn() }));

const base = {
  support: 'supported', available: true, known: true, subscribed: false, denied: false, sync: async () => undefined,
  enable: { mutate: enable, isPending: false }, disable: { mutate: vi.fn(), isPending: false }, test: { mutate: vi.fn(), isPending: false },
};
const view = () => render(<LanguageProvider><PushInvite /></LanguageProvider>);

describe('convite de notificacao no Watch', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tickrify-language', 'en');
    enable.mockClear();
    state = { ...base };
  });
  afterEach(() => cleanup());

  it('Android: convida e o botao pede a permissao vindo do Watch', () => {
    view();
    expect(screen.getByText('Get this alert on your phone the moment price gets there.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }));
    expect(enable).toHaveBeenCalledWith('watch');
  });

  it('iPhone fora da Tela de Inicio: ensina a instalar, sem botao de ativar', () => {
    state = { ...base, support: 'install_ios' };
    view();
    expect(screen.getByText(/add Tickrify to your Home Screen/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
  });

  it('dispensar some e fica dispensado neste aparelho', () => {
    view();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByTestId('push-invite')).toBeNull();
    cleanup();
    view();
    expect(screen.queryByTestId('push-invite')).toBeNull();
  });

  it('nao aparece ligado, negado, sem suporte, sem servidor ou antes de saber', () => {
    for (const extra of [{ subscribed: true }, { denied: true }, { support: 'unsupported' }, { available: false }, { known: false }]) {
      state = { ...base, ...extra };
      view();
      expect(screen.queryByTestId('push-invite')).toBeNull();
      cleanup();
    }
  });
});

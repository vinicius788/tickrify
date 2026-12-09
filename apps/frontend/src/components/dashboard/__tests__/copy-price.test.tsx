import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyPrice, PriceTemplate } from '@/components/dashboard/CopyPrice';
import { parsePriceInput, plainPrice } from '@/lib/trading-ui';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import en from '@/lib/i18n/en';

const track = vi.fn();
vi.mock('@/lib/analytics', () => ({ track: (...args: unknown[]) => track(...args) }));

const writeText = vi.fn();

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  track.mockReset();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  cleanup();
});

describe('CopyPrice', () => {
  it('copia o numero da tela, sem separador nem moeda, e mostra Copied', async () => {
    render(<LanguageProvider><CopyPrice value={74470.5} text="$74,470.50" /></LanguageProvider>);
    const button = screen.getByRole('button', { name: `${en.analysis.result.copyPrice}: $74,470.50` });
    await userEvent.click(button);
    expect(writeText).toHaveBeenCalledWith('74470.50');
    expect((await screen.findByRole('status')).textContent).toBe(en.analysis.result.copied);
  });

  it('manda price_copied so com o campo, nunca o valor', async () => {
    render(<LanguageProvider><CopyPrice value={3778.97} text="$3,778.97" field="tp1" /></LanguageProvider>);
    await userEvent.click(screen.getByRole('button'));
    expect(writeText).toHaveBeenCalledWith('3778.97');
    expect(track).toHaveBeenCalledWith('price_copied', { field: 'tp1' });
    expect(JSON.stringify(track.mock.calls)).not.toContain('3778');
  });

  it('funciona pelo teclado com Enter e Espaco', async () => {
    render(<LanguageProvider><CopyPrice value={1.0855} text="1.0855" /></LanguageProvider>);
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button'));
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenLastCalledWith('1.0855');
  });

  it('sem valor numerico vira so texto', () => {
    render(<LanguageProvider><CopyPrice value={null} text="n/a" /></LanguageProvider>);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('n/a')).toBeTruthy();
  });

  it('PriceTemplate troca cada marcador por um botao de copiar', async () => {
    render(
      <LanguageProvider>
        <PriceTemplate template="Stop {stop} · Target {target}" prices={{ stop: { value: 74310, text: '$74,310' }, target: { value: 74710, text: '$74,710' } }} />
      </LanguageProvider>,
    );
    expect(screen.getAllByRole('button')).toHaveLength(2);
    await userEvent.click(screen.getAllByRole('button')[1]);
    expect(writeText).toHaveBeenCalledWith('74710');
  });

  it('preco com casas a mais copia so as casas da tela (bug do ouro 30/11)', async () => {
    render(<LanguageProvider><CopyPrice value={3642.43046} text="$ 3.642,43" /></LanguageProvider>);
    await userEvent.click(screen.getByRole('button'));
    expect(writeText).toHaveBeenCalledWith('3642.43');
  });
});

describe('plainPrice e parsePriceInput', () => {
  it('segue as casas do texto em qualquer idioma, inclusive arredondando para cima', () => {
    expect(plainPrice(3642.43046, '$ 3,642.43')).toBe('3642.43');
    expect(plainPrice(3642.996, '$ 3.643,00')).toBe('3643.00');
    expect(plainPrice(1.085512, '1,08551')).toBe('1.08551');
    expect(plainPrice(157.1234, '157,123')).toBe('157.123');
    expect(plainPrice(0.000123456, '$ 0,00012')).toBe('0.00012');
    expect(plainPrice(3642.43046, 'N/A')).toBe('3642.43');
  });

  it('le o que o trader cola ou digita', () => {
    expect(parsePriceInput('3642.43')).toBe(3642.43);
    expect(parsePriceInput('3.642,43')).toBe(3642.43);
    expect(parsePriceInput('3,642.43')).toBe(3642.43);
    expect(parsePriceInput('$ 3.642,43')).toBe(3642.43);
    expect(parsePriceInput('1,0855')).toBe(1.0855);
    expect(parsePriceInput('1.234.567')).toBe(1234567);
    expect(parsePriceInput('abc')).toBeNaN();
    expect(parsePriceInput('')).toBeNaN();
  });
});

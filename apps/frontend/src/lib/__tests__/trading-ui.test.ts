import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getScenarioMeta, normalizeConfluenceScore, resolveSignalState, signalStateTone, breakevenWinRate, readerVetoLabel, READER_VETO_CODES } from '@/lib/trading-ui';
import en from '@/lib/i18n/en';
import pt from '@/lib/i18n/pt';
import es from '@/lib/i18n/es';
import fr from '@/lib/i18n/fr';
import de from '@/lib/i18n/de';
import ja from '@/lib/i18n/ja';

// Estes casos impedem que uma mudança visual converta WAIT em NEUTRAL ou em um sinal de compra/venda.
describe('cenário separado da ação', () => {
  it('preserva o viés direcional mesmo quando a ação é aguardar', () => {
    expect(getScenarioMeta('bullish', 'WAIT').label).toBe('BULLISH');
    expect(getScenarioMeta('bearish', 'WAIT').label).toBe('BEARISH');
  });

  it('usa o viés explícito, mesmo quando difere da ação', () => {
    expect(getScenarioMeta('neutral', 'BUY').label).toBe('NEUTRAL');
  });

  it('mantém compatibilidade com análises antigas sem viés persistido', () => {
    expect(getScenarioMeta(null, 'BUY').label).toBe('BULLISH');
    expect(getScenarioMeta(null, 'SELL').label).toBe('BEARISH');
    expect(getScenarioMeta(null, 'WAIT').label).toBe('NEUTRAL');
  });
});


// Synthetic contract cases: confluenceScore is percentage points (0..100),
// not factorsPresent and not a probability on a second scale.
describe('v7.7 Lote A — percentage presentation', () => {
  it.each([[0, 0], [0.85, 1], [1, 1], [7, 7], [8, 8], [10, 10], [71.43, 71], [100, 100]])(
    'displays confluenceScore=%s as %s/100 without inferring another unit', (score, percent) => {
      expect(normalizeConfluenceScore(score)).toEqual({ percent, display: `${percent}/100` });
    },
  );
  it.each([NaN, Infinity, -Infinity])('keeps non-finite scores unavailable: %s', score => {
    expect(normalizeConfluenceScore(score)).toEqual({ percent: 0, display: 'N/A' });
  });
});

describe('estado do copiloto', () => {
  it('usa o estado gravado; sem ele, a regra do historico do servidor', () => {
    expect(resolveSignalState('WATCH', 'BUY', 'market')).toBe('WATCH');
    expect(resolveSignalState(undefined, 'BUY', 'market')).toBe('ENTER_NOW');
    expect(resolveSignalState(undefined, 'SELL', 'limit')).toBe('ARMED');
    expect(resolveSignalState(undefined, 'WAIT', null, 'If price closes above 101')).toBe('WATCH');
    expect(resolveSignalState('LIVE', 'HOLD', null, '')).toBe('NO_TRADE');
  });

  it('WATCH e NO_TRADE nunca levam a cor de compra ou venda', () => {
    expect(signalStateTone('ARMED', 'BUY')).toBe('buy');
    expect(signalStateTone('ENTER_NOW', 'SELL')).toBe('sell');
    expect(signalStateTone('WATCH', 'BUY')).toBe('hold');
    expect(signalStateTone('NO_TRADE', 'SELL')).toBe('hold');
  });
});

describe('breakevenWinRate', () => {
  it('1 / (1 + R) em % inteiro', () => {
    expect(breakevenWinRate(1.5)).toBe(40);
    expect(breakevenWinRate(2)).toBe(33);
    expect(breakevenWinRate(1)).toBe(50);
  });
});

describe('motivo do leitor nunca aparece como codigo cru', () => {
  const langs = { en, pt, es, fr, de, ja };

  it('a lista do frontend e a mesma do VETO_REASONS do backend', () => {
    const source = readFileSync(resolve(__dirname, '../../../../backend/src/common/utils/entry-engine.ts'), 'utf8');
    const list = /export const VETO_REASONS = \[([^\]]+)\]/.exec(source)?.[1] ?? '';
    expect([...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual([...READER_VETO_CODES]);
  });

  it.each(READER_VETO_CODES)('%s tem texto humano nos 6 idiomas', (code) => {
    for (const [lang, t] of Object.entries(langs)) {
      const label = readerVetoLabel(code, t.analysis.result.readerVeto);
      expect(label, lang).toBeTruthy();
      expect(label).not.toContain('_');
      expect(label).not.toBe(code);
      expect(readerVetoLabel({ reason: code.toUpperCase() }, t.analysis.result.readerVeto)).toBe(label);
    }
  });

  it('codigo desconhecido ou vazio some', () => {
    for (const veto of ['made_up_reason', '', null, undefined, 42, { reason: 'other' }]) {
      expect(readerVetoLabel(veto, en.analysis.result.readerVeto)).toBeNull();
    }
  });
});

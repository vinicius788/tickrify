import { afterEach, describe, expect, it } from 'vitest';
import { dismissOpenTradeBanner, dismissedOpenTradeBanners, openTradeStaleDays, openTradeToAsk } from '@/lib/open-trade';
import type { OpenTrade } from '@/lib/api';
import en from '@/lib/i18n/en';
import pt from '@/lib/i18n/pt';
import es from '@/lib/i18n/es';
import fr from '@/lib/i18n/fr';
import de from '@/lib/i18n/de';
import ja from '@/lib/i18n/ja';

const NOW = Date.UTC(2026, 11, 19, 15, 0, 0);
const H = 60 * 60 * 1000;
const trade = (hoursAgo: number, over: Partial<OpenTrade> = {}): OpenTrade => ({
  analysisId: 'trade-1', status: 'in_trade', symbol: 'OANDA:XAUUSD', timeframe: '1h', direction: 'BUY',
  since: new Date(NOW - hoursAgo * H).toISOString(), updatedAt: new Date(NOW).toISOString(), ...over,
});

describe('aviso de operacao aberta (19/12/2026)', () => {
  afterEach(() => window.localStorage.removeItem('tickrify_open_trade_banner_dismissed'));

  it('mesmo ativo com menos de 8 h: pergunta', () => {
    expect(openTradeToAsk([trade(7.9)], 'XAU/USD', 'new', NOW, [])?.analysisId).toBe('trade-1');
  });

  it('mesmo ativo com 8 h ou mais: nao pergunta (o caso de 2 dias do XAUUSD)', () => {
    expect(openTradeToAsk([trade(8)], 'XAUUSD', 'new', NOW, [])).toBeNull();
    expect(openTradeToAsk([trade(48)], 'XAUUSD', 'new', NOW, [])).toBeNull();
  });

  it('outro ativo ou a propria analise da operacao: nao pergunta', () => {
    expect(openTradeToAsk([trade(1)], 'EURUSD', 'new', NOW, [])).toBeNull();
    expect(openTradeToAsk([trade(1)], 'XAUUSD', 'trade-1', NOW, [])).toBeNull();
    expect(openTradeToAsk([trade(1)], null, 'new', NOW, [])).toBeNull();
  });

  it('faixa fechada nao volta para a mesma operacao, mas volta para outra', () => {
    dismissOpenTradeBanner('trade-1');
    expect(dismissedOpenTradeBanners()).toEqual(['trade-1']);
    expect(openTradeToAsk([trade(1)], 'XAUUSD', 'new', NOW)).toBeNull();
    expect(openTradeToAsk([trade(1, { analysisId: 'trade-2' })], 'XAUUSD', 'new', NOW)?.analysisId).toBe('trade-2');
  });

  it('marca do My Trades so depois de 3 dias, em dias inteiros', () => {
    expect(openTradeStaleDays(new Date(NOW - 72 * H).toISOString(), NOW)).toBeNull();
    expect(openTradeStaleDays(new Date(NOW - 73 * H).toISOString(), NOW)).toBe(3);
    expect(openTradeStaleDays(new Date(NOW - 10.5 * 24 * H).toISOString(), NOW)).toBe(10);
  });

  // Mesmas palavras do teste da vitrine (LandingPage.test.tsx) e do strong-zones.
  const FORBIDDEN = {
    en: [/\bsignals?\b/i, /win rate/i, /hit rate/i, /guarantee/i, /\bprofit/i],
    pt: [/\bsina(l|is)\b/i, /taxa de acerto/i, /garantid/i, /\blucro/i],
    es: [/\bseñal/i, /tasa de acierto/i, /garantizad/i, /\bganancia/i, /\bbeneficio/i],
    fr: [/\bsigna(l|ux)\b/i, /taux de réussite/i, /garanti/i, /\bprofits?\b/i, /bénéfice/i],
    de: [/signal/i, /trefferquote/i, /gewinnrate/i, /garantiert/i, /\bgewinn/i],
    ja: [/シグナル/, /勝率/, /保証/, /利益/],
  };
  const all = { en, pt, es, fr, de, ja };
  it.each(Object.keys(FORBIDDEN) as Array<keyof typeof FORBIDDEN>)('textos novos sem sinal, acerto, garantia, lucro nem travessao (%s)', (lang) => {
    const tt = all[lang].trade;
    const text = JSON.stringify([tt.openTradeBanner, tt.openTradeBannerCheck, tt.openTradeBannerDismiss, tt.closedIt, all[lang].trades.openForDays, all[lang].whatsNew.items.openTradeNote]);
    for (const pattern of FORBIDDEN[lang]) expect(text).not.toMatch(pattern);
    expect(text).not.toMatch(/[—–]/);
    expect(tt.openTradeBanner).toContain('{asset}');
    expect(all[lang].trades.openForDays).toContain('{n}');
  });

  it('textos do portugues como pedidos', () => {
    expect(pt.trade.openTradeBanner).toBe('Você tem uma operação aberta em {asset}.');
    expect(pt.trade.openTradeBannerCheck).toBe('Conferir com este gráfico');
    expect(pt.trade.closedIt).toBe('Já encerrei');
    expect(pt.trades.openForDays).toBe('Aberta há {n} dias, ainda está aberta?');
  });
});

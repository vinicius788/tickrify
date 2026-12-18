import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AnalysisResult from '@/components/dashboard/AnalysisResult';
import { readZoneScenarios } from '@/components/dashboard/PendingLevels';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { buildReadShareText, composerView, type ReadShareData } from '@/lib/share-card';
import en from '@/lib/i18n/en';
import pt from '@/lib/i18n/pt';
import es from '@/lib/i18n/es';
import fr from '@/lib/i18n/fr';
import de from '@/lib/i18n/de';
import ja from '@/lib/i18n/ja';
import type { AIAnalysisResponse, ZoneScenarios } from '@/lib/api';

vi.mock('@/hooks/useEconomicCalendar', () => ({ useEconomicCalendar: () => ({ events: [], loading: false, unreliable: false }) }));
vi.mock('@/hooks/useMarketContext', () => ({ useMarketContext: () => ({ data: undefined, isLoading: false }) }));
vi.mock('@/lib/setups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/setups')>()),
  useAlertOptions: () => ({ isLoading: false, isError: false, data: { available: false } }),
  useSetupForAnalysis: () => ({ data: { setup: null } }),
  useSetupAlerts: () => ({ data: { items: [] } }),
  useSetupActions: () => ({ follow: { mutate: vi.fn(), isPending: false }, setStatus: { mutate: vi.fn(), isPending: false } }),
  useAlertActions: () => ({ create: { mutate: vi.fn(), isPending: false }, cancel: { mutate: vi.fn(), isPending: false }, seen: { mutate: vi.fn() } }),
}));

afterEach(() => cleanup());

const ZONES: ZoneScenarios = {
  zones: [
    { low: 4320, high: 4330, side: 'below', what: 'Strong buying about 3 days ago', chart: 2 },
    { low: 4390, high: 4390, side: 'above', what: 'Sharp rejection yesterday', chart: 1 },
  ],
  nearest: { reaction: 'Slow arrival, long lower wick, close back above 4330', breakout: 'Fast drop and a full candle closing below 4320', plan: 'none' },
  needsHigherTimeframe: false,
};

function fixture(extra: Record<string, unknown>): AIAnalysisResponse {
  const prose = 'Price is mid range with no clear edge.';
  return {
    id: 'z1', status: 'completed', createdAt: '2026-12-18T10:00:00Z', updatedAt: '2026-12-18T10:00:00Z', recommendation: 'WAIT', bias: 'neutral', confidence: 40,
    fullResponse: {
      recommendation: 'WAIT', signalState: 'NO_TRADE', bias: 'neutral', confidence: 40, reasoning: prose, dataMode: 'real_data',
      analysis: { symbol: 'XAUUSD', timeframe: '5m', currentPrice: 4350, executiveSummary: prose, technicalAnalysis: prose, reasoning: prose },
      ...extra,
    } as unknown as AIAnalysisResponse['fullResponse'],
  };
}
const show = (d: AIAnalysisResponse) => render(<LanguageProvider><MemoryRouter><AnalysisResult analysisData={d} uploadedImage={null} /></MemoryRouter></LanguageProvider>);

describe('zonas fortes e cenarios', () => {
  it('mostra as zonas e os dois cenarios da mais proxima logo abaixo do topo', () => {
    show(fixture({ zoneScenarios: ZONES }));
    const card = screen.getByTestId('strong-zones');
    expect(screen.getAllByTestId('strong-zone')).toHaveLength(2);
    expect(card.textContent).toContain('Strong buying about 3 days ago');
    expect(screen.getByTestId('zone-reaction').textContent).toContain('long lower wick');
    expect(screen.getByTestId('zone-breakout').textContent).toContain(en.zones.plan.noneBreakout);
    expect(screen.queryByTestId('zone-needs-htf')).toBeNull();
    // O topo curto vem antes das zonas.
    const top = screen.getByTestId('quick-top');
    expect(top.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('analise antiga sem o campo abre normal e sem o card', () => {
    show(fixture({}));
    expect(screen.queryByTestId('strong-zones')).toBeNull();
    expect(screen.getByTestId('quick-top')).toBeTruthy();
  });

  it('print curto: so a linha pedindo o H4 ou o diario', () => {
    show(fixture({ zoneScenarios: { zones: [], nearest: null, needsHigherTimeframe: true } }));
    expect(screen.getByTestId('zone-needs-htf').textContent).toBe(en.zones.needsHtf);
    expect(screen.queryByTestId('zone-scenarios')).toBeNull();
  });

  it('campo estranho nao vira card', () => {
    expect(readZoneScenarios(null)).toBeNull();
    expect(readZoneScenarios({ zones: [{ low: 'x' }], needsHigherTimeframe: 'yes' })).toBeNull();
    expect(readZoneScenarios({ zones: ZONES.zones, nearest: { reaction: 1 } })?.nearest).toBeNull();
  });

  // Mesmas palavras do teste da vitrine (LandingPage.test.tsx), mais o japones.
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
    const text = JSON.stringify(all[lang].zones);
    for (const pattern of FORBIDDEN[lang]) expect(text).not.toMatch(pattern);
    expect(text).not.toMatch(/[—–]/);
  });

  it('acentos certos no portugues', () => {
    expect(pt.zones.side.above).toBe('acima do preço');
    expect(pt.zones.needsHtf).toContain('diário');
    expect(pt.zones.plan.behindBreakout).toContain('não entre');
  });

  it('compartilhar: o lado da zona, nunca o preco', () => {
    const data: ReadShareData = {
      symbol: 'XAUUSD', timeframe: '5m', scenario: 'NEUTRAL', action: 'WAIT', state: 'NO_TRADE', read: '', readIsEnglish: true,
      trendStrength: null, date: new Date('2026-12-18T10:00:00Z'), zone: 'below',
    };
    const view = composerView({ mode: 'read', trades: [], headline: '', showHeadline: false, showCode: false, hideAmount: true, referralCode: null, background: 'glow', dim: 0, read: data });
    expect(view.chips.map((c) => c.label)).toContain('Strong zone below price');
    expect(JSON.stringify(view)).not.toMatch(/4320|4330/);
    expect(buildReadShareText(data)).toContain('strong zone');
    expect(composerView({ mode: 'read', trades: [], headline: '', showHeadline: false, showCode: false, hideAmount: true, referralCode: null, background: 'glow', dim: 0, read: { ...data, zone: null } }).chips.map((c) => c.label)).not.toContain('Strong zone below price');
  });
});

import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeRecent, useHomeStats } from '@/components/dashboard/HomeOverview';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import type { AIAnalysisResponse, WatchSummary } from '@/lib/api';

const watch = (over: Partial<WatchSummary>): WatchSummary => ({
  direction: 'short', level: 3623.42, invalidation: 3626.41, validForCandles: 16, expiresAt: '2026-12-02T10:10:18Z',
  outcome: 'reached', afterReach: 'invalidation', alertAvailable: true, plan: { entry: 3623.42, stopLoss: 3627.72, takeProfit1: 3618.62, tp1R: 1.1 },
  zone: { low: 3623.42, high: 3626.41 }, breakout: false, trackOutcome: 'LOSS', ...over,
});
const row = (id: string, w: WatchSummary | null, signalState = 'WATCH'): AIAnalysisResponse => ({
  id, status: 'completed', recommendation: 'WAIT', signalState, symbol: 'XAUUSD', timeframe: '5m',
  createdAt: '2026-12-02T08:50:18Z', updatedAt: '2026-12-02T08:50:18Z', watch: w,
} as AIAnalysisResponse);

function Recent({ analyses }: { analyses: AIAnalysisResponse[] }) {
  const stats = useHomeStats(analyses, {});
  return <HomeRecent stats={stats} base="/dashboard" verdicts={{}} seeAllTo="/dashboard/journal" />;
}
const show = (analyses: AIAnalysisResponse[], language = 'en') => {
  window.localStorage.setItem('tickrify-language', language);
  return render(<MemoryRouter><LanguageProvider><Recent analyses={analyses} /></LanguageProvider></MemoryRouter>);
};

describe('Analises recentes: WATCH com a direcao do plano', () => {
  afterEach(cleanup);

  it('mostra a direcao e o resultado do rastreador no lugar de "Watch"', () => {
    show([row('a', watch({}))]);
    expect(screen.getByTestId('recent-watch-label').textContent).toBe('Sell on pullback');
    expect(document.body.textContent).toContain('Triggered and hit the stop');
    expect(document.body.textContent).not.toContain('Watch');
  });

  it('em portugues; sem niveis, so Aguardar', () => {
    show([row('a', watch({ direction: 'long', outcome: 'pending', afterReach: null, trackOutcome: null, expiresAt: '2099-01-01T00:00:00Z' })), row('b', watch({ plan: null, trackOutcome: 'NO_LEVELS' }))], 'pt');
    expect(screen.getAllByTestId('recent-watch-label').map((n) => n.textContent)).toEqual(['Compra no recuo', 'Aguardar']);
    expect(document.body.textContent).toContain('Esperando o preço');
    expect(document.body.textContent).not.toContain('Ativou');
  });
});

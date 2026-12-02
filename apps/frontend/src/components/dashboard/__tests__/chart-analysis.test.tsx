import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChartAnalysis, { parseChartQuery } from '@/components/dashboard/ChartAnalysis';
import { niceStep, priceDecimals } from '@/components/dashboard/CandleChart';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { getTranslations } from '@/lib/i18n';

const track = vi.fn();
vi.mock('@/lib/analytics', () => ({ track: (...a: unknown[]) => track(...a) }));
const api = { getChartCandles: vi.fn(), getChartPromo: vi.fn() };
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  useAPIClient: () => api,
}));

const candles = Array.from({ length: 120 }, (_, i) => [1_764_600_000_000 + i * 900_000, 90_000 + i, 90_050 + i, 89_950 + i, 90_010 + i] as [number, number, number, number, number]);

function renderPanel(onAnalyze = vi.fn()) {
  window.localStorage.setItem('tickrify-language', 'en');
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LanguageProvider>
        <ChartAnalysis onAnalyze={onAnalyze} />
      </LanguageProvider>
    </QueryClientProvider>,
  );
  return onAnalyze;
}

describe('analisar pelo grafico (02/12/2026)', () => {
  beforeEach(() => {
    api.getChartCandles.mockResolvedValue({ symbol: 'BTCUSDT', timeframe: '15m', candles });
    api.getChartPromo.mockResolvedValue({ active: true, left: 5, limit: 5, until: '2027-01-01T02:59:59.000Z' });
    // jsdom nao desenha: um contexto falso basta para a foto sair.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, { get: () => () => ({}) , set: () => true }) as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb: BlobCallback) { cb(new Blob(['png'], { type: 'image/png' })); });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    track.mockClear();
  });

  it('"btc 15m", "ETH/USDT 1h" e "sol" viram ativo e tempo; texto solto nao', () => {
    expect(parseChartQuery('btc 15m')).toEqual({ symbol: 'BTCUSDT', timeframe: '15m' });
    expect(parseChartQuery('ETH/USDT 1h')).toEqual({ symbol: 'ETHUSDT', timeframe: '1h' });
    expect(parseChartQuery('sol')).toEqual({ symbol: 'SOLUSDT', timeframe: null });
    expect(parseChartQuery('BTCUSD 4H')).toEqual({ symbol: 'BTCUSDT', timeframe: '4h' });
    expect(parseChartQuery('btc 2h')).toEqual({ symbol: 'BTCUSDT', timeframe: null });
    expect(parseChartQuery('compra ou vende?')).toBeNull();
    // Maiusculo e formato de corretora (02/12/2026: "BTC 15M" era recusado calado).
    expect(parseChartQuery('BTC 15M')).toEqual({ symbol: 'BTCUSDT', timeframe: '15m' });
    expect(parseChartQuery('btc m15')).toEqual({ symbol: 'BTCUSDT', timeframe: '15m' });
    expect(parseChartQuery('ETH H1')).toEqual({ symbol: 'ETHUSDT', timeframe: '1h' });
    expect(parseChartQuery('sol 5 min')).toEqual({ symbol: 'SOLUSDT', timeframe: '5m' });
    expect(parseChartQuery('btc 4 horas')).toEqual({ symbol: 'BTCUSDT', timeframe: '4h' });
  });

  it('eixo de precos com passo redondo e casas pela faixa de preco', () => {
    expect(niceStep(1000)).toBe(200);
    expect(niceStep(0.0042)).toBeCloseTo(0.001);
    expect(priceDecimals(90_000)).toBe(2);
    expect(priceDecimals(2.5)).toBe(4);
    expect(priceDecimals(0.00002)).toBe(8);
  });

  it('mostra o aviso de beta, os creditos e analisa a foto do grafico com ativo e tempo', async () => {
    const onAnalyze = renderPanel();
    const t = getTranslations('en').chartAnalysis;
    expect(screen.getByText(t.beta)).toBeTruthy();
    expect(screen.getByText(t.note)).toBeTruthy();
    expect(await screen.findByTestId('candle-chart')).toBeTruthy();
    expect(await screen.findByText(/5 free test analyses on the chart until/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t.analyze }));
    await waitFor(() => expect(onAnalyze).toHaveBeenCalledTimes(1));
    const arg = onAnalyze.mock.calls[0][0];
    expect(arg).toMatchObject({ symbol: 'BTCUSDT', timeframe: '15m' });
    expect(arg.file).toBeInstanceOf(File);
    expect(arg.file.type).toBe('image/png');
    expect(arg.previewUrl).toMatch(/^data:image\/png/);
    expect(track).toHaveBeenCalledWith('chart_analysis_started', { symbol: 'BTCUSDT', timeframe: '15m', credit: true });
  });

  it('caixa de texto troca o ativo e o tempo e busca as velas certas', async () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText('Asset and timeframe'), { target: { value: 'eth 1h' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    await waitFor(() => expect(api.getChartCandles).toHaveBeenCalledWith('ETHUSDT', '1h'));
    expect(track).toHaveBeenCalledWith('chart_opened', { symbol: 'ETHUSDT', timeframe: '1h' });
  });

  it('ativo fora de cripto: explica e o botao fica travado', async () => {
    api.getChartCandles.mockRejectedValue(Object.assign(new Error('x'), { code: 'chart_asset_unsupported' }));
    renderPanel();
    expect(await screen.findByText(getTranslations('en').chartAnalysis.cryptoOnly)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Analyze this chart' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('creditos usados: avisa que conta como qualquer analise', async () => {
    api.getChartPromo.mockResolvedValue({ active: true, left: 0, limit: 5, until: '2027-01-01T02:59:59.000Z' });
    renderPanel();
    expect(await screen.findByText(getTranslations('en').chartAnalysis.creditsUsed)).toBeTruthy();
  });

  it('textos nos 6 idiomas, sem travessao, com os marcadores', () => {
    for (const lang of ['pt', 'en', 'es', 'fr', 'de', 'ja'] as const) {
      const c = getTranslations(lang).chartAnalysis;
      for (const v of Object.values(c)) expect(String(v)).not.toMatch(/[—–]/);
      expect(c.credits).toContain('{left}');
      expect(c.credits).toContain('{date}');
    }
  });
});

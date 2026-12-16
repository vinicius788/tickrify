import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import MarketChatPage from '@/components/dashboard/MarketChat';
import { historyForModel, resetMarketChatWarm, type MarketTurn } from '@/lib/market-chat';

vi.mock('@clerk/clerk-react', () => ({ useAuth: () => ({ getToken: vi.fn().mockResolvedValue('tok') }) }));
const track = vi.fn();
vi.mock('@/lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/analytics')>()),
  track: (...args: unknown[]) => track(...args),
}));
const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

const show = (isSubscriber: boolean) =>
  render(
    <LanguageProvider>
      <MarketChatPage isSubscriber={isSubscriber} planLoading={false} paywall={() => <p data-testid="paywall">paywall</p>} />
    </LanguageProvider>,
  );

function sseResponse(events: object[]): Response {
  const bytes = new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
  return new Response(new ReadableStream({ start: (c) => (c.enqueue(bytes), c.close()) }), { status: 200 });
}

describe('Market chat', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetMarketChatWarm();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    track.mockClear();
    toast.mockClear();
  });

  it('aba aberta por assinante aquece as velas uma vez, sem esperar; quem nao assina nao aquece', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    show(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
    cleanup();
    show(true);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/market-chat\/warm$/);
    expect(screen.getByRole('textbox')).toBeTruthy();
    cleanup();
    show(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('quem nao assina ve o Paywall', () => {
    show(false);
    expect(screen.getByTestId('paywall')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('assinante: chip pergunta, texto chega por stream, card da avaliacao e eventos', async () => {
    const card = { ativo: 'SOLUSDT', tempo_grafico: '4h', preco: 140.5, atr: 2.1, tendencia: { direcao: 'baixa', preco_vs_mm200_pct: -3 }, niveis: [{ tipo: 'numero_redondo', preco: 140, dist_pct: -0.36, dist_atr: -0.24 }], faixa_do_dia: { maxima: 145, minima: 138, posicao_pct: 36 } };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      sseResponse([
        { type: 'tool', name: 'avaliacao', input: {}, result: card },
        { type: 'delta', text: 'SOL em baixa no 4h.' },
        { type: 'done', ms_first_token: 900, ms_total: 2000, tools_used: ['avaliacao'], symbol: 'SOLUSDT', timeframe: '4h' },
      ]),
    );
    show(true);
    fireEvent.click(screen.getByRole('button', { name: 'SOL on the 4h' }));
    await waitFor(() => expect(screen.getByText('SOL em baixa no 4h.')).toBeTruthy());
    expect(screen.getByTestId('market-card').textContent).toContain('Round number');
    const chatCall = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/api/market-chat'));
    expect(chatCall).toBeTruthy();
    const body = JSON.parse(String((chatCall?.[1] as RequestInit).body));
    expect(body).toEqual({ messages: [{ role: 'user', content: 'SOL on the 4h' }], lang: 'en' });
    expect(track).toHaveBeenCalledWith('market_chat_message_sent', { history: 1 });
    expect(track).toHaveBeenCalledWith('market_chat_answer_received', expect.objectContaining({ symbol: 'SOLUSDT', timeframe: '4h', tools_used: ['avaliacao'] }));
    expect(track.mock.calls.map((c) => c[0])).not.toContain('chat_message_sent');
    expect(JSON.parse(String(window.localStorage.getItem('tickrify-market-chat-v1'))).length).toBe(2);
  });

  it('saldo do menu: rele depois da resposta e depois do erro (Tick devolvido), nunca quando faltou Tick', async () => {
    const refreshed = vi.fn();
    window.addEventListener('tickrify:analysis-created', refreshed);
    try {
      // O aquecimento da aba tambem chama fetch: so o /api/market-chat segue a fila de respostas.
      const answers: Response[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
        String(url).endsWith('/warm') ? new Response('{}', { status: 202 }) : (answers.shift() as Response));
      answers.push(sseResponse([
        { type: 'delta', text: 'BTC lateral.' },
        { type: 'done', ms_first_token: 900, ms_total: 2000, tools_used: ['visao_geral'], symbol: 'BTCUSDT', timeframe: '1h' },
      ]));
      show(true);
      fireEvent.click(screen.getByRole('button', { name: 'How is BTC doing today?' }));
      await waitFor(() => expect(screen.getByText('BTC lateral.')).toBeTruthy());
      await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));

      answers.push(sseResponse([{ type: 'error', code: 'model_http_529' }]));
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'E o ETH?' } });
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
      await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(2));

      answers.push(new Response(JSON.stringify({ message: JSON.stringify({ code: 'INSUFFICIENT_TICKS' }) }), { status: 400 }));
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'E o SOL?' } });
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
      await waitFor(() => expect(toast).toHaveBeenCalled());
      expect(refreshed).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener('tickrify:analysis-created', refreshed);
    }
  });

  it('rotulo do nivel: fundo acima do preco e topo abaixo trocam de papel', async () => {
    const card = { ativo: 'BTCUSDT', tempo_grafico: '1h', preco: 100, atr: 1, tendencia: { direcao: 'lateral', preco_vs_mm200_pct: 0 }, niveis: [{ tipo: 'antigo_fundo', preco: 101, dist_pct: 1, dist_atr: 1 }, { tipo: 'antigo_topo', preco: 99, dist_pct: -1, dist_atr: -1 }], faixa_do_dia: null };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse([
      { type: 'tool', name: 'avaliacao', input: {}, result: card },
      { type: 'delta', text: 'ok' },
      { type: 'done', ms_first_token: 1, ms_total: 2, tools_used: ['avaliacao'], symbol: 'BTCUSDT', timeframe: '1h' },
    ]));
    show(true);
    fireEvent.click(screen.getByRole('button', { name: 'How is BTC doing today?' }));
    await waitFor(() => expect(screen.getByTestId('market-card')).toBeTruthy());
    const text = screen.getByTestId('market-card').textContent ?? '';
    expect(text).toContain('Old swing low (resistance)');
    expect(text).toContain('Old swing high (support)');
  });

  it('sem Ticks: mesmo aviso de hoje e a pergunta nao fica', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: JSON.stringify({ code: 'INSUFFICIENT_TICKS' }) }), { status: 400 }),
    );
    show(true);
    fireEvent.click(screen.getByRole('button', { name: 'How is BTC doing today?' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ticks used up' })));
    expect(screen.queryByText('How is BTC doing today?', { selector: 'p' })).toBeNull();
  });

  it('historico ao modelo: ate 10, sem falhas, comecando pelo usuario', () => {
    const turns: MarketTurn[] = Array.from({ length: 13 }, (_, i) => ({ id: String(i), role: i % 2 ? 'assistant' : 'user', content: `m${i}`, failed: i === 3 }));
    const h = historyForModel(turns);
    expect(h.length).toBeLessThanOrEqual(10);
    expect(h[0].role).toBe('user');
    expect(h.some((m) => m.content === 'm3')).toBe(false);
  });
});

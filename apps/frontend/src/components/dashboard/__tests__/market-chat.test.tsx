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

const seePlans = vi.fn();
const show = (isSubscriber: boolean) =>
  render(
    <LanguageProvider>
      <MarketChatPage isSubscriber={isSubscriber} planLoading={false} paywall={() => <p data-testid="paywall">paywall</p>} onSeePlans={seePlans} />
    </LanguageProvider>,
  );
const RESETS = '2026-12-18T00:00:00.000Z';
const free = (used: number, dailyUsed = 0) => ({ used, limit: 3, dailyUsed, daily: 1, resetsAt: RESETS });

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
    seePlans.mockClear();
  });

  it('aba aberta aquece as velas uma vez, sem esperar, para assinante e para quem nao assina', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    show(true);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/market-chat\/warm$/);
    expect(screen.getByRole('textbox')).toBeTruthy();
    cleanup();
    show(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    cleanup();
    resetMarketChatWarm();
    show(false);
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/api/market-chat/warm'))).toBe(true));
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/api/market-chat/free'))).toBe(true);
  });

  it('quem nao assina: "X de 3", depois "1 pergunta gratis hoje"; usada a do dia, "volte amanha", Ver planos, campo bloqueado e Paywall', async () => {
    const answers: Response[] = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith('/warm')) return new Response('{}', { status: 202 });
      if (u.endsWith('/free')) return new Response(JSON.stringify(free(1)), { status: 200 });
      return answers.shift() as Response;
    });
    show(false);
    await waitFor(() => expect(screen.getByTestId('market-free-count').textContent).toBe('1 of 3 free questions'));
    expect(screen.queryByTestId('paywall')).toBeNull();
    expect(screen.queryByText(/1 Tick per question/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'See plans' })).toBeNull();

    answers.push(sseResponse([
      { type: 'delta', text: 'BTC lateral.' },
      { type: 'done', ms_first_token: 900, ms_total: 2000, tools_used: ['visao_geral'], symbol: 'BTCUSDT', timeframe: '1h' },
      { type: 'free', ...free(2) },
    ]));
    fireEvent.click(screen.getByRole('button', { name: 'How is BTC doing today?' }));
    await waitFor(() => expect(screen.getByTestId('market-free-count').textContent).toBe('2 of 3 free questions'));
    expect(track).toHaveBeenCalledWith('market_chat_message_sent', { history: 1, free: true });
    expect(track).toHaveBeenCalledWith('market_chat_answer_received', expect.objectContaining({ free: true, symbol: 'BTCUSDT' }));

    // Falha: o contador nao anda e o texto nao fala de Tick.
    answers.push(sseResponse([{ type: 'error', code: 'model_timeout' }, { type: 'free', ...free(2) }]));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'E o ETH?' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('Could not answer right now. This question did not count toward your free ones.')).toBeTruthy());
    expect(screen.getByTestId('market-free-count').textContent).toBe('2 of 3 free questions');

    // 3a de boas-vindas: o chat continua aberto com a pergunta do dia.
    answers.push(sseResponse([
      { type: 'delta', text: 'ETH em alta.' },
      { type: 'done', ms_first_token: 900, ms_total: 2000, tools_used: ['visao_geral'], symbol: 'ETHUSDT', timeframe: '1h' },
      { type: 'free', ...free(3) },
    ]));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'E o ETH agora?' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('market-free-count').textContent).toBe('1 free question today'));
    expect(screen.queryByTestId('paywall')).toBeNull();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);

    // A do dia: "volte amanha", Ver planos e Paywall.
    answers.push(sseResponse([
      { type: 'delta', text: 'SOL parado.' },
      { type: 'done', ms_first_token: 900, ms_total: 2000, tools_used: ['visao_geral'], symbol: 'SOLUSDT', timeframe: '1h' },
      { type: 'free', ...free(3, 1) },
    ]));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'E o SOL?' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('paywall')).toBeTruthy());
    expect(screen.getByText('SOL parado.')).toBeTruthy();
    expect(screen.getByTestId('market-free-count').textContent).toBe('Come back tomorrow for 1 more free question');
    fireEvent.click(screen.getByRole('button', { name: 'See plans' }));
    expect(seePlans).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
    const asked = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/market-chat')).length;
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mais uma' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/market-chat')).length).toBe(asked);
  });

  it('402 do servidor (outra aba): a pergunta some, o contador e relido e o Paywall aparece', async () => {
    let state = free(3);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith('/free')) return new Response(JSON.stringify(state), { status: 200 });
      if (u.endsWith('/warm')) return new Response('{}', { status: 202 });
      state = free(3, 1);
      return new Response(JSON.stringify({ code: 'FREE_QUESTIONS_USED', ...state }), { status: 402 });
    });
    show(false);
    await waitFor(() => expect(screen.getByTestId('market-free-count').textContent).toBe('1 free question today'));
    fireEvent.click(screen.getByRole('button', { name: 'How is BTC doing today?' }));
    await waitFor(() => expect(screen.getByTestId('paywall')).toBeTruthy());
    expect(screen.queryByText('How is BTC doing today?', { selector: 'p' })).toBeNull();
    expect(screen.getByTestId('market-free-count').textContent).toBe('Come back tomorrow for 1 more free question');
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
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
    expect(track).toHaveBeenCalledWith('market_chat_message_sent', { history: 1, free: false });
    expect(track).toHaveBeenCalledWith('market_chat_answer_received', expect.objectContaining({ symbol: 'SOLUSDT', timeframe: '4h', tools_used: ['avaliacao'], free: false }));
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

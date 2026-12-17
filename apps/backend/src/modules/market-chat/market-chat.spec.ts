const mockCapture = jest.fn();
jest.mock('../../common/analytics/posthog', () => ({ captureServer: (...args: unknown[]) => mockCapture(...args) }));

import { ValidationPipe } from '@nestjs/common';
import { BinanceSpot, parseKlines } from './binance-spot';
import { MarketChatDto } from './market-chat.dto';
import { MarketChatController } from './market-chat.controller';
import { MarketChatService, runChat, type ChatEvent } from './market-chat.service';
import { MarketTools, guessFromText } from './market-tools';

const kline = (t: number) => [t, '1', '2', '0.5', '1.5', '10', t + 1, '0', 1, '0', '0', '0'];
const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

describe('BinanceSpot', () => {
  it('usa data-api.binance.vision, guarda 45 s e divide pedido igual em andamento', async () => {
    const urls: string[] = [];
    let now = 0;
    const f = jest.fn(async (url: string) => {
      urls.push(url);
      return okJson([kline(2), kline(1)]);
    });
    const spot = new BinanceSpot(f as unknown as typeof fetch, () => now);
    const [a] = await Promise.all([spot.bars('BTCUSDT', '1h'), spot.bars('BTCUSDT', '1h')]);
    expect(a.map((b) => b[0])).toEqual([1, 2]);
    expect(urls).toEqual(['https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=500']);
    now = 44_000;
    await spot.bars('BTCUSDT', '1h');
    expect(f).toHaveBeenCalledTimes(1);
    now = 46_000;
    await spot.bars('BTCUSDT', '1h');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('tenta de novo uma vez e depois desiste', async () => {
    const f = jest.fn().mockRejectedValueOnce(Object.assign(new Error('t'), { name: 'TimeoutError' })).mockResolvedValueOnce(okJson([kline(1)]));
    await expect(new BinanceSpot(f).bars('ETHUSDT', '4h')).resolves.toHaveLength(1);
    const bad = jest.fn().mockResolvedValue({ ok: false, status: 451 } as Response);
    await expect(new BinanceSpot(bad).bars('ETHUSDT', '4h')).rejects.toThrow('binance_http_451');
    expect(bad).toHaveBeenCalledTimes(2);
  });

  it('descarta linha quebrada', () => {
    expect(parseKlines([kline(1), ['x'], 'y'])).toHaveLength(1);
    expect(parseKlines({})).toEqual([]);
  });
});

describe('MarketTools.warm', () => {
  it('6 ativos em 1h e 1d, no maximo 3 pedidos ao mesmo tempo, falha ignorada', async () => {
    let live = 0;
    let peak = 0;
    const seen: string[] = [];
    const candles = {
      bars: jest.fn(async (s: string, tf: string) => {
        live++;
        peak = Math.max(peak, live);
        seen.push(`${s}:${tf}`);
        await new Promise((r) => setTimeout(r, 5));
        live--;
        if (s === 'DOGEUSDT' && tf === '1d') throw new Error('binance_timeout');
        return [];
      }),
    };
    const tools = new MarketTools(candles as unknown as BinanceSpot, async () => ({ eventos: [], fonte_instavel: false }));
    await expect(tools.warm()).resolves.toBe(11);
    expect(seen).toHaveLength(12);
    expect(new Set(seen.map((k) => k.split(':')[1]))).toEqual(new Set(['1h', '1d']));
    expect(peak).toBe(3);
  });
});

describe('guessFromText', () => {
  it('acha ativo e tempo grafico; sem tempo = 1h', () => {
    expect(guessFromText('Como está o BTC hoje?')).toEqual({ symbol: 'BTCUSDT', timeframe: '1h' });
    expect(guessFromText('Avaliação do SOL no 4h')).toEqual({ symbol: 'SOLUSDT', timeframe: '4h' });
    expect(guessFromText('ouro no H1')).toEqual({ symbol: null, timeframe: '1h' });
  });
});

/** Resposta SSE falsa da Anthropic. */
function sse(events: object[]): Response {
  const text = events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const bytes = new TextEncoder().encode(text);
  return { ok: true, status: 200, body: new ReadableStream({ start: (c) => (c.enqueue(bytes.slice(0, 37)), c.enqueue(bytes.slice(37)), c.close()) }) } as unknown as Response;
}

describe('runChat', () => {
  it('chama a ferramenta, devolve o resultado e transmite o texto', async () => {
    const bodies: any[] = [];
    const fetchImpl = jest.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      if (bodies.length === 1)
        return sse([
          { type: 'message_start', message: { usage: { input_tokens: 900 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu1', name: 'avaliacao', input: {} } },
          { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"ativo":"SOLUSDT",' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"tempo_grafico":"4h"}' } },
          { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } },
        ]);
      return sse([
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'SOL em alta no 4h' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
      ]);
    });
    const tools = { run: jest.fn(async () => ({ preco: 140.12 })), prefetch: jest.fn() };
    const out: ChatEvent[] = [];
    for await (const ev of runChat({ history: [{ role: 'user', content: 'Avaliação do SOL no 4h' }], lang: 'pt', tools, apiKey: 'k', fetchImpl: fetchImpl as unknown as typeof fetch })) out.push(ev);
    expect(tools.prefetch).toHaveBeenCalledWith('SOLUSDT', '4h');
    expect(tools.run).toHaveBeenCalledWith('avaliacao', { ativo: 'SOLUSDT', tempo_grafico: '4h' });
    expect(out.map((e) => e.type)).toEqual(['tool', 'delta', 'done']);
    expect(out[2]).toMatchObject({ tools_used: ['avaliacao'], symbol: 'SOLUSDT', timeframe: '4h' });
    expect(bodies[0]).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 400, stream: true, thinking: { type: 'disabled' } });
    expect(bodies[0].system).toContain('Brazilian Portuguese');
    expect(bodies[1].max_tokens).toBe(370);
    expect(bodies[1].messages[2].content[0]).toEqual({ type: 'tool_result', tool_use_id: 'tu1', content: '{"preco":140.12}' });
  });

  it('sem chave ou com erro do modelo termina em error (o controller devolve o Tick)', async () => {
    const tools = { run: jest.fn(), prefetch: jest.fn() };
    const run = async (apiKey: string, fetchImpl?: any) => {
      const out: ChatEvent[] = [];
      for await (const ev of runChat({ history: [{ role: 'user', content: 'oi' }], lang: 'en', tools, apiKey, fetchImpl })) out.push(ev);
      return out;
    };
    expect(await run('')).toEqual([{ type: 'error', code: 'model_unavailable' }]);
    expect(await run('k', async () => ({ ok: false, status: 529 }))).toEqual([{ type: 'error', code: 'model_http_529' }]);
  });

  it('log do erro traz status, tipo e mensagem da Anthropic, nunca a chave', async () => {
    const warn = jest.fn();
    const key = 'sk-ant-segredo-123';
    const body = JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'model: claude-haiku-5-5' } });
    const fetchImpl = async () => ({ ok: false, status: 404, text: async () => body }) as unknown as Response;
    const out: ChatEvent[] = [];
    for await (const ev of runChat({ history: [{ role: 'user', content: 'oi' }], lang: 'pt', tools: { run: jest.fn(), prefetch: jest.fn() }, apiKey: key, fetchImpl, logger: { warn, log: jest.fn() } })) out.push(ev);
    expect(out).toEqual([{ type: 'error', code: 'model_http_404' }]);
    expect(warn).toHaveBeenCalledWith('[market-chat] erro=model_http_404 volta=0 modelo=claude-haiku-5-5 tipo=not_found_error msg=model: claude-haiku-5-5');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(key);
  });
});

describe('MarketChatDto', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const check = (value: unknown) => pipe.transform(value, { type: 'body', metatype: MarketChatDto });

  it('aceita ate 10 mensagens e idioma do app', async () => {
    await expect(check({ messages: [{ role: 'user', content: 'Como está o BTC?' }], lang: 'pt' })).resolves.toBeInstanceOf(MarketChatDto);
  });

  it('recusa historico longo, idioma fora da lista, papel estranho e campo extra', async () => {
    const msgs = Array.from({ length: 11 }, () => ({ role: 'user', content: 'x' }));
    await expect(check({ messages: msgs, lang: 'pt' })).rejects.toThrow();
    await expect(check({ messages: [{ role: 'user', content: 'x' }], lang: 'it' })).rejects.toThrow();
    await expect(check({ messages: [{ role: 'system', content: 'x' }], lang: 'en' })).rejects.toThrow();
    await expect(check({ messages: [{ role: 'user', content: 'x', extra: 1 }], lang: 'en' })).rejects.toThrow();
    await expect(check({ messages: [{ role: 'user', content: 'x'.repeat(2001) }], lang: 'en' })).rejects.toThrow();
  });
});

/** Banco falso so com a tabela MarketChatFreeQuestion (as 4 consultas do servico). */
function fakeFreeDb() {
  const rows: Array<{ id: string; userId: string; answeredAt: Date | null; createdAt: Date }> = [];
  const sql = (strings: TemplateStringsArray) => strings.join('?');
  const db: Record<string, any> = {
    rows,
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
      const text = sql(strings);
      if (text.includes('"createdAt" >')) return [{ n: rows.filter((r) => r.userId === v[0] && (r.answeredAt || r.createdAt > v[1])).length }];
      return [{ n: rows.filter((r) => r.userId === v[0] && r.answeredAt).length }];
    }),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
      const text = sql(strings);
      if (text.startsWith('INSERT')) rows.push({ id: v[0], userId: v[1], answeredAt: null, createdAt: v[2] });
      else if (text.startsWith('UPDATE')) rows.filter((r) => r.id === v[1]).forEach((r) => (r.answeredAt = v[0]));
      else if (text.startsWith('DELETE')) rows.splice(rows.findIndex((r) => r.id === v[0]), 1);
      return 1;
    }),
    $executeRawUnsafe: jest.fn(async () => 0),
    // Como o pg_advisory_xact_lock: uma transacao por vez para a mesma pessoa.
    $transaction: jest.fn((fn: (tx: unknown) => unknown): Promise<unknown> => {
      const run = queue.then(() => fn(db));
      queue = run.catch(() => undefined);
      return run;
    }),
  };
  let queue: Promise<unknown> = Promise.resolve();
  return db;
}

function chatSetup(paid: boolean) {
  const db = fakeFreeDb();
  const ai = { hasPaidAccess: jest.fn(async () => paid) };
  const ticks = { debitTicks: jest.fn(async () => undefined), refundTicks: jest.fn(async () => undefined) };
  const service = new MarketChatService(db as any, ai as any, ticks as any, {} as any);
  const controller = new MarketChatController(service, db as any);
  const res = { chunks: [] as string[], status: jest.fn(), setHeader: jest.fn(), flushHeaders: jest.fn(), write: jest.fn(function (this: any, c: string) { res.chunks.push(c); }), end: jest.fn() };
  const replies: ChatEvent[][] = [];
  jest.spyOn(service, 'answer').mockImplementation(async function* () {
    for (const ev of replies.shift() ?? []) yield ev;
  });
  const ask = () => controller.ask({ id: 'u1', clerkUserId: 'clerk_1' }, { messages: [{ role: 'user', content: 'BTC?' }], lang: 'pt' }, res as any);
  const events = () => res.chunks.map((c) => JSON.parse(c.slice(5)) as { type: string; used?: number; limit?: number });
  return { db, ai, ticks, service, controller, res, replies, ask, events };
}

const DONE: ChatEvent = { type: 'done', ms_first_token: 10, ms_total: 20, tools_used: [], symbol: null, timeframe: null };

describe('Market chat: assinante x perguntas gratis', () => {
  beforeEach(() => mockCapture.mockClear());

  it('assinante continua pagando 1 Tick por pergunta e recebe o Tick de volta se falhar', async () => {
    const s = chatSetup(true);
    await s.service.onModuleInit();
    s.replies.push([DONE], [{ type: 'error', code: 'model_http_529' }]);
    await s.ask();
    await s.ask();
    expect(s.ticks.debitTicks).toHaveBeenCalledTimes(2);
    expect(s.ticks.debitTicks).toHaveBeenCalledWith('u1', 1, 'Market chat', { kind: 'market_chat' });
    expect(s.ticks.refundTicks).toHaveBeenCalledTimes(1);
    expect(s.db.rows).toHaveLength(0);
    expect(s.events().some((e) => e.type === 'free')).toBe(false);
  });

  it('quem nao assina usa 3 gratis sem debitar Tick; a 3a manda market_chat_free_limit_reached', async () => {
    const s = chatSetup(false);
    await s.service.onModuleInit();
    s.replies.push([DONE], [DONE], [DONE]);
    await s.ask();
    await s.ask();
    expect(mockCapture).not.toHaveBeenCalled();
    await s.ask();
    expect(s.ticks.debitTicks).not.toHaveBeenCalled();
    expect(s.events().filter((e) => e.type === 'free')).toEqual([
      { type: 'free', used: 1, limit: 3 },
      { type: 'free', used: 2, limit: 3 },
      { type: 'free', used: 3, limit: 3 },
    ]);
    expect(mockCapture).toHaveBeenCalledWith('clerk_1', 'market_chat_free_limit_reached', { limit: 3 });
    await expect(s.service.freeQuota('u1')).resolves.toEqual({ used: 3, limit: 3 });
  });

  it('falha do modelo ou da Binance nao gasta a cota gratis', async () => {
    const s = chatSetup(false);
    await s.service.onModuleInit();
    s.replies.push(
      [{ type: 'error', code: 'model_timeout' }],
      [{ type: 'tool', name: 'avaliacao', input: {}, result: { erro: 'dados_indisponiveis', detalhe: 'binance_timeout' } }, DONE],
      [],
    );
    await s.ask();
    await s.ask();
    await s.ask();
    expect(s.db.rows).toHaveLength(0);
    expect(s.events().filter((e) => e.type === 'free').map((e) => e.used)).toEqual([0, 0, 0]);
    await expect(s.service.freeQuota('u1')).resolves.toEqual({ used: 0, limit: 3 });
  });

  it('4a pergunta e recusada pelo servidor (402) antes do modelo, mesmo se a tela mandar', async () => {
    const s = chatSetup(false);
    await s.service.onModuleInit();
    s.replies.push([DONE], [DONE], [DONE], [DONE]);
    for (let i = 0; i < 3; i++) await s.ask();
    const calls = (s.service.answer as jest.Mock).mock.calls.length;
    await expect(s.ask()).rejects.toMatchObject({ status: 402, response: { code: 'FREE_QUESTIONS_USED', used: 3, limit: 3 } });
    expect((s.service.answer as jest.Mock).mock.calls.length).toBe(calls);
    expect(s.db.rows).toHaveLength(3);
    expect(s.ticks.debitTicks).not.toHaveBeenCalled();
  });

  it('pergunta gratis em voo conta no limite (duas abas ao mesmo tempo nao passam de 3)', async () => {
    const s = chatSetup(false);
    await s.service.onModuleInit();
    const charges = await Promise.all([1, 2, 3, 4].map(() => s.service.charge('u1').then((c) => c, (e) => e)));
    expect(charges.filter((c) => c?.kind === 'free')).toHaveLength(3);
    expect(charges.filter((c) => c?.status === 402)).toHaveLength(1);
  });
});

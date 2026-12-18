import { createHash } from 'crypto';
import { __setTwelveDataForTests } from '../market/twelve-data';
import { normalizeTimeframe } from '../market/candle-store';
import { AIAdapter, buildRealDataBlock, buildEventMapLines, classifyRawCurrentPrice, fitIndexPrice, logNewsGuardStatus } from './ai.adapter';
import { shiftCandles } from '../market/candles';
import { TIE_WAIT_MS } from '../../common/utils/entry-engine';
import { toAnalysisEvidence } from './analysis-data-coverage';
import { FallbackVisionModel, OpenAiVisionModel, type VisionModel } from './vision-model';

// A analise chama o modelo so pela interface do provedor; o fake fica no
// cliente da OpenAI para exercitar a implementacao real (mensagens, parse).
function withFakeOpenAi(adapter: AIAdapter, create: jest.Mock): void {
  (adapter as any).visionModel = new FallbackVisionModel(
    new OpenAiVisionModel({ chat: { completions: { create } } } as any),
    null,
  );
}

// v11: o plano do modelo e uma compra na zona 99-99,5 com invalidacao 98,8. Com
// `withRealCandles` ha um fundo real em 98,8 (a invalidacao encaixa) e o preco
// real 99,95 deixa a entrada a mercado valida (stop 98,55, alvo 101,5): o
// ENTER_NOW fica; sem velas reais valem os niveis do modelo (dataMode print).
const PLAN = {
  direction: 'long', triggerType: 'zone_reaction', zoneLow: 99, zoneHigh: 99.5, invalidation: 98.8,
  target1: 101.5, target2: 103, validForCandles: 16, trigger: 'Bullish close in the top third at 99-99.5',
};
const STEP = 1_800_000;
const CHECKLIST = 'C1 PASS: 4h up; C2 PASS: discount; C3 PASS: pullback; C4 PASS: buyers; C5 FAIL: retested; C6 PASS: 0.5 ATR; C7 PASS: room. 6/7';

function withRealCandles(adapter: AIAdapter): void {
  const a = adapter as any;
  // 30 velas de range 1 perto da zona, um fundo real em 98,8 e a vela que ainda se forma (ATR ~1).
  const bars = Array.from({ length: 30 }, (_, i) => [i * STEP, 100.4, 100.9, i === 10 ? 98.8 : 99.9, 100.4, 0]);
  bars.push([30 * STEP, 99.6, 100, 99.2, 99.95, 0], [31 * STEP, 99.95, 100, 99.9, 99.95, 0]);
  a.extractSymbol = jest.fn().mockResolvedValue({ symbol: 'BTCUSDT', timeframe: '30m', lastPrice: 100 });
  a.fetchCandles = jest.fn(async (_symbol: string, interval: string) => ({ candles: interval === '4h' ? null : bars, source: 'binance', denied: null }));
  a.buildCryptoEnrichment = jest.fn().mockResolvedValue(null);
  a.detectStaleChart = jest.fn().mockReturnValue(null);
  a.nowMs = () => 31 * STEP + 60_000;
}

const responseFor = (takeProfit1: number, extra: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
  model: 'gpt-5.6-luna',
  choices: [{
    finish_reason: 'stop',
    message: { content: JSON.stringify({
      is_financial_chart: true,
      signalState: 'ENTER_NOW',
      watchPlan: PLAN,
      recommendation: 'BUY',
      confidence: 70,
      analysis: {
        symbol: 'TEST', timeframe: '30m', currentPrice: 100,
        entry: 100, stopLoss: 95, takeProfit1, takeProfit2: 120, entryType: 'market',
        marketStructure: { bias: 'bullish' },
        trendStrength: 'moderate', factorsPresent: 6,
        structureValidation: CHECKLIST,
        ...extra,
      },
      ...top,
    }) },
  }],
});

describe('AIAdapter trade-plan integrity', () => {
  const oldNews = process.env.ENABLE_NEWS_GUARD;

  beforeEach(() => {
    // Sem simbolo lido: sem REAL DATA e sem a chamada extra de leitura do simbolo.
    jest.spyOn(AIAdapter.prototype as any, 'extractSymbol').mockResolvedValue(null);
    // Zonas e cenarios: chamada a parte (zone-scenarios.ts), fora das respostas em ordem destes testes.
    jest.spyOn(AIAdapter.prototype, 'readZones').mockResolvedValue(null);
    process.env.ENABLE_NEWS_GUARD = 'false';
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    if (oldNews === undefined) delete process.env.ENABLE_NEWS_GUARD;
    else process.env.ENABLE_NEWS_GUARD = oldNews;
  });

  it('rejects a BUY whose TP1 is below entry when every reader fails (error of the first), even when TP2 looks attractive', async () => {
    const adapter = new AIAdapter();
    const create = jest.fn().mockResolvedValue(responseFor(90));
    withFakeOpenAi(adapter, create);

    await expect(adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick'))
      .rejects.toMatchObject({ code: 'invalid_trade_plan', retriable: false });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('a reader with a broken plan is dropped and the other one decides (single reader)', async () => {
    const adapter = new AIAdapter();
    const create = jest.fn()
      .mockResolvedValueOnce(responseFor(90))
      .mockResolvedValueOnce(responseFor(110));
    withFakeOpenAi(adapter, create);
    withRealCandles(adapter);

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(create).toHaveBeenCalledTimes(2);
    expect(result.recommendation).toBe('BUY');
    expect(result.engineMeta?.provider).toBe('openai');
  });

  it('treats a BUY without a stop as a broken plan (both readers dropped, then fail)', async () => {
    const adapter = new AIAdapter();
    const create = jest.fn().mockResolvedValue(responseFor(110, { stopLoss: null }));
    withFakeOpenAi(adapter, create);

    await expect(adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick'))
      .rejects.toMatchObject({ code: 'invalid_trade_plan' });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('a reader with invalid JSON is dropped (no retry) and the other one decides', async () => {
    const adapter = new AIAdapter();
    const broken = { model: 'gpt-5.6-luna', choices: [{ finish_reason: 'stop', message: { content: 'not json' } }] };
    const create = jest.fn().mockResolvedValueOnce(broken).mockResolvedValueOnce(responseFor(110));
    withFakeOpenAi(adapter, create);
    withRealCandles(adapter);

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(create).toHaveBeenCalledTimes(2);
    expect(result.recommendation).toBe('BUY');
  });

  it('a reader that fails does not break the analysis: the other one decides and engineMeta records it', async () => {
    const adapter = new AIAdapter();
    const create = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error('socket hang up'), { status: 500 }))
      .mockResolvedValueOnce(responseFor(110));
    withFakeOpenAi(adapter, create);
    withRealCandles(adapter);
    // Sem o terceiro leitor, mesmo com ANTHROPIC_API_KEY no .env local.
    (adapter as any).secondaryModel = null;

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(create).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ recommendation: 'BUY', signalState: 'ENTER_NOW' });
    const { readers, vote } = result.engineMeta!;
    expect(readers!.map((r) => [r.label, r.status])).toEqual([['openai-1', 'failed'], ['openai-2', 'used']]);
    expect(readers![0].error).toContain('socket hang up');
    // Um leitor so (23/11/2026): vale a leitura dele; o agora so com vies forte junto.
    expect(vote).toMatchObject({ agreement: '1/1', strongRead: false, earlyMajority: false, decidedBy: 'single' });
  });

  it('25/11: a reader with NO_TRADE caps the result at WATCH, and prose and checklist come from the reader that matches the final decision', async () => {
    const adapter = new AIAdapter();
    const noTrade = responseFor(110, { technicalAnalysis: 'NO TRADE PROSE', structureValidation: 'C1 FAIL: x; C2 FAIL: y. 2/7' }, { signalState: 'NO_TRADE', recommendation: 'HOLD', watchPlan: null });
    const buy = responseFor(110, { technicalAnalysis: 'BUY PROSE' });
    withFakeOpenAi(adapter, jest.fn().mockResolvedValueOnce(noTrade).mockResolvedValueOnce(buy));
    withRealCandles(adapter);
    (adapter as any).secondaryModel = null;

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.signalState).not.toBe('ENTER_NOW');
    const shown = result.engineMeta!.displayReader;
    const text = JSON.stringify(result.analysis);
    if (result.signalState === 'NO_TRADE') {
      expect(shown).toBe('openai-1');
      expect(text).toContain('NO TRADE PROSE');
    } else {
      // WATCH de compra: nenhum leitor pediu WATCH, vale o da mesma direcao.
      expect(shown).toBe('openai-2');
      expect(text).toContain('BUY PROSE');
      expect(text).not.toContain('NO TRADE PROSE');
    }
  });

  // Decisao com 3 leitores (16/12/2026): os 2 primeiros (OpenAI) concordam em ENTER_NOW de compra e o terceiro
  // (segundo provedor, 100 ms depois) vota dentro do teto. Falhou ou passou do teto: decide com os 2, como antes.
  describe('decisao com 3 leitores', () => {
    const body = () => JSON.parse(responseFor(110).choices[0].message.content);
    // Venda coerente: niveis do secondaryAnswering, leitura e plano de venda, sem veto.
    const sell = () => {
      const b = body();
      return { ...b, recommendation: 'SELL', read: { direction: 'short', veto: null }, watchPlan: { ...b.watchPlan, direction: 'short', zoneLow: 100.5, zoneHigh: 101, invalidation: 101.2 },
        analysis: { ...b.analysis, entry: 100, stopLoss: 105, takeProfit1: 90, takeProfit2: 80, entryType: 'market' } };
    };
    const noTrade = () => JSON.parse(responseFor(110, {}, { signalState: 'NO_TRADE', recommendation: 'HOLD', watchPlan: null }).choices[0].message.content);
    const third = (answer: unknown) => ({
      provider: 'slow-second',
      complete: jest.fn(() => new Promise((resolve, reject) => setTimeout(() => (answer === 'fail' ? reject(new Error('down')) : resolve({
        provider: 'slow-second', model: 'slow', content: JSON.stringify(answer), finishReason: 'stop', refusal: '',
        respondedModel: 'slow', modelMs: 100,
        usage: { promptTokens: 1, cachedTokens: 0, completionTokens: 1, reasoningTokens: 0, totalTokens: 2 },
      })), 100).unref?.())),
    });
    const run = async (answer: unknown | null) => {
      const adapter = new AIAdapter();
      withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110)));
      withRealCandles(adapter);
      (adapter as any).secondaryModel = answer === null ? null : third(answer);
      return adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    };
    const seen = (r: Awaited<ReturnType<typeof run>>) => ({ recommendation: r.recommendation, signalState: r.signalState, confidence: r.confidence, analysis: r.analysis });

    it('3/3 igual: os 3 votam (used), leitura forte, earlyMajority so registra que os 2 primeiros concordaram', async () => {
      const result = await run(body());
      expect(result).toMatchObject({ recommendation: 'BUY', signalState: 'ENTER_NOW' });
      const { readers, vote } = result.engineMeta!;
      expect(readers!.map((r) => [r.label, r.status, r.direction])).toEqual([
        ['openai-1', 'used', 'long'], ['openai-2', 'used', 'long'], ['slow-second-1', 'used', 'long'],
      ]);
      expect(vote).toMatchObject({
        agreement: '3/3', strongRead: true, earlyMajority: true, decidedBy: 'majority',
        agreementFull: '3/3', dissent: null, diversity: 2, wouldDowngrade: false, fullRead: true,
      });
    });

    it('2/3 com o terceiro oposto: vale a maioria, sem regra nova de rebaixamento (mesmo resultado de so 2)', async () => {
      const result = await run(sell());
      const { readers, vote } = result.engineMeta!;
      expect(readers!.map((r) => [r.status, r.direction])).toEqual([['used', 'long'], ['used', 'long'], ['used', 'short']]);
      expect(vote).toMatchObject({
        agreement: '2/3', earlyMajority: true, decidedBy: 'majority',
        agreementFull: '2/3', wouldDowngrade: true, fullRead: true, dissent: { provider: 'slow-second', direction: 'short' },
      });
      expect(seen(result)).toEqual(seen(await run(null)));
      expect(result.signalState).toBe('ENTER_NOW');
    });

    it('2/3 com o terceiro em NO_TRADE: a regra de 25/11 que ja existe limita a WATCH (antes saia ENTER_NOW com os 2)', async () => {
      const twoOnly = await run(null);
      expect(twoOnly.signalState).toBe('ENTER_NOW');
      const result = await run(noTrade());
      expect(result.signalState).toBe('WATCH');
      const { readers, vote } = result.engineMeta!;
      expect(readers![2]).toMatchObject({ status: 'used', state: 'NO_TRADE', direction: 'neutral' });
      expect(vote).toMatchObject({ agreement: '2/3', earlyMajority: true, agreementFull: '2/3', wouldDowngrade: false, fullRead: true });
    });

    it('terceiro falha: decide com os 2 como antes e grava fullRead false', async () => {
      const result = await run('fail');
      const { readers, vote } = result.engineMeta!;
      expect(readers!.map((r) => r.status)).toEqual(['used', 'used', 'failed']);
      expect(vote).toMatchObject({ agreement: '2/2', earlyMajority: true, agreementFull: '2/2', dissent: null, fullRead: false });
      expect(seen(result)).toEqual(seen(await run(null)));
    });

    it('terceiro passa do teto (TIE_WAIT_MS): decide com os 2, ele fica ignorado e fullRead false', async () => {
      const adapter = new AIAdapter();
      withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110)));
      withRealCandles(adapter);
      (adapter as any).secondaryModel = { provider: 'slow-second', complete: jest.fn(() => new Promise(() => undefined)) };
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const pending = adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
        await jest.advanceTimersByTimeAsync(TIE_WAIT_MS + 1_000);
        const result = await pending;
        expect(result).toMatchObject({ recommendation: 'BUY', signalState: 'ENTER_NOW' });
        const { readers, vote } = result.engineMeta!;
        expect(readers!.map((r) => r.status)).toEqual(['used', 'used', 'ignored']);
        expect(vote).toMatchObject({ agreement: '2/2', earlyMajority: true, agreementFull: '2/2', fullRead: false });
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it('v11: entrada a mercado no preco real e stop pela invalidacao, nao os niveis do modelo', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110)));
    withRealCandles(adapter);
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result).toMatchObject({ recommendation: 'BUY', signalState: 'ENTER_NOW', watchPlan: PLAN, dataMode: 'real_data' });
    expect(result.analysis?.entryType).toBe('market');
    expect(result.analysis?.entry).toBeCloseTo(99.95, 1);
    expect(result.analysis?.stopLoss).toBeCloseTo(98.55, 1);
    expect(result.analysis?.takeProfit1).toBe(101.5);
    expect(result.analysis?.takeProfit2).toBe(103);
  });

  // Sem velas (modo print) vale o caminho antigo: a ordem limit do modelo nao e mais emitida.
  it('v11: ARMED do modelo vira WATCH com o plano em modo print (a ordem limit nao e mais emitida)', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, { entryType: 'limit' }, { signalState: 'ARMED' })));
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result).toMatchObject({ recommendation: 'WAIT', signalState: 'WATCH', watchPlan: PLAN, dataMode: 'print' });
    expect(result.validatorNotes).toEqual([{ from: 'ARMED', to: 'WATCH', reason: 'limit_order_retired' }]);
    expect(result.analysis?.entry).toBeNull();
  });

  // Com velas reais (23/11/2026) quem decide e o codigo: o ARMED do modelo conta so como WATCH
  // de partida; o plano da IA passa pelo validador antigo e, valido a mercado (preco real 99,95
  // dentro dos limites de risco e alvo), vira ENTER_NOW com os niveis do codigo, nao os do modelo.
  it('v11: com velas reais, o ARMED do modelo com plano valido a mercado vira ENTER_NOW pela conta do codigo', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, { entryType: 'limit' }, { signalState: 'ARMED' })));
    withRealCandles(adapter);
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result).toMatchObject({ recommendation: 'BUY', signalState: 'ENTER_NOW', watchPlan: PLAN, dataMode: 'real_data' });
    expect(result.validatorNotes).toEqual([{ from: 'WATCH', to: 'ENTER_NOW', reason: 'market_entry_valid' }]);
    expect(result.analysis?.entryType).toBe('market');
    expect(result.analysis?.entry).toBeCloseTo(99.95, 2);
    expect(result.analysis?.stopLoss).toBeCloseTo(98.5625, 3);
    expect(result.analysis?.takeProfit1).toBe(101.5);
  });

  it('v11: C3 em FAIL no checklist: NO_TRADE, cada degrau com o motivo (modo print)', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, { currentPrice: 99.3, entry: 99.3, structureValidation: CHECKLIST.replace('C3 PASS', 'C3 FAIL') })));
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result).toMatchObject({ recommendation: 'WAIT', signalState: 'NO_TRADE', dataMode: 'print' });
    expect(result.validatorNotes).toEqual([
      { from: 'ENTER_NOW', to: 'WATCH', reason: 'required_check_failed' },
      { from: 'WATCH', to: 'NO_TRADE', reason: 'setup_failed' },
    ]);
    expect(result.engineMeta?.validatorReasons).toEqual(['required_check_failed', 'setup_failed']);
  });

  // Com velas reais o checklist do modelo (C3) deixa de ser portao: o codigo escolhe a entrada pelas
  // velas. O plano da IA nao passa como ENTER_NOW, entao sobra o recuo calculado (nivel 98,8 = fundo real).
  it('v11: com velas reais, C3 em FAIL no checklist nao derruba: o codigo escolhe o recuo ate o fundo real', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, { structureValidation: CHECKLIST.replace('C3 PASS', 'C3 FAIL') })));
    withRealCandles(adapter);
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result).toMatchObject({ recommendation: 'WAIT', signalState: 'WATCH', dataMode: 'real_data' });
    expect(result.analysis?.entry).toBeNull();
    expect(result.watchLevels).toMatchObject({ entry: 98.8, tp1R: 1.5 });
    expect((result as any).entryPlan).toMatchObject({ kind: 'pullback', direction: 'long', level: 98.8 });
    expect((result as any).codeSummary).toMatchObject({ action: 'buy_pullback', waitReason: null });
  });

  it('v11: o REAL DATA grava as swings e a maturidade que o validador usou', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110)));
    withRealCandles(adapter);
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.groundingStats?.numbers?.swings).toContainEqual({ kind: 'low', price: 98.8 });
    expect(result.groundingStats?.numbers?.late).toEqual({ long: false, short: false });
  });

  it('v11: sem velas reais o ENTER_NOW dentro da zona fica com os niveis do modelo, dataMode print', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, { currentPrice: 99.3, entry: 99.3 })));
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result).toMatchObject({ recommendation: 'BUY', signalState: 'ENTER_NOW', watchPlan: PLAN, dataMode: 'print' });
    expect(result.engineMeta?.validatorReasons).toEqual([]);
    expect(result.analysis?.entry).toBe(99.3);
    expect(result.analysis?.stopLoss).toBe(95);
  });

  it('v11: WATCH do modelo com a entrada a mercado valida e todas as condicoes vira ENTER_NOW', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, {}, { signalState: 'WATCH', recommendation: 'HOLD' })));
    withRealCandles(adapter);
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result).toMatchObject({ recommendation: 'BUY', signalState: 'ENTER_NOW' });
    expect(result.analysis?.entryType).toBe('market');
    expect(result.validatorNotes).toEqual([{ from: 'WATCH', to: 'ENTER_NOW', reason: 'market_entry_valid' }]);
    expect(result.engineMeta?.validatorAction).toBe('promoted');
  });

  // Antes: alvo do modelo a menos de 1R das duas entradas = WATCH sem niveis. Agora o codigo nao
  // depende do alvo do modelo: com velas reais ele propoe o proprio recuo (stop pela margem, alvo a
  // 1,5R), entao o WATCH sai COM niveis calculados pelo codigo.
  it('v11: alvo do modelo a menos de 1R: o codigo calcula o proprio recuo e o WATCH sai com niveis', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, {}, { watchPlan: { ...PLAN, target1: 100.3, target2: null } })));
    withRealCandles(adapter);
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result).toMatchObject({ recommendation: 'WAIT', signalState: 'WATCH' });
    expect(result.watchLevels).toMatchObject({ entry: 98.8, stopLoss: 98.325, takeProfit1: 99.5125, tp1R: 1.5 });
    expect(result.watchPlan?.target1).toBeCloseTo(99.5125, 4);
    expect(result.confidence).toBeLessThanOrEqual(49);
  });

  it('watchPlan do modelo: ordem de grandeza corrigida e validade dentro de 6 a 24 velas', async () => {
    const adapter = new AIAdapter();
    const scaled = { ...PLAN, zoneLow: 9900, zoneHigh: 9950, invalidation: 9880, target1: 10150, target2: 10300, validForCandles: 40 };
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, { symbol: 'USDJPY', currentPrice: 15530.6, entry: 15530.4, stopLoss: 15528.6, takeProfit1: 15531.6, takeProfit2: 15533.4 }, {
      signalState: 'WATCH', recommendation: 'HOLD', watchPlan: { ...scaled, zoneLow: 15529, zoneHigh: 15529.5, invalidation: 15528.8, target1: 15531.5, target2: 15533 },
    })));
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.signalState).toBe('WATCH');
    expect(result.watchPlan?.zoneLow).toBeCloseTo(155.29);
    expect(result.watchPlan?.target2).toBeCloseTo(155.33);
    expect(result.watchPlan?.validForCandles).toBe(24);
  });

  it.each(['HOLD', 'BUY', 'BROKEN_BUY'])('rejects a non-chart %s before confidence floors or plan retries', async (kind) => {
    const response = responseFor(kind === 'BROKEN_BUY' ? 90 : 110);
    const body = JSON.parse(response.choices[0].message.content);
    body.is_financial_chart = false;
    body.confidence = 0;
    if (kind === 'HOLD') {
      body.recommendation = 'HOLD';
      for (const key of ['entry', 'stopLoss', 'takeProfit1', 'takeProfit2']) body.analysis[key] = null;
    }
    response.choices[0].message.content = JSON.stringify(body);
    const adapter = new AIAdapter();
    const create = jest.fn().mockResolvedValue(response);
    withFakeOpenAi(adapter, create);
    await expect(adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick'))
      .rejects.toMatchObject({ code: 'non_chart_image', retriable: false });
    expect(create).toHaveBeenCalledTimes(2); // um por leitor; os dois recusam o nao-grafico
  });

  it.each([true, undefined, null, 'false'])('preserves only a boolean chart classification: %s', async (value) => {
    const response = responseFor(110);
    const body = JSON.parse(response.choices[0].message.content);
    if (value === undefined) delete body.is_financial_chart;
    else body.is_financial_chart = value;
    response.choices[0].message.content = JSON.stringify(body);
    const adapter = new AIAdapter();
    const create = jest.fn().mockResolvedValue(response);
    withFakeOpenAi(adapter, create);
    withRealCandles(adapter);
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(create).toHaveBeenCalledTimes(2); // dois leitores do mesmo provedor
    expect(result.recommendation).toBe('BUY');
    if (value === true) expect(result.rawResponse).toHaveProperty('is_financial_chart', true);
    else expect(result.rawResponse).not.toHaveProperty('is_financial_chart');
  });

  it('preserves a coherent BUY plan', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110)));
    withRealCandles(adapter);

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.recommendation).toBe('BUY');
    expect(result.analysis?.riskRewardTp1).toBeCloseTo(1.1, 1);
    expect(result.analysis?.riskRewardTp2).toBeCloseTo(2.2, 1);
    expect(result.engineMeta?.validatorAction).toBe('none');
    expect(result.engineMeta?.modelMs).toBeGreaterThanOrEqual(0);
  });

  it('zonas e cenarios: so texto novo, a decisao e o que o worker grava ficam iguais', async () => {
    const run = async (zones: unknown) => {
      const adapter = new AIAdapter();
      (AIAdapter.prototype.readZones as jest.Mock).mockResolvedValue(zones);
      const create = jest.fn().mockResolvedValue(responseFor(110));
      withFakeOpenAi(adapter, create);
      withRealCandles(adapter);
      const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
      return { result, calls: create.mock.calls.length };
    };
    const read = {
      charts: [{ chart: 1, top: 102, bottom: 98, spanDays: 1 }],
      lastPrice: 100,
      zones: [{ chart: 1, low: 99, high: 99.4, position: 'below', what: 'strong buying 3 days ago', reaction: 'long lower wick and a close back above', breakout: 'full candle closing below' }, { chart: 1, low: 90, high: 91, position: 'below', what: 'out of view', reaction: 'x', breakout: 'y' }],
    };
    const without = await run(null);
    const withZones = await run({ raw: read, ms: 10, costUsd: 0.001, model: 'claude-haiku-5-5' });
    const strip = (r: any) => {
      const { zoneScenarios: _z, observation: _o, engineMeta, rawResponse, ...rest } = r;
      const { zoneScenarios: _rz, ...raw } = rawResponse;
      const { modelMs: _m, parseMs: _p, validationMs: _v, groundingMs: _g, readers, ...meta } = engineMeta;
      return { ...rest, raw, meta, readers: readers.map(({ ms: _ms, ...x }: any) => x) };
    };
    expect(strip(withZones.result)).toEqual(strip(without.result));
    expect(withZones.calls).toBe(without.calls);
    expect(without.result.zoneScenarios).toBeUndefined();
    expect(withZones.result.zoneScenarios).toEqual({
      zones: [{ low: 99, high: 99.4, side: 'below', what: 'strong buying 3 days ago', chart: 1 }],
      nearest: { reaction: 'long lower wick and a close back above', breakout: 'full candle closing below', plan: 'behind' },
      needsHigherTimeframe: true,
    });
    expect((withZones.result.rawResponse as any).zoneScenarios).toEqual(withZones.result.zoneScenarios);
  });

  it('keeps a BUY whose stop sits before the invalidation level and only flags it (measure-only rule)', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, { invalidationLevel: 94 })));
    withRealCandles(adapter);

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.recommendation).toBe('BUY');
    expect(result.engineMeta).toMatchObject({
      validatorAction: 'none',
      validatorReasons: [],
      validatorFlags: ['stop_inside_invalidation'],
    });
  });

  // Resposta real do luna (19/10/2026): 6 ✅ listados com "factorsPresent: 5".
  it('recalcula o total do checklist pela lista', async () => {
    const adapter = new AIAdapter();
    const checklist = '✅ HTF bias: bearish. ✅ Zone: premium. ✅ OB: 113800. ✅ Liquidity: swept. ' +
      '✅ BOS: confirmed. ✅ R:R: 2.3. ❌ MTF: one chart only. → 5/7 → SELL limit.';
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue({
      model: 'gpt-5.6-luna',
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
        is_financial_chart: true,
        recommendation: 'SELL',
        confidence: 70,
        analysis: {
          symbol: 'TEST', timeframe: '4h', currentPrice: 100,
          entry: 100, stopLoss: 105, takeProfit1: 90, takeProfit2: 80,
          stopLossPercent: 5, takeProfit1Percent: 5, takeProfit2Percent: 20,
          marketStructure: { bias: 'bearish' }, trendStrength: 'moderate',
          factorsPresent: 5, confluenceScore: 71.43, structureValidation: checklist,
          entryType: 'stop',
        },
      }) } }],
    }));

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.analysis).toMatchObject({ factorsPresent: 6, confluenceScore: 85.71 });
  });

  it('turns a BUY with an absurd target (extra digit) into NO_TRADE, without levels (modo print)', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, { takeProfit2: 1200 })));

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.recommendation).toBe('WAIT');
    expect(result.signalState).toBe('NO_TRADE');
    expect(result.confidence).toBeLessThanOrEqual(49);
    expect(result.analysis?.takeProfit2).toBeNull();
    expect(result.engineMeta).toMatchObject({
      validatorAction: 'downgraded',
      validatorReasons: ['implausible_price'],
    });
  });

  // Com velas reais os niveis da IA (analysis.*) nao entram: o alvo absurdo do modelo e descartado e
  // o ENTER_NOW sai com os niveis do plano e do codigo.
  it('com velas reais o alvo absurdo da IA nao chega ao resultado: os niveis sao do codigo', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110, { takeProfit2: 1200 })));
    withRealCandles(adapter);

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result).toMatchObject({ recommendation: 'BUY', signalState: 'ENTER_NOW', dataMode: 'real_data' });
    expect(result.analysis?.takeProfit2).toBe(103);
    expect(result.analysis?.takeProfit1).toBe(101.5);
  });

  it('sends fixed instructions first, then the variable blocks, then the image (same messages as before)', async () => {
    const adapter = new AIAdapter();
    const create = jest.fn().mockResolvedValue(responseFor(110));
    withFakeOpenAi(adapter, create);

    await adapter.analyzeImage('data:image/png;base64,AA==', 'FIXED PROMPT', 'quick', [], {
      timeframes: [], sessions: [], instruments: [], setups: [], direction: 'both', minRiskReward: 2,
    } as any);
    const body = create.mock.calls[0][0];
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toMatch(/^FIXED PROMPT\n\n## TRADER STRATEGY PROFILE/);
    expect(body.messages[1].role).toBe('user');
    expect(body.messages[1].content[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,AA==', detail: 'high' },
    });
    expect(body.response_format.json_schema).toMatchObject({ name: 'trading_analysis', strict: true });
  });

  it('reports the model that actually answered and no grounding when it is off', async () => {
    const adapter = new AIAdapter();
    adapter.groundingEnabled = false;
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110)));

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.respondedModel).toBe('gpt-5.6-luna');
    expect(result.groundingStats).toBeNull();
  });
});

// D3 (19/10/2026): caracterizacao do currentPrice no parser do adapter. Nao muda regra.
describe('AIAdapter currentPrice no parser (caracterizacao)', () => {
  const saved = { news: process.env.ENABLE_NEWS_GUARD };
  beforeEach(() => {
    // Sem simbolo lido: sem REAL DATA e sem a chamada extra de leitura do simbolo.
    jest.spyOn(AIAdapter.prototype as any, 'extractSymbol').mockResolvedValue(null);
    // Zonas e cenarios: chamada a parte (zone-scenarios.ts), fora das respostas em ordem destes testes.
    jest.spyOn(AIAdapter.prototype, 'readZones').mockResolvedValue(null);
    process.env.ENABLE_NEWS_GUARD = 'false';
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    if (saved.news === undefined) delete process.env.ENABLE_NEWS_GUARD;
    else process.env.ENABLE_NEWS_GUARD = saved.news;
  });

  const reply = (recommendation: string, analysis: Record<string, unknown>) => ({
    model: 'gpt-5.6-luna',
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
      is_financial_chart: true, recommendation, confidence: 50,
      analysis: { symbol: 'TEST', timeframe: '30m', marketStructure: { bias: 'neutral' }, ...analysis },
    }) } }],
  });

  it.each([
    ['0', 0],
    ['null', null],
    ['ausente', undefined],
    ['string vazia', ''],
    ['texto nao numerico', 'abc'],
  ] as const)('preco %s: o adapter entrega 0 e a analise WAIT segue sem erro', async (_name, price) => {
    const adapter = new AIAdapter();
    const analysis: Record<string, unknown> = {};
    if (price !== undefined) analysis.currentPrice = price;
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(reply('HOLD', analysis)));
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.recommendation).toBe('WAIT');
    expect(result.analysis?.currentPrice).toBe(0);
    expect((result.rawResponse as any).analysis.currentPrice).toBe(0);
  });

  it('preco numerico em texto ("123.5") e convertido, sem virar 0', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(reply('HOLD', { currentPrice: '123.5' })));
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.analysis?.currentPrice).toBe(123.5);
  });

  // Rastreabilidade (19/10/2026): so um log com a forma do valor bruto; o resultado e o mesmo.
  it.each([
    ['0', 0, 'model_zero'],
    ['negativo', -5, 'model_negative'],
    ['null', null, 'null'],
    ['ausente', undefined, 'missing'],
    ['string vazia', '', 'non_numeric'],
    ['texto nao numerico', 'abc', 'non_numeric'],
    ['texto "0"', '0', 'model_zero'],
  ] as const)('preco %s: registra a origem do 0 no log, sem mudar o resultado', async (_name, price, issue) => {
    const adapter = new AIAdapter();
    const warn = jest.spyOn((adapter as any).logger, 'warn').mockImplementation(() => undefined);
    const analysis: Record<string, unknown> = {};
    if (price !== undefined) analysis.currentPrice = price;
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(reply('HOLD', analysis)));
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    const priceLogs = warn.mock.calls.map(([m]) => String(m)).filter((m) => m.startsWith('[price]'));
    // uma vez por leitor (2 leituras do provedor ativo)
    expect(priceLogs).toEqual(Array(2).fill(`[price] currentPrice do modelo sem preco util: ${issue}`));
    expect(result.recommendation).toBe('WAIT');
    expect(result.analysis?.currentPrice).toBe(price === -5 ? -5 : 0);
  });

  it.each([['positivo', 101.25], ['texto numerico', '123.5']] as const)(
    'preco %s: nenhum log de preco',
    async (_name, price) => {
      const adapter = new AIAdapter();
      const warn = jest.spyOn((adapter as any).logger, 'warn').mockImplementation(() => undefined);
      withFakeOpenAi(adapter, jest.fn().mockResolvedValue(reply('HOLD', { currentPrice: price })));
      await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
      expect(warn.mock.calls.map(([m]) => String(m)).filter((m) => m.startsWith('[price]'))).toEqual([]);
    },
  );

  it('classifyRawCurrentPrice so classifica o que o valor bruto sustenta', () => {
    expect(classifyRawCurrentPrice(0)).toBe('model_zero');
    expect(classifyRawCurrentPrice(-1)).toBe('model_negative');
    expect(classifyRawCurrentPrice(undefined)).toBe('missing');
    expect(classifyRawCurrentPrice(null)).toBe('null');
    expect(classifyRawCurrentPrice('')).toBe('non_numeric');
    expect(classifyRawCurrentPrice('  ')).toBe('non_numeric');
    expect(classifyRawCurrentPrice('abc')).toBe('non_numeric');
    expect(classifyRawCurrentPrice(true)).toBe('non_numeric');
    expect(classifyRawCurrentPrice({})).toBe('non_numeric');
    expect(classifyRawCurrentPrice(Number.NaN)).toBe('non_numeric');
    expect(classifyRawCurrentPrice(42)).toBeNull();
    expect(classifyRawCurrentPrice('42')).toBeNull();
  });

  it('BUY coerente com preco 0 nao falha no adapter (sem preco, a faixa plausivel nao e checada)', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(reply('BUY', {
      currentPrice: 0, entry: 100, stopLoss: 95, takeProfit1: 110, takeProfit2: 120,
      trendStrength: 'strong', factorsPresent: 6,
    })));
    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(result.engineMeta?.validatorReasons).not.toContain('implausible_price');
    expect(result.analysis?.currentPrice).toBe(0);
  });
});

describe('AIAdapter provider comparison (AI_COMPARE_PROVIDERS)', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    // Sem simbolo lido: sem REAL DATA e sem a chamada extra de leitura do simbolo.
    jest.spyOn(AIAdapter.prototype as any, 'extractSymbol').mockResolvedValue(null);
    // Zonas e cenarios: chamada a parte (zone-scenarios.ts), fora das respostas em ordem destes testes.
    jest.spyOn(AIAdapter.prototype, 'readZones').mockResolvedValue(null);
    process.env.ENABLE_NEWS_GUARD = 'false';
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...saved };
  });

  // O segundo provedor e o terceiro leitor: responde SELL com niveis de venda coerentes. Atrasa 30 ms
  // para o primeiro leitor OpenAI terminar antes (o 2o abre o empate e a analise espera o 3o).
  function secondaryAnswering(recommendation: string): VisionModel {
    const body = JSON.parse(responseFor(110).choices[0].message.content);
    const sell = { entry: 100, stopLoss: 105, takeProfit1: 90, takeProfit2: 80, entryType: 'market' };
    return {
      provider: 'fake-second',
      complete: jest.fn(async () => {
        await new Promise((r) => setTimeout(r, 30));
        return {
          provider: 'fake-second', model: 'fake-model',
          content: JSON.stringify({ ...body, recommendation, analysis: { ...body.analysis, ...sell }, read: { direction: 'short', veto: 'conflicting_signals' } }),
          finishReason: 'stop', refusal: '', respondedModel: 'fake-model', modelMs: 5,
          usage: { promptTokens: 10, cachedTokens: 0, completionTokens: 20, reasoningTokens: 0, totalTokens: 30 },
        };
      }),
    };
  }

  // O 2o leitor OpenAI chega depois do secundario (150 ms): os dois primeiros (OpenAI-1 e o secundario)
  // discordam, o terceiro desempata e o resultado e o do provedor ativo.
  function slowSecondOpenAi(): jest.Mock {
    return jest.fn()
      .mockResolvedValueOnce(responseFor(110))
      .mockImplementationOnce(() => new Promise((r) => setTimeout(() => r(responseFor(110)), 150)));
  }

  it('the second provider is the third reader on every analysis; the comparison reuses its read and is recorded only with the flag AND the caller', async () => {
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, slowSecondOpenAi());
    withRealCandles(adapter);
    const second = secondaryAnswering('SELL');
    (adapter as any).secondaryModel = second;

    process.env.AI_COMPARE_PROVIDERS = 'false';
    const off = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick', [], null, { compareProviders: true });
    expect(off.providerComparison).toBeUndefined();

    process.env.AI_COMPARE_PROVIDERS = 'true';
    withFakeOpenAi(adapter, slowSecondOpenAi());
    const demo = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick');
    expect(demo.providerComparison).toBeUndefined();
    // Sem chamada extra: o secundario foi chamado UMA vez por analise (como leitor), nunca a mais.
    expect(second.complete).toHaveBeenCalledTimes(2);

    withFakeOpenAi(adapter, slowSecondOpenAi());
    const on = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick', [], null, { compareProviders: true });
    expect(second.complete).toHaveBeenCalledTimes(3);
    // O usuario ve so o ativo: 2 leituras de compra contra 1 veto do secundario.
    expect(on.recommendation).toBe('BUY');
    expect(on.engineMeta?.vote).toMatchObject({ agreement: '2/3', decidedBy: 'majority' });
    const comparison = await on.providerComparison;
    expect(comparison).toMatchObject({
      agree: false,
      primary: { provider: 'openai', recommendation: 'BUY', entry: 100 },
      secondary: { provider: 'fake-second', recommendation: 'SELL', modelMs: 5, error: null },
    });
  });

  // Mudou de proposito: o secundario que falha e leitor descartado, nao ha segunda chamada para
  // registrar o erro; a falha fica em engineMeta.readers e a comparacao nao e gravada.
  it('a failing second provider is a dropped reader: analysis intact, failure in engineMeta.readers and in the comparison', async () => {
    process.env.AI_COMPARE_PROVIDERS = 'true';
    const adapter = new AIAdapter();
    withFakeOpenAi(adapter, jest.fn().mockResolvedValue(responseFor(110)));
    withRealCandles(adapter);
    (adapter as any).secondaryModel = { provider: 'x', complete: jest.fn().mockRejectedValue(new Error('down')) };

    const result = await adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'quick', [], null, { compareProviders: true });
    expect(result.recommendation).toBe('BUY');
    await expect(result.providerComparison).resolves.toMatchObject({ secondary: { error: 'down' }, agree: null });
    const failed = result.engineMeta!.readers!.find((r) => r.provider === 'x');
    expect(failed).toMatchObject({ status: 'failed', error: 'down' });
  });
});

// Candles deterministicos (130 de 1h). Com volume, um pico no candle 125.
function fixedCandles(withVolume: boolean): number[][] {
  const out: number[][] = [];
  let p = 2650;
  for (let i = 0; i < 130; i++) {
    const o = p;
    const c = o + Math.sin(i / 5) * 4 + (i % 7) - 3;
    const h = Math.max(o, c) + 1.5 + (i % 3);
    const l = Math.min(o, c) - 1.2 - (i % 4) * 0.5;
    out.push([1_790_000_000_000 + i * 3_600_000, o, h, l, c, withVolume ? 100 + ((i * 37) % 90) + (i === 125 ? 600 : 0) : 0]);
    p = c;
  }
  return out;
}

describe('buildRealDataBlock', () => {
  // Impressao digital do texto que vai ao prompt, tirada ANTES de a funcao
  // passar a devolver os numeros (12/10/2026). O backtest-runner usa este mesmo
  // texto: se mudar, o prompt de producao mudou junto. Mudanca de proposito
  // atualiza o hash aqui no mesmo commit.
  it('changes only the documented volume labels against the frozen text oracle', () => {
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const vol = buildRealDataBlock('XAUUSD', '1h', fixedCandles(true))!;
    const noVol = buildRealDataBlock('EURUSD', '1h', fixedCandles(false))!;
    // Rotulos documentados: volume (19/10) e o cabecalho REAL DATA do v10 (26/10).
    const legacyHeader = (b: string) => b.replace(
      '# REAL DATA (ground truth from the exchange feed; trust these numbers over pixel-reading)',
      '# REAL MARKET DATA (ground truth from the exchange feed — trust these numbers over pixel-reading)',
    );
    const legacyLabels = legacyHeader(vol.block)
      .replace('- Volume is supplied by the feed; its unit/venue must be known before interpreting participation. It is expressed as a multiple of the 20-candle average.', '- Volume is REAL (exchange feed), expressed as a multiple of the 20-candle average.')
      .replace('POC proxy (highest bin under the uniform-range approximation, not measured trades at price)', 'POC (most traded price, a magnet)');
    expect(legacyLabels).toHaveLength(2437);
    expect(sha(legacyLabels)).toBe('11911f57b3850ab02308978d3ff1590e5334e44baf5773e9633b02594ccc7b13');
    expect(legacyHeader(noVol.block)).toHaveLength(2061);
    expect(sha(legacyHeader(noVol.block))).toBe('9185ee81d30b5d0973e1fb167e1bb18e8b2184e19af9d165e68f81282568d21c');
  });

  it('returns the same numbers the text shows', () => {
    const { block, numbers } = buildRealDataBlock('XAUUSD', '1h', fixedCandles(true))!;
    const fmt = (n: number) => String(Number(n.toPrecision(6)));
    expect(numbers.candles).toBe(120);
    expect(block).toContain(`current price (last close): ${fmt(numbers.lastClose!)}`);
    expect(block).toContain(`Average candle range (ATR14): ${fmt(numbers.atr14!)}`);
    expect(block).toContain(`Momentum (RSI14): ${Math.round(numbers.rsi14!)}`);
    expect(block).toContain(`Price sits at ${Math.round(numbers.rangePosPct!)}% of the visible range`);
    expect(block).toContain(`Recent swing highs: ${numbers.swingHighs.map(fmt).join(', ')}`);
    expect(block).toContain(`Recent swing lows: ${numbers.swingLows.map(fmt).join(', ')}`);
    expect(numbers.volumeProfile).not.toBeNull();
    expect(numbers.relVolumeLast).not.toBeNull();

    const fx = buildRealDataBlock('EURUSD', '1h', fixedCandles(false))!.numbers;
    expect(fx.volumeProfile).toBeNull();
    expect(fx.relVolumeLast).toBeNull();
  });

  it('returns null below 20 candles', () => {
    expect(buildRealDataBlock('XAUUSD', '1h', fixedCandles(true).slice(0, 19))).toBeNull();
  });
});

describe('AIAdapter quick grounding stats', () => {
  const oldKey = process.env.TWELVE_DATA_API_KEY;
  afterAll(() => {
    if (oldKey === undefined) delete process.env.TWELVE_DATA_API_KEY;
    else process.env.TWELVE_DATA_API_KEY = oldKey;
  });

  function adapterWith(candles: number[][] | null, lastPrice: number | null) {
    const adapter = new AIAdapter() as any;
    adapter.extractSymbol = jest.fn().mockResolvedValue({ symbol: 'BTCUSDT', timeframe: '1H', lastPrice });
    adapter.fetchCandles = jest.fn().mockResolvedValue({ candles: candles, source: 'binance', denied: null });
    adapter.buildCryptoEnrichment = jest.fn().mockResolvedValue(null);
    return adapter;
  }

  it('carries the numbers that went into the prompt', async () => {
    const candles = fixedCandles(true);
    const adapter = adapterWith(candles, candles[candles.length - 1][4]);
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.candles).toBe('injected');
    expect(g.stats).toMatchObject({ v: 1, symbol: 'BTCUSDT', interval: '1h', coverage: 'injected' });
    expect(g.stats.numbers).toMatchObject(buildRealDataBlock('BTCUSDT', '1h', candles)!.numbers);
  });

  it('keeps no numbers when a stale screenshot withholds the candles', async () => {
    const adapter = adapterWith(fixedCandles(true), 1);
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.candles).toBe('stale_withheld');
    expect(g.stats).toMatchObject({ v: 1, coverage: 'stale_withheld', numbers: null });
  });

  it('records why when the symbol cannot be read', async () => {
    const adapter = new AIAdapter() as any;
    adapter.extractSymbol = jest.fn().mockResolvedValue(null);
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.stats).toEqual({ v: 1, symbol: '', interval: null, coverage: 'symbol_unreadable', numbers: null });
  });
});


describe('AIAdapter Deep P1 regressions', () => {
  const keys = ['ENABLE_RR_GUARD', 'ENABLE_NEWS_GUARD', 'ENABLE_MARKET_ENRICHMENT'] as const;
  let saved: Array<string | undefined>;
  beforeEach(() => {
    saved = keys.map((key) => process.env[key]);
    process.env.ENABLE_RR_GUARD = 'true';
    process.env.ENABLE_NEWS_GUARD = 'false';
    jest.spyOn(AIAdapter.prototype, 'readZones').mockResolvedValue(null);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    keys.forEach((key, i) => {
      if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i];
    });
  });

  it.each(['injected', 'unavailable', 'error', 'disabled'] as const)(
    'preserves scaled prices and rejects non-charts in Deep with enrichment %s', async (mode) => {
      process.env.ENABLE_MARKET_ENRICHMENT = String(mode !== 'disabled');
      for (const isChart of [true, false]) {
        const adapter = new AIAdapter();
        const enrichment = jest.fn();
        if (mode === 'error') enrichment.mockRejectedValue(new Error('synthetic enrichment failure'));
        else enrichment.mockResolvedValue({
          block: mode === 'injected' ? 'SYNTHETIC MARKET CONTEXT' : null,
          assetClass: 'forex', marketContext: mode === 'injected' ? 'injected' : 'unavailable', calendar: 'no_events_returned',
        });
        (adapter as any).buildMarketEnrichment = enrichment;
        const response = responseFor(108.02, {
          symbol: 'EURUSD', currentPrice: 107.88, entry: 107.855, stopLoss: 107.7,
          takeProfit2: 108.12, invalidationLevel: 107.72,
        });
        const body = JSON.parse(response.choices[0].message.content);
        body.is_financial_chart = isChart;
        response.choices[0].message.content = JSON.stringify(body);
        const create = jest.fn().mockResolvedValue(response);
        withFakeOpenAi(adapter, create);
        const pending = adapter.analyzeImage('data:image/png;base64,AA==', 'prompt', 'deep');
        if (isChart) {
          const result = await pending;
          // Sem velas reais o gatilho nao e conferido: WATCH com o plano na escala certa.
          expect(result).toMatchObject({ recommendation: 'WAIT', signalState: 'WATCH' });
          expect(result.analysis?.currentPrice).toBeCloseTo(1.0788);
          expect(result.watchPlan?.zoneLow).toBeCloseTo(0.99);
          expect(result.watchPlan?.target2).toBeCloseTo(1.03);
          expect(result.rawResponse).toHaveProperty('is_financial_chart', true);
        } else {
          await expect(pending).rejects.toMatchObject({ code: 'non_chart_image', retriable: false });
        }
        expect(create).toHaveBeenCalledTimes(2); // dois leitores do provedor ativo
        // As velas entram sempre; a chave so desliga contexto e calendario dentro do enriquecimento.
        expect(enrichment).toHaveBeenCalledTimes(1);
        if (mode === 'injected') expect(JSON.stringify(create.mock.calls[0][0].messages)).toContain('SYNTHETIC MARKET CONTEXT');
      }
    },
  );
});

describe('logNewsGuardStatus (D4, 19/10/2026)', () => {
  it.each([
    ['disabled', null, null],
    ['skipped', 'info', '[news-guard] status=skipped symbol=EURUSD'],
    ['no_event', 'info', '[news-guard] status=no_event symbol=EURUSD'],
    ['event', 'info', '[news-guard] status=event symbol=EURUSD'],
    ['degraded_no_event', 'warn', '[news-guard] status=degraded_no_event symbol=EURUSD'],
    ['degraded_event', 'warn', '[news-guard] status=degraded_event symbol=EURUSD'],
    ['timeout', 'warn', '[news-guard] status=timeout symbol=EURUSD'],
    ['error', 'warn', '[news-guard] status=error symbol=EURUSD'],
  ] as const)('%s', (status, level, line) => {
    const warn = jest.fn();
    const info = jest.fn();
    logNewsGuardStatus(status, 'EURUSD', warn, info);
    expect(warn.mock.calls).toEqual(level === 'warn' ? [[line]] : []);
    expect(info.mock.calls).toEqual(level === 'info' ? [[line]] : []);
  });

  it('simbolo vazio vira UNKNOWN e e cortado em 20 caracteres', () => {
    const info = jest.fn();
    logNewsGuardStatus('no_event', '', jest.fn(), info);
    logNewsGuardStatus('no_event', 'X'.repeat(50), jest.fn(), info);
    expect(info.mock.calls).toEqual([['[news-guard] status=no_event symbol=UNKNOWN'], [`[news-guard] status=no_event symbol=${'X'.repeat(20)}`]]);
  });
});


describe('Incremental factual grounding, no strategy changes', () => {
  const rows = (values: number[]) => values.map((c, i) => [i * 3600000, c, c + 1, c - 1, c, 10]);
  it('stationary RSI is unavailable, ATR stays SMA true range', () => {
    const b = buildRealDataBlock('TEST', '1h', rows(Array(30).fill(100)))!;
    expect(b.numbers.rsi14).toBeNull(); expect(b.numbers.atr14).toBe(2);
    expect(b.block).not.toContain('Momentum (RSI14): 100');
  });
  it.each([[1, 100], [-1, 0]])('preserves the nonflat Wilder RSI, delta=%s', (delta, expected) => {
    const b = buildRealDataBlock('TEST', '1h', rows(Array.from({ length: 30 }, (_, i) => 100 + i * delta)))!;
    expect(b.numbers.rsi14).toBe(expected);
  });
  it('preserves the mixed Wilder seed and the SMA true-range gap convention', () => {
    const values = [100, ...Array.from({ length: 13 }, (_, i) => 101 + i), 111, 111, 111, 111, 111, 111];
    expect(buildRealDataBlock('TEST', '1h', rows(values))!.numbers.rsi14).toBeCloseTo(100 - 100 / 7.5, 10);
    const gap = rows(Array(30).fill(100)); gap[29] = [29 * 3600000, 110, 111, 109, 110, 10];
    expect(buildRealDataBlock('TEST', '1h', gap)!.numbers.atr14).toBeCloseTo(37 / 14, 10);
  });
  it('a future-confirmed swing cannot hide a break known before that confirmation', () => {
    const bars = rows(Array(40).fill(100));
    [101, 101, 101, 101, 101, 101, 101, 101, 101, 101, 101, 101, 105,
      101, 102, 103, 104, 106, 107, 108, 110, 104, 108, 109].forEach((h, i) => bars[i][2] = h);
    bars[22][4] = 107; bars[22][1] = 100;
    const text = buildEventMapLines(bars, n => n).join('\n');
    expect(text).toContain('bullish at 105 (17 candles ago)');
    expect(bars[20][2]).toBe(110); // this pivot is confirmed only at candle 23
  });
  it.each(['1H', 'H1', '60m'])('normalizes equivalent hourly alias %s', tf => {
    expect(normalizeTimeframe(tf)).toBe('1h');
  });
  it.each(['6H', 'H6', '360m'])('recognizes six hours without inventing a provider interval: %s', tf => {
    expect(normalizeTimeframe(tf)).toBe('6h');
  });
  it.each(['1M', '60M', '1month', '0h', '1s', '1.5h'])('rejects ambiguous or unsupported unit %s', tf => {
    expect(normalizeTimeframe(tf)).toBeNull();
  });
  it('volume profile is expressly a proxy and does not claim trades at price', () => {
    const b = buildRealDataBlock('TEST', '1h', rows(Array(30).fill(100)))!;
    expect(b.block).toContain('not measured trades at price'); expect(b.block).not.toContain('most traded price');
  });
});


// B2 synthetic chronology limitation: no historical market claim or paid inference.
describe('B2 synthetic chronology: price alignment is not a time certificate', () => {
  it('cannot distinguish the same prices from a different epoch by the stale-price heuristic', async () => {
    const adapter = new AIAdapter() as any;
    const historical = fixedCandles(true);
    const later = historical.map(c => [c[0] + 365 * 86400000, ...c.slice(1)]);
    const price = historical[historical.length - 1][4];
    expect(adapter.detectStaleChart(historical, price)).toBeNull();
    expect(adapter.detectStaleChart(later, price)).toBeNull();
    adapter.extractSymbol = jest.fn().mockResolvedValue({ symbol: 'BTCUSDT', timeframe: '1H', lastPrice: price });
    adapter.fetchCandles = jest.fn().mockResolvedValue({ candles: later, source: 'binance', denied: null });
    adapter.buildCryptoEnrichment = jest.fn().mockResolvedValue(null);
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    // Existing behavior exposed as a gap, NOT certified chronological validity.
    expect(g.candles).toBe('injected');
    expect(g.stats.numbers).toMatchObject(buildRealDataBlock('BTCUSDT', '1h', historical)!.numbers);
  });
});


describe('detectStaleChart: virgula perdida na leitura em low (26/10/2026)', () => {
  // 30 candles de ouro em volta de 4012 com ATR ~2.
  const gold = Array.from({ length: 30 }, (_, i) => [i * 3600000, 4011, 4013, 4010, 4012, 0]);
  const adapter = new AIAdapter() as any;

  it.each([401.25, 40125, 4.0125])('preco atual com a virgula fora do lugar (%s) nao retem os candles', (read) => {
    expect(adapter.detectStaleChart(gold, read)).toBeNull();
  });

  it('print velho continua retido, mesmo com a virgula corrigida', () => {
    expect(adapter.detectStaleChart(gold, 395.0)).toMatch(/ATR away/);
  });

  it('ticker errado sem relacao de potencia de 10 continua retido e diz os dois precos', () => {
    const reason = adapter.detectStaleChart(gold, 27.3);
    expect(reason).toMatch(/different order of magnitude/);
    expect(reason).toContain('27.3');
    expect(reason).toContain('4012');
  });
});

describe('grounding de forex/metal sem cota do Twelve Data (27/10/2026)', () => {
  const NOW = new Date('2026-10-27T12:00:00Z');
  const tdValues = Array.from({ length: 120 }, (_, i) => {
    const t = new Date(NOW.getTime() - (i + 1) * 5 * 60_000).toISOString().slice(0, 19).replace('T', ' ');
    const p = 4000 + Math.sin(i / 5) * 10;
    return { datetime: t, open: String(p), high: String(p + 3), low: String(p - 3), close: String(p + 1), volume: '0' };
  });
  const oldKey = process.env.TWELVE_DATA_API_KEY;
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    process.env.TWELVE_DATA_API_KEY = 'synthetic-not-a-credential';
    __setTwelveDataForTests({ now: () => NOW });
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ values: tdValues }) } as any);
  });
  afterEach(() => {
    fetchSpy.mockRestore();
    if (oldKey === undefined) delete process.env.TWELVE_DATA_API_KEY;
    else process.env.TWELVE_DATA_API_KEY = oldKey;
  });

  it('cota acabou: a analise segue sem candles, com o motivo gravado (provider_quota) e logado', async () => {
    fetchSpy.mockResolvedValue({ ok: false, status: 429, json: async () => ({ code: 429, status: 'error', message: 'You have run out of API credits for the day.' }) } as any);
    const a = new AIAdapter() as any;
    const warn = jest.spyOn(a.logger, 'warn').mockImplementation(() => undefined);
    const out = await a.buildCandleBlocks({ symbol: 'XAUUSD', timeframe: '5m', lastPrice: 4000 });
    expect(out.candleCoverage).toBe('provider_quota');
    expect(out.candleBlock).toBeNull();
    expect(out.stats.coverage).toBe('provider_quota');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cota do Twelve Data (quota_exhausted)'));
  });
});

describe('indice: offset do print e guarda de print velho (07/12/2026)', () => {
  const OPEN = Date.parse('2026-12-08T15:00:00Z'); // terca 10h de NY, CME aberta
  const SATURDAY = Date.parse('2026-12-12T15:00:00Z');
  // 5m do perpetuo em volta de 26.800, ATR perto de 20 pontos.
  const feed = Array.from({ length: 120 }, (_, i) => {
    const p = 26800 + Math.sin(i / 6) * 40;
    return [OPEN - (120 - i) * 300_000, p, p + 10, p - 10, p + 2, 0];
  });
  const last = feed[feed.length - 1][4];

  function adapterFor(symbol: string, lastPrice: number | null, now = OPEN) {
    const adapter = new AIAdapter() as any;
    adapter.extractSymbol = jest.fn().mockResolvedValue({ symbol, timeframe: '5m', lastPrice });
    adapter.fetchCandles = jest.fn().mockResolvedValue({ candles: feed, source: 'hyperliquid', denied: null });
    adapter.nowMs = () => now;
    return adapter;
  }

  it('CFD do Nasdaq: velas levadas ao preco do print antes do motor, offset gravado', async () => {
    const adapter = adapterFor('US100', last + 5);
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.candles).toBe('injected');
    expect(g.stats.priceOffset).toBeCloseTo(5, 6);
    expect(g.stats.numbers.lastClose).toBeCloseTo(last + 5, 4);
    expect(g.stats.numbers).toMatchObject(buildRealDataBlock('US100', '5m', shiftCandles(feed, g.stats.priceOffset))!.numbers);
    // ATR nao muda com a constante.
    expect(g.stats.numbers.atr14).toBeCloseTo(buildRealDataBlock('US100', '5m', feed)!.numbers.atr14!, 6);
  });

  it('futuro com a base de ~300 pontos: a guarda NAO dispara por causa do offset', async () => {
    const adapter = adapterFor('NQ1!', last + 300);
    // Sem traduzir, a mesma guarda reteria as velas.
    expect(adapter.detectStaleChart(feed, last + 300)).toMatch(/ATR away/);
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.candles).toBe('injected');
    expect(g.stats.priceOffset).toBeCloseTo(300, 6);
    expect(g.stats.stale).toBeUndefined();
    expect(adapter.detectStaleChart(shiftCandles(feed, g.stats.priceOffset), last + 300)).toBeNull();
  });

  it('print velho continua retido: CFD longe da fonte, ou futuro abaixo do indice a vista', async () => {
    for (const [symbol, price] of [['US100', last + 300], ['NQ1!', last - 300], ['MNQZ2026', last + 900]] as const) {
      const g = await adapterFor(symbol, price).buildQuickGrounding('data:image/png;base64,AA==');
      expect(g.candles).toBe('stale_withheld');
      expect(g.stats.numbers).toBeNull();
      expect(g.stats.priceOffset).toBeUndefined();
    }
  });

  it('virgula perdida na leitura: corrigida pela potencia de 10, sem reter', async () => {
    const g = await adapterFor('NAS100', (last + 5) / 10).buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.candles).toBe('injected');
    expect(g.stats.priceOffset).toBeCloseTo(5, 6);
  });

  it('CME fechada: sem velas (market_closed), nem busca; a evidencia diz mercado fechado', async () => {
    const adapter = adapterFor('NAS100', last, SATURDAY);
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.candles).toBe('market_closed');
    expect(g.stats).toMatchObject({ coverage: 'market_closed', numbers: null });
    expect(g.stats.priceOffset).toBeUndefined();
    expect(adapter.fetchCandles).not.toHaveBeenCalled();
    const evidence = toAnalysisEvidence({ analysisType: 'quick', htfImagesRequested: 0, htfImagesDelivered: 0, assetClass: 'index', candles: g.candles, marketContext: 'unavailable', calendar: 'not_attempted' });
    expect(evidence.candleFailure).toBe('market_closed');
    expect(evidence.stalePrint).toBeUndefined();
  });

  it.each([
    ['Natal 2026', '2026-12-25T15:00:00Z'],
    ['24/12/2026 depois do fechamento encurtado', '2026-12-24T19:00:00Z'],
    ['Ano Novo 2027', '2027-01-01T15:00:00Z'],
    ['Sexta-feira Santa 2027', '2027-03-26T14:00:00Z'],
  ])('feriado da CME (%s) conta como mercado fechado', async (_name, at) => {
    const adapter = adapterFor('NAS100', last, new Date(at).getTime());
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.candles).toBe('market_closed');
    expect(adapter.fetchCandles).not.toHaveBeenCalled();
  });

  it('sem preco legivel no print: sem velas (price_unreadable), nunca chuta', async () => {
    const adapter = adapterFor('US500', null);
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.candles).toBe('price_unreadable');
    expect(adapter.fetchCandles).not.toHaveBeenCalled();
  });

  it('cripto nao ganha a chave priceOffset', async () => {
    const adapter = new AIAdapter() as any;
    adapter.extractSymbol = jest.fn().mockResolvedValue({ symbol: 'BTCUSDT', timeframe: '5m', lastPrice: last });
    adapter.fetchCandles = jest.fn().mockResolvedValue({ candles: feed, source: 'binance', denied: null });
    adapter.buildCryptoEnrichment = jest.fn().mockResolvedValue(null);
    const g = await adapter.buildQuickGrounding('data:image/png;base64,AA==');
    expect(g.candles).toBe('injected');
    expect('priceOffset' in g.stats).toBe(false);
  });

  it('fitIndexPrice: faixa de 0 no a vista e de 0 a 1,5% no futuro, regua de 3 ATR', () => {
    expect(fitIndexPrice(feed, last + 30, false)).toEqual({ offset: expect.closeTo(30, 6) });
    expect(fitIndexPrice(feed, last + 100, false)).toMatchObject({ stale: expect.stringMatching(/ATR away/) });
    expect(fitIndexPrice(feed, last + 400, true)).toEqual({ offset: expect.closeTo(400, 6) });
    expect(fitIndexPrice(feed, 7300, true)).toMatchObject({ stale: expect.stringMatching(/different order of magnitude/) });
  });
});

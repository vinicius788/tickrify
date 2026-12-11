import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { AIAnalysisResponse } from '@/lib/api';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import {
  ANIMATION_MS,
  COMPOSER_FORMAT_ORDER,
  SHARE_FORMAT_ORDER,
  amountAvailable,
  buildAffiliateCaption,
  buildAffiliateCard,
  buildComposerShareText,
  readCardSentence,
  buildRecapCard,
  buildReadShareText,
  cardText,
  composerView,
  defaultHeadline,
  formatCardDate,
  hasPriceLevel,
  pickRead,
  readSentences,
  renderComposerFrame,
  renderShareFrame,
  wrapExact,
  type ClosedTrade,
  type ComposerAssets,
  type ComposerModel,
  type ReadShareData,
  type ShareAssets,
} from '@/lib/share-card';
import { track } from '@/lib/analytics';

let analyses: AIAnalysisResponse[] = [];

vi.mock('@clerk/clerk-react', () => ({ useUser: () => ({ user: { id: 'user_1' } }), useAuth: () => ({ getToken: vi.fn() }) }));
vi.mock('@/hooks/useAnalyses', () => ({
  useAnalyses: () => ({ analyses, loading: false, hasMore: false, loadingMore: false, loadMore: vi.fn(), refetch: vi.fn() }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/analytics', () => ({ track: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  useAPIClient: () => ({ setOutcome: vi.fn(), setFavorite: vi.fn() }),
}));

/**
 * O card sai da tela e circula sozinho. O que falha em silencio e travado aqui:
 * frase cortada ou vazando (Canvas nao da erro), preco de entrada/stop/alvo
 * entrando no card de leitura (vira sinal) e valor que aparece com "hide" ou
 * sem ter sido marcado no composer.
 */

/** 10px por caractere: nao depende de fonte nem de DOM. */
const measure = (text: string) => text.length * 10;

const read: ReadShareData = {
  symbol: 'BTCUSDT',
  timeframe: '4H',
  scenario: 'BULLISH',
  action: 'BUY',
  state: 'ENTER_NOW',
  read: 'Buyers reclaimed the 4H order block with volume. Entry at 67,250 with stop at 66,800. Momentum favors continuation.',
  readIsEnglish: true,
  trendStrength: 'moderate',
  date: new Date('2026-11-03T14:28:00Z'),
};

const trade: ClosedTrade = {
  id: 't1',
  symbol: 'XAUUSD',
  side: 'buy',
  verdict: 'TP1',
  pnlAmount: 1292,
  pnlPercent: null,
  createdAt: new Date(2026, 10, 2, 15, 5),
};

describe('texto do card', () => {
  it('tira travessao e emoji', () => {
    expect(cardText('Strong trend — buyers in control 🚀')).toBe('Strong trend, buyers in control');
  });

  it('reconhece frase com preco ou nivel', () => {
    expect(hasPriceLevel('Entry at 67,250 with stop at 66,800.')).toBe(true);
    expect(hasPriceLevel('Price is testing 1.0850 resistance.')).toBe(true);
    expect(hasPriceLevel('Wait for TP1 at 3 ATR.')).toBe(true);
    expect(hasPriceLevel('Buyers reclaimed the 4H order block.')).toBe(false);
  });

  it('separa frases inteiras e descarta as que citam preco', () => {
    expect(readSentences(read.read)).toEqual([
      'Buyers reclaimed the 4H order block with volume.',
      'Momentum favors continuation.',
    ]);
    // O ponto decimal nao quebra a frase no meio.
    expect(readSentences('Price sits near 1.0850 support. Trend is up.')).toEqual(['Trend is up.']);
  });

  it('nunca trunca: frase que nao cabe devolve null', () => {
    expect(wrapExact(measure, 'alpha beta gamma', 100, 2)).toEqual(['alpha beta', 'gamma']);
    expect(wrapExact(measure, 'alpha beta gamma delta epsilon zeta', 100, 2)).toBeNull();
    expect(wrapExact(measure, 'supercalifragilistic', 100, 2)).toBeNull();
  });

  it('cai para a proxima frase quando a primeira nao cabe em 2 linhas', () => {
    const picked = pickRead(() => measure, ['one two three four five six seven eight nine ten', 'short one.'], 20, 100, 2);
    expect(picked?.lines).toEqual(['short one.']);
  });

  it('data em UTC', () => {
    expect(formatCardDate(new Date('2026-11-03T02:07:00-03:00'))).toBe('03 NOV 2026  05:07 UTC');
    expect(formatCardDate(null)).toBeNull();
  });
});

describe('composer no modo Read', () => {
  const rm = (data: ReadShareData): ComposerModel => ({
    mode: 'read', trades: [], headline: 'My chart read', showHeadline: true, showCode: true, hideAmount: false, referralCode: null, background: 'mist', dim: 0, read: data,
  });

  it('setup comprador: BULLISH, estado, tempo grafico e data UTC', () => {
    const view = composerView(rm(read));
    expect(view.big).toBe('BULLISH');
    expect(view.chips[0].label).toBe('Setup identified');
    expect(view.meta).toBe('4H');
    expect(view.chips[1].label).toBe('03 NOV 2026  14:28 UTC');
    expect(view.footerUrl).toBe('tickrify.com/accuracy');
    expect(view.disclaimer).toBe('Not a signal. The final call is yours.');
  });

  it('setup vendedor: BEARISH', () => {
    expect(composerView(rm({ ...read, scenario: 'BEARISH', action: 'SELL' })).big).toBe('BEARISH');
  });

  it('WATCH com cenario comprador: WATCH e a leitura Bullish, moderate', () => {
    const view = composerView(rm({ ...read, action: 'HOLD', state: 'WATCH' }));
    expect(view.big).toBe('WATCH');
    expect(view.subline).toBe('Bullish, moderate');
  });

  it('sem trade: NEUTRAL e sem direcao', () => {
    const view = composerView(rm({ ...read, scenario: 'NEUTRAL', action: 'WAIT', state: 'NO_TRADE' }));
    expect(view.big).toBe('NEUTRAL');
    expect(view.subline).toBe('No clear direction');
  });

  it('nunca leva entrada, stop ou alvo', () => {
    const text = JSON.stringify(composerView(rm(read))) + buildComposerShareText(rm(read));
    for (const level of ['67,250', '66,800', '67250', '66800']) expect(text).not.toContain(level);
    expect(composerView(rm(read)).sentence).toBe('Buyers reclaimed the 4H order block with volume.');
  });

  it('leitura fora do ingles usa so a frase montada com a forca da tendencia e o estado', () => {
    expect(readCardSentence({ ...read, read: 'Compradores retomaram o order block.', readIsEnglish: false })).toBe('Moderate trend. The plan passed the risk checks.');
  });

  it('toda frase da IA com preco: cai na frase montada, sem repetir a direcao', () => {
    expect(readCardSentence({ ...read, action: 'HOLD', state: 'WATCH', read: 'Watch 77800-77820 for rejection. Close below 77820 turns it into a trade.' })).toBe('Moderate trend. Price is not at the level yet.');
    expect(readCardSentence({ ...read, scenario: 'NEUTRAL', action: 'WAIT', state: 'NO_TRADE', read: '' })).toBe('No clear direction. No setup worth the risk on this chart.');
    expect(readCardSentence({ ...read, trendStrength: null, read: '' })).toBe('The plan passed the risk checks.');
  });

  it('texto do post sem numero de performance', () => {
    const text = buildReadShareText(read).toLowerCase();
    expect(text).toContain('read bullish and outlined a buy at market');
    expect(text).toContain('not a signal');
    expect(text).not.toMatch(/\d+(\.\d+)?\s*%/);
    expect(text).not.toMatch(/win rate|guarantee|profit/);
  });
});

describe('composer: um trade e o resumo do dia', () => {
  const base: ComposerModel = {
    mode: 'single',
    trades: [trade],
    headline: '',
    showHeadline: true,
    showCode: true,
    hideAmount: false,
    referralCode: 'ALICE234',
    background: 'mist',
    dim: 35,
  };
  const day: ClosedTrade[] = [
    trade,
    { ...trade, id: 't2', symbol: 'EURUSD', side: 'sell', verdict: 'SL', pnlAmount: -140, pnlPercent: -0.7 },
  ];
  const viewText = (v: ReturnType<typeof composerView>) =>
    [v.headline, v.subline, v.symbol, v.meta, v.big, ...v.chips.map((c) => c.label), v.code?.code, v.code?.url].filter(Boolean).join(' | ');

  it('um trade: valor marcado com sinal, lado e o resultado no chip', () => {
    const v = composerView(base);
    expect(v.big).toBe('+1,292.00');
    expect(v.meta).toBe('LONG · NOV 2');
    expect(v.chips[0]).toEqual({ label: 'TP1 hit', tone: 'good' });
    expect(v.positive).toBe(true);
  });

  it('esconder valor: % quando todo trade tem; nenhum valor no card', () => {
    const v = composerView({ ...base, hideAmount: true, trades: [{ ...trade, pnlPercent: 2.4 }] });
    expect(v.big).toBe('+2.40%');
    expect(viewText(v)).not.toContain('1,292');
  });

  it('sem valor marcado o valor some sempre; sem % mostra o resultado', () => {
    expect(amountAvailable([{ ...trade, pnlAmount: null }])).toBe(false);
    const v = composerView({ ...base, trades: [{ ...trade, pnlAmount: null, verdict: 'SL' }] });
    expect(v.big).toBe('STOP HIT');
    expect(v.positive).toBe(false);
  });

  it('resumo do dia: soma do dia e cada ativo com o seu valor', () => {
    const v = composerView({ ...base, mode: 'day', trades: day });
    expect(v.big).toBe('+1,152.00');
    expect(v.subline).toBe('+1,152.00 · 2 trades');
    expect(v.symbol).toBe('XAUUSD + EURUSD');
    expect(v.meta).toBe('2 TRADES · NOV 2');
    expect(v.chips.map((c) => c.label)).toEqual(['XAUUSD +1,292.00', 'EURUSD −140.00']);
  });

  it('resumo do dia escondido: sem % em todos, contagem e resultado por ativo', () => {
    const v = composerView({ ...base, mode: 'day', trades: day, hideAmount: true });
    expect(v.big).toBe('1 OF 2 AT TARGET');
    expect(v.chips.map((c) => c.label)).toEqual(['XAUUSD TP1', 'EURUSD Stop']);
    expect(viewText(v)).not.toMatch(/1,292|140/);
  });

  it('titulo e codigo ligam e desligam; titulo sem travessao nem emoji', () => {
    expect(composerView({ ...base, headline: 'London — recap \u{1F680}' }).headline).toBe('London, recap');
    expect(composerView({ ...base, headline: 'x', showHeadline: false }).headline).toBeNull();
    expect(composerView(base).code).toEqual({ code: 'ALICE234', url: 'tickrify.com/?ref=alice234' });
    expect(composerView({ ...base, referralCode: null }).code).toEqual({ code: null, url: 'tickrify.com' });
    expect(composerView({ ...base, showCode: false }).code).toBeNull();
  });

  it('titulo de partida em ingles pelo modo', () => {
    expect(defaultHeadline('single', [trade])).toBe('Trade closed');
    expect(defaultHeadline('day', [{ ...trade, createdAt: new Date(2026, 11, 8, 12) }])).toBe('Tuesday recap');
  });

  it('texto do post sem valor e sem atribuir o lucro ao Tickrify', () => {
    for (const model of [base, { ...base, mode: 'day' as const, trades: day }]) {
      const text = buildComposerShareText(model);
      expect(text).not.toMatch(/1,292|1,152|140/);
      expect(text.toLowerCase()).not.toMatch(/made me|thanks to|profit/);
      expect(text).toContain('ref=ALICE234');
    }
  });
});

describe('renderShareFrame', () => {
  function mockContext(written: string[]): CanvasRenderingContext2D {
    const noop = () => {};
    const gradient = { addColorStop: noop };
    return {
      setTransform: noop,
      fillRect: noop,
      fillText: (value: string) => written.push(value),
      measureText: (value: string) => ({ width: value.length * 20 }),
      createRadialGradient: () => gradient,
      createLinearGradient: () => gradient,
      save: noop,
      restore: noop,
      beginPath: noop,
      rect: noop,
      clip: noop,
      translate: noop,
      scale: noop,
      drawImage: noop,
      moveTo: noop,
      arcTo: noop,
      arc: noop,
      closePath: noop,
      fill: noop,
      stroke: noop,
    } as unknown as CanvasRenderingContext2D;
  }
  const assets = { background: {}, logo: {} } as unknown as ShareAssets;

  it.each(SHARE_FORMAT_ORDER)('card fixo (recap do mes) desenha no formato %s', (format) => {
    const model = buildRecapCard({ month: '2026-11', analyses: 12, setupsFollowed: 3, closed: 6, wins: 4, winRate: 0.67, topSymbol: 'XAUUSD', bestTrade: { symbol: 'XAUUSD', r: 1.8 } });
    const written: string[] = [];
    renderShareFrame(mockContext(written), model, format, assets, ANIMATION_MS, 2);
    expect(written.join(' ')).toContain(model.hero);
  });

  it.each(COMPOSER_FORMAT_ORDER)('composer desenha os 4 estados da leitura no formato %s, sem preco', (format) => {
    const composerAssets = { logo: {}, photo: null, mark: [] } as unknown as ComposerAssets;
    const reads: ReadShareData[] = [
      read,
      { ...read, action: 'SELL', scenario: 'BEARISH' },
      { ...read, action: 'HOLD', state: 'WATCH' },
      { ...read, action: 'WAIT', state: 'NO_TRADE', scenario: 'NEUTRAL' },
    ];
    for (const data of reads) {
      const model: ComposerModel = { mode: 'read', trades: [], headline: 'My chart read', showHeadline: true, showCode: true, hideAmount: false, referralCode: null, background: 'glow', dim: 0, read: data };
      const written: string[] = [];
      renderComposerFrame(mockContext(written), model, format, composerAssets, ANIMATION_MS, 2);
      const text = written.join(' ');
      expect(text).toContain(composerView(model).big);
      expect(text).toContain('Not a signal. The final call is yours.');
      expect(text).toContain('tickrify.com/accuracy');
      expect(text).not.toMatch(/67,?250|66,?800/);
    }
  });

  it.each(COMPOSER_FORMAT_ORDER)('composer desenha trade e dia no formato %s, com e sem valor', (format) => {
    const composerAssets = { logo: {}, photo: null, mark: [] } as unknown as ComposerAssets;
    const models: ComposerModel[] = [
      { mode: 'single', trades: [{ ...trade, symbol: 'VERYLONGSYMBOLNAME.PRO' }], headline: 'Trade closed', showHeadline: true, showCode: true, hideAmount: false, referralCode: 'ALICE234', background: 'paper', dim: 0 },
      { mode: 'day', trades: [trade, { ...trade, id: 't2', pnlAmount: -471 }], headline: 'Monday recap', showHeadline: true, showCode: false, hideAmount: true, referralCode: null, background: 'glow', dim: 0 },
    ];
    for (const model of models) {
      const written: string[] = [];
      renderComposerFrame(mockContext(written), model, format, composerAssets, 0, 2);
      renderComposerFrame(mockContext(written), model, format, composerAssets, ANIMATION_MS, 2);
      expect(written).toContain(composerView(model).big);
      if (model.hideAmount) expect(written.join(' ')).not.toMatch(/1,292|471/);
    }
  });
});

describe('composer aberto do resultado', () => {
  afterEach(() => {
    cleanup();
    vi.mocked(track).mockClear();
  });

  it('sem trade fechado abre em Read, com todas as opcoes menos esconder valor', async () => {
    const { ShareComposerButton } = await import('@/components/dashboard/ShareCard');
    analyses = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <LanguageProvider>
          <ShareComposerButton source="analysis" seed={[]} start={{ mode: 'read' }} read={read} label="Share" />
        </LanguageProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(track).toHaveBeenCalledWith('share_card_opened', { source: 'analysis', mode: 'read' });
    expect(screen.getByText('Share this read')).toBeTruthy();
    for (const f of ['Story', 'Post', 'Feed']) expect(screen.getByRole('button', { name: f })).toBeTruthy();
    for (const name of [/show headline/i, /show my code/i]) expect(screen.getByRole('switch', { name })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /hide amount/i })).toBeNull();
    expect(screen.getByRole('button', { name: /post on x/i })).toBeTruthy();
  });
});

describe('pagina Share this result (ShareCards.dc.html)', () => {
  afterEach(() => {
    cleanup();
    vi.mocked(track).mockClear();
  });

  function Where() {
    const location = useLocation();
    return <span data-testid="where">{`${location.pathname}${location.hash}`}</span>;
  }

  it('abre em tela cheia com #share; Back e o voltar do navegador devolvem a tela de origem', async () => {
    const { ShareComposerButton } = await import('@/components/dashboard/ShareCard');
    analyses = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <LanguageProvider>
          <MemoryRouter initialEntries={['/dashboard/analysis/a1']}>
            <ShareComposerButton source="analysis" seed={[]} start={{ mode: 'read' }} read={read} label="Share" />
            <Where />
          </MemoryRouter>
        </LanguageProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(screen.getByTestId('where').textContent).toBe('/dashboard/analysis/a1#share');
    expect(screen.getByText('Share this read')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/dashboard/analysis/a1'));
    expect(screen.queryByText('Share this read')).toBeNull();
  });
});

describe('composer aberto do My Trades', () => {
  afterEach(() => {
    cleanup();
    vi.mocked(track).mockClear();
  });

  function row(id: string, outcome: string | null, pnlAmount: number | null): AIAnalysisResponse {
    return {
      id,
      status: 'completed',
      recommendation: 'BUY',
      symbol: 'XAUUSD',
      timeframe: '15m',
      outcome,
      pnlAmount,
      createdAt: '2026-11-02T12:00:00Z',
      updatedAt: '2026-11-02T12:00:00Z',
    } as unknown as AIAnalysisResponse;
  }

  async function mount() {
    const { default: MyTrades } = await import('@/components/dashboard/MyTrades');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <LanguageProvider>
          <MyTrades />
        </LanguageProvider>
      </QueryClientProvider>,
    );
  }

  it('so o trade fechado ganha o botao; aberto e sem resultado nao', async () => {
    analyses = [row('closed', 'tp1', 120), row('open', 'open', null), row('pending', null, null)];
    await mount();
    expect(screen.getAllByRole('button', { name: /share result/i })).toHaveLength(1);
  });

  it('abre com todas as opcoes e o trade escolhido; evento sem valor', async () => {
    analyses = [row('closed', 'tp1', 120), row('other', 'stop', -40)];
    await mount();
    fireEvent.click(screen.getAllByRole('button', { name: /share result/i })[0]);
    expect(track).toHaveBeenCalledWith('share_card_opened', { source: 'trades', mode: 'single' });
    expect(screen.getByText('Share this result')).toBeTruthy();
    for (const tab of ['One trade', 'Day recap']) expect(screen.getByRole('tab', { name: tab })).toBeTruthy();
    for (const f of ['Story', 'Post', 'Feed']) expect(screen.getByRole('button', { name: f })).toBeTruthy();
    for (const bg of ['Tickrify', 'Mist', 'Gold', 'Forest', 'Paper']) expect(screen.getByRole('button', { name: bg })).toBeTruthy();
    expect(screen.getByLabelText('Headline')).toBeTruthy();
    for (const name of [/show headline/i, /show my code/i, /hide amount/i]) expect(screen.getByRole('switch', { name })).toBeTruthy();
    expect(screen.getByRole('button', { name: /post on x/i })).toBeTruthy();
    // A lista e a da conta: os dois trades fechados, um deles escolhido.
    const listed = screen.getAllByRole('button').filter((b) => (b.textContent ?? '').startsWith('XAUUSD') && b.hasAttribute('aria-pressed'));
    expect(listed).toHaveLength(2);
    expect(listed.filter((b) => b.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Gold' }));
    expect(track).toHaveBeenCalledWith('share_card_background_set', { kind: 'preset', background: 'gold', source: 'trades' });
    for (const [, props] of vi.mocked(track).mock.calls) expect(JSON.stringify(props)).not.toMatch(/120|40/);
  });

  it('sem valor marcado, "Hide amount" ja vem ligado e travado com o aviso', async () => {
    analyses = [row('closed', 'tp1', null)];
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /share result/i }));
    const toggle = screen.getByRole('switch', { name: /hide amount/i });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Log an amount to use this.')).toBeTruthy();
  });

  it('foto do aparelho: o evento diz so que e foto', async () => {
    analyses = [row('closed', 'tp1', 120)];
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /share result/i }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'desk.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(track).toHaveBeenCalledWith('share_card_background_set', { kind: 'photo', source: 'trades' }));
    expect(await screen.findByText('Darken photo')).toBeTruthy();
  });
});

describe('card do afiliado', () => {
  const base = { couponCode: 'gold10', referralCode: 'GOLD10', discountPercent: 10 };

  it('visual novo: @handle, frase, caixa "Use my code" com o cupom, desconto do programa e o link', () => {
    const card = buildAffiliateCard(base);
    expect(card.handle).toBe('@gold10');
    expect(card.headline).toBe('Get a second opinion before your next trade.');
    expect(card.codeLabel).toBe('Use my code');
    expect(card.code).toBe('GOLD10');
    expect(card.discount).toBe('10% off your first payment');
    expect(card.link).toBe('tickrify.com/?ref=GOLD10');
    expect(buildAffiliateCard({ ...base, handle: '@TraderJoe' }).handle).toBe('@traderjoe');
    expect(JSON.stringify(card)).not.toMatch(/entry|stop|target|[\u2014\u2013]/i);
  });

  it('sem cupom na Stripe o card e as legendas nao prometem desconto', () => {
    const data = { ...base, discountPercent: null };
    expect(buildAffiliateCard(data).discount).toBeNull();
    for (const kind of ['post', 'bio', 'dm'] as const) {
      const text = buildAffiliateCaption(data, kind);
      expect(text).not.toMatch(/%/);
      expect(text).toContain('https://tickrify.com/?ref=GOLD10');
    }
  });

  it('legendas sem travessao, sem emoji e sem prometer resultado', () => {
    for (const kind of ['post', 'bio', 'dm'] as const) {
      const text = buildAffiliateCaption(base, kind);
      expect(text).not.toMatch(/[\u2014\u2013]/);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toMatch(/guarantee|profit|win rate/i);
      expect(text).toContain('GOLD10');
    }
    expect(buildAffiliateCaption(base, 'post')).toContain('Code GOLD10 gives you 10% off your first payment.');
  });
});

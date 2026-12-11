/**
 * Agenda (10/12/2026): familias por titulo do ForexFactory, sinal do dado e
 * direcao do ativo pela posicao da moeda no par. Sem rede.
 */
import { affectedSymbols, buildAgendaWeek, buildScenarios, centralBankOf, matchFamily, readAgendaWeek, tendencyIfStrengthens } from './agenda';
import type { CalendarQueryResult, EconomicEvent } from './calendar.service';

describe('agenda: familia pelo titulo', () => {
  it.each([
    ['Federal Funds Rate', 'rate_decision'],
    ['Main Refinancing Rate', 'rate_decision'],
    ['Official Bank Rate', 'rate_decision'],
    ['BOJ Policy Rate', 'rate_decision'],
    ['Core CPI m/m', 'core_cpi'],
    ['CPI y/y', 'cpi'],
    ['Core PCE Price Index m/m', 'pce'],
    ['Non-Farm Employment Change', 'nfp'],
    ['Unemployment Rate', 'unemployment'],
    ['Unemployment Claims', 'jobless_claims'],
    ['Advance GDP q/q', 'gdp'],
    ['Core Retail Sales m/m', 'retail_sales'],
    ['ISM Manufacturing PMI', 'pmi'],
    ['Flash Services PMI', 'pmi'],
    ['FOMC Press Conference', 'press_conference'],
    ['FOMC Meeting Minutes', 'minutes'],
    ['FOMC Statement', 'policy_statement'],
    ['Fed Chair Powell Speaks', 'cb_speech'],
    ['ECB President Lagarde Speaks', 'cb_speech'],
    ['SNB Policy Rate', 'rate_decision'],
    ['SNB Monetary Policy Assessment', 'policy_statement'],
    ['SNB Press Conference', 'press_conference'],
    ['SNB Chairman Schlegel Speaks', 'cb_speech'],
    ['Cash Rate', 'rate_decision'],
    ['RBA Rate Statement', 'policy_statement'],
    ['RBA Monetary Policy Statement', 'policy_statement'],
    ['RBA Press Conference', 'press_conference'],
    ['RBA Gov Bullock Speaks', 'cb_speech'],
    ['Official Cash Rate', 'rate_decision'],
    ['RBNZ Monetary Policy Statement', 'policy_statement'],
    ['RBNZ Rate Statement', 'policy_statement'],
    ['RBNZ Press Conference', 'press_conference'],
    ['RBNZ Gov Orr Speaks', 'cb_speech'],
    ['Overnight Rate', 'rate_decision'],
    ['BOC Rate Statement', 'policy_statement'],
    ['BOC Monetary Policy Report', 'policy_statement'],
    ['BOC Press Conference', 'press_conference'],
    ['BOC Gov Macklem Speaks', 'cb_speech'],
    ['FOMC Member Waller Speaks', 'cb_speech'],
    ['BOE Gov Bailey Speaks', 'cb_speech'],
  ])('%s -> %s', (title, family) => {
    expect(matchFamily(title)?.id).toBe(family);
  });

  it('banco central pela moeda so nas familias de banco', () => {
    expect(centralBankOf(matchFamily('SNB Monetary Policy Assessment'), 'CHF')).toBe('snb');
    expect(centralBankOf(matchFamily('Cash Rate'), 'AUD')).toBe('rba');
    expect(centralBankOf(matchFamily('Official Cash Rate'), 'NZD')).toBe('rbnz');
    expect(centralBankOf(matchFamily('Overnight Rate'), 'CAD')).toBe('boc');
    expect(centralBankOf(matchFamily('Federal Funds Rate'), 'USD')).toBe('fed');
    expect(centralBankOf(matchFamily('CPI m/m'), 'USD')).toBeNull();
  });

  it('fala fora de banco central nao vira fala de banco', () => {
    expect(matchFamily('President Trump Speaks')).toBeNull();
  });

  it('titulo fora das familias nao tem cenario', () => {
    expect(matchFamily('Bank Holiday')).toBeNull();
    expect(buildScenarios(null, 'USD', '0.3%', ['XAUUSD'])).toBeNull();
  });
});

describe('agenda: direcao pelo par', () => {
  it.each([
    ['EURUSD', 'USD', 'down'],
    ['USDJPY', 'USD', 'up'],
    ['XAUUSD', 'USD', 'down'],
    ['BTCUSDT', 'USD', 'down'],
    ['EURUSD', 'EUR', 'up'],
    ['GBPJPY', 'JPY', 'down'],
    ['XAUUSDm', 'USD', 'down'],
    ['USDCHF', 'CHF', 'down'],
    ['USDCHF', 'USD', 'up'],
    ['AUDUSD', 'AUD', 'up'],
    ['AUDUSD', 'USD', 'down'],
    ['NZDUSD', 'NZD', 'up'],
    ['USDCAD', 'CAD', 'down'],
    ['USDCAD', 'USD', 'up'],
  ])('%s com %s forte tende a %s', (symbol, currency, tendency) => {
    expect(tendencyIfStrengthens(symbol, currency)).toBe(tendency);
  });

  it('indice nao e par: sem direcao', () => {
    expect(tendencyIfStrengthens('NAS100', 'USD')).toBeNull();
  });

  it('CPI acima fortalece o USD: ouro e EURUSD tendem a cair, USDJPY a subir', () => {
    const s = buildScenarios(matchFamily('CPI m/m'), 'USD', '0.3%', ['XAUUSD', 'EURUSD', 'USDJPY', 'NAS100'])!;
    expect(s.above.currency).toBe('strengthen');
    expect(s.above.assets).toEqual([
      { symbol: 'XAUUSD', tendency: 'down' },
      { symbol: 'EURUSD', tendency: 'down' },
      { symbol: 'USDJPY', tendency: 'up' },
    ]);
    expect(s.below.currency).toBe('weaken');
    expect(s.below.assets.map((a) => a.tendency)).toEqual(['up', 'up', 'down']);
  });

  it('desemprego acima enfraquece a moeda (sinal invertido)', () => {
    const s = buildScenarios(matchFamily('Unemployment Rate'), 'USD', '4.2%', ['XAUUSD'])!;
    expect(s.above).toEqual({ currency: 'weaken', assets: [{ symbol: 'XAUUSD', tendency: 'up' }] });
    expect(s.below).toEqual({ currency: 'strengthen', assets: [{ symbol: 'XAUUSD', tendency: 'down' }] });
  });

  it('fala e evento sem previsao nao ganham cenario direcional', () => {
    expect(buildScenarios(matchFamily('Fed Chair Powell Speaks'), 'USD', null, ['XAUUSD'])).toBeNull();
    expect(buildScenarios(matchFamily('CPI m/m'), 'USD', '', ['XAUUSD'])).toBeNull();
  });

  it('ativos afetados: o mapa do calendario, um nome por par, ouro primeiro e indices no USD', () => {
    const usd = affectedSymbols('USD');
    expect(usd[0]).toBe('XAUUSD');
    expect(usd).toEqual(expect.arrayContaining(['EURUSD', 'USDJPY', 'BTCUSDT', 'NAS100', 'US500']));
    expect(usd).not.toContain('USOIL');
    expect(usd.filter((s) => s.startsWith('BTC'))).toEqual(['BTCUSDT']);
    expect(affectedSymbols('EUR')[0]).toBe('EURUSD');
    expect(affectedSymbols('EUR')).not.toContain('NAS100');
  });
});

describe('agenda: semana', () => {
  const NOW = new Date('2026-12-10T12:00:30Z');
  const REF = Math.floor(NOW.getTime() / 60_000) * 60_000 - 7 * 24 * 3_600_000;
  const ev = (title: string, country: string, iso: string, extra: Partial<EconomicEvent> = {}): EconomicEvent => ({
    title, country, date: iso, time: '8:30am', impact: 'High', minutesUntil: Math.round((Date.parse(iso) - REF) / 60_000), ...extra,
  });
  const cpi = ev('CPI m/m', 'USD', '2026-12-10T13:30:00Z', { forecast: '0.3%', previous: '0.2%' });
  const ecb = ev('Main Refinancing Rate', 'EUR', '2026-12-11T13:15:00Z', { forecast: '2.00%' });
  const low = ev('Bank Holiday', 'JPY', '2026-12-11T00:00:00Z', { impact: 'Holiday' });
  const calendar = (degraded = false) => ({
    getEventsForSymbol: async (symbol: string): Promise<CalendarQueryResult> => ({
      events: [cpi, ...(symbol.includes('EUR') ? [ecb] : []), ...(symbol.includes('JPY') ? [low] : [])],
      degraded,
    }),
  });

  it('todas as moedas, sem repetir, com horario real e minutos ate o evento', async () => {
    const { events, degraded } = await readAgendaWeek(calendar(), NOW);
    expect(degraded).toBe(false);
    expect(events.map((e) => e.id)).toEqual(['USD|CPI m/m|2026-12-10T13:30:00.000Z', 'EUR|Main Refinancing Rate|2026-12-11T13:15:00.000Z']);
    expect(events[0]).toMatchObject({ eventAt: '2026-12-10T13:30:00.000Z', minutesUntil: 90, forecast: '0.3%', family: { id: 'cpi', kind: 'numeric' } });
    expect(events[0].scenarios?.above.currency).toBe('strengthen');
  });

  it('degraded da fonte sobe ate a resposta (nunca vira "sem eventos")', async () => {
    const db = { $queryRawUnsafe: jest.fn(async () => []), $executeRawUnsafe: jest.fn() };
    const week = await buildAgendaWeek(calendar(true), db as any, ['XAUUSD'], ['EURUSD'], NOW);
    expect(week.degraded).toBe(true);
    expect(week.currencies).toEqual({ XAUUSD: ['USD'], EURUSD: ['EUR', 'USD'] });
  });

  it('tabela de reacao ausente: sem medicao, sem quebrar', async () => {
    const db = { $queryRawUnsafe: jest.fn(async () => { throw new Error('relation does not exist'); }), $executeRawUnsafe: jest.fn() };
    const week = await buildAgendaWeek(calendar(), db as any, [], [], NOW);
    expect(week.events.every((e) => e.history.length === 0)).toBe(true);
  });
});

describe('agenda: decisao de juros dos bancos novos', () => {
  it.each([
    ['SNB Policy Rate', 'CHF', 'USDCHF', 'down'],
    ['Cash Rate', 'AUD', 'AUDUSD', 'up'],
    ['Official Cash Rate', 'NZD', 'NZDUSD', 'up'],
    ['Overnight Rate', 'CAD', 'USDCAD', 'down'],
  ])('%s acima da previsao: %s fortalece, %s tende a %s', (title, currency, symbol, tendency) => {
    const s = buildScenarios(matchFamily(title), currency, '1.00%', [symbol])!;
    expect(s.above.currency).toBe('strengthen');
    expect(s.above.assets).toEqual([{ symbol, tendency }]);
    expect(s.below.assets).toEqual([{ symbol, tendency: tendency === 'up' ? 'down' : 'up' }]);
  });
});

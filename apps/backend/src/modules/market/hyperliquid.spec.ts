/**
 * Velas de indice pela Hyperliquid (07/12/2026): horario da CME com horario de
 * verao e de inverno, diario pela sessao (fecha 17h de Nova York), agregados do
 * 1h e o medidor de peso. A rede e falsa: nada sai da maquina.
 */
import { HYPERLIQUID, __resetHyperliquidForTests, cmeOpen, indexCandles } from './hyperliquid';

const H = 3_600_000;
const iso = (s: string) => Date.parse(s);

describe('cmeOpen: horario da CME em Nova York', () => {
  it.each([
    // Inverno (EST, UTC-5)
    ['2026-12-11T21:59:00Z', true, 'sexta 16:59'],
    ['2026-12-11T22:00:00Z', false, 'sexta 17:00 fecha a semana'],
    ['2026-12-12T15:00:00Z', false, 'sabado'],
    ['2026-12-13T22:59:00Z', false, 'domingo 17:59'],
    ['2026-12-13T23:00:00Z', true, 'domingo 18:00 reabre'],
    ['2026-12-08T22:30:00Z', false, 'terca 17:30, pausa diaria'],
    ['2026-12-08T23:00:00Z', true, 'terca 18:00'],
    ['2026-12-08T21:59:00Z', true, 'terca 16:59'],
    // Verao (EDT, UTC-4)
    ['2026-07-10T20:59:00Z', true, 'sexta 16:59'],
    ['2026-07-10T21:00:00Z', false, 'sexta 17:00'],
    ['2026-07-12T21:59:00Z', false, 'domingo 17:59'],
    ['2026-07-12T22:00:00Z', true, 'domingo 18:00'],
    ['2026-07-15T21:30:00Z', false, 'quarta 17:30'],
    ['2026-07-15T22:00:00Z', true, 'quarta 18:00'],
    // Troca de horario: domingo 08/03/2026 (EUA) e domingo 01/11/2026
    ['2026-03-08T22:00:00Z', true, 'primeiro domingo de verao, 18:00 EDT'],
    ['2026-03-08T21:59:00Z', false, 'primeiro domingo de verao, 17:59 EDT'],
    ['2026-11-01T23:00:00Z', true, 'primeiro domingo de inverno, 18:00 EST'],
    ['2026-11-01T22:00:00Z', false, 'primeiro domingo de inverno, 17:00 EST'],
  ])('%s -> %s (%s)', (at, open) => {
    expect(cmeOpen(iso(at))).toBe(open);
  });
});

describe('cmeOpen: feriados da CME por regra (conferido no calendario da CME de 2026 e 2027)', () => {
  it.each([
    // Vespera de Natal 2026 (quinta): fecha 12h15 CT = 13h15 ET; Natal sem pregao.
    ['2026-12-24T18:14:00Z', true, '24/12 13:14 ET'],
    ['2026-12-24T18:15:00Z', false, '24/12 13:15 ET, pregao encurtado'],
    ['2026-12-24T23:00:00Z', false, '24/12 18h ET nao abre a sessao do Natal'],
    ['2026-12-25T15:00:00Z', false, '25/12 fechado'],
    ['2026-12-27T23:00:00Z', true, 'domingo 27/12 18h ET reabre'],
    // Ano Novo 2027 (sexta): 31/12 fecha normal, 01/01 sem pregao.
    ['2026-12-31T21:59:00Z', true, '31/12 16:59 ET'],
    ['2026-12-31T23:00:00Z', false, '31/12 18h ET nao abre'],
    ['2027-01-01T15:00:00Z', false, '01/01 fechado'],
    ['2027-01-03T23:00:00Z', true, 'domingo 03/01 18h ET'],
    // Sexta-feira Santa 2027 (26/03, horario de verao): quinta fecha normal.
    ['2027-03-25T20:59:00Z', true, 'quinta 16:59 ET'],
    ['2027-03-25T22:00:00Z', false, 'quinta 18h ET nao abre'],
    ['2027-03-26T14:00:00Z', false, 'Sexta-feira Santa'],
    ['2027-03-28T22:00:00Z', true, 'domingo de Pascoa 18h ET'],
    // MLK 2027: abre na vespera, para as 12h CT = 13h ET, reabre 18h ET.
    ['2027-01-18T17:59:00Z', true, 'MLK 12:59 ET'],
    ['2027-01-18T18:00:00Z', false, 'MLK 13h ET, parada'],
    ['2027-01-18T23:00:00Z', true, 'MLK 18h ET reabre'],
    // Thanksgiving 2026 e a sexta seguinte (fecha 13h15 ET).
    ['2026-11-26T17:59:00Z', true, 'Thanksgiving 12:59 ET'],
    ['2026-11-26T18:00:00Z', false, 'Thanksgiving 13h ET'],
    ['2026-11-27T18:14:00Z', true, 'sexta 13:14 ET'],
    ['2026-11-27T18:15:00Z', false, 'sexta 13:15 ET'],
    // Independencia 2026 cai no sabado: vale a sexta 03/07, com parada as 13h ET.
    ['2026-07-03T16:59:00Z', true, '03/07 12:59 EDT'],
    ['2026-07-03T17:00:00Z', false, '03/07 13h EDT'],
    // Natal 2027 cai no sabado: sexta 24/12 fechada, quinta 23/12 normal.
    ['2027-12-23T21:59:00Z', true, '23/12/2027 16:59 ET'],
    ['2027-12-23T23:00:00Z', false, '23/12/2027 18h ET nao abre'],
    // Ano Novo 2028 cai no sabado: 31/12/2027 normal, sem feriado na sexta.
    ['2027-12-31T15:00:00Z', true, '31/12/2027 10h ET'],
    // Dia comum segue igual.
    ['2026-12-23T18:15:00Z', true, '23/12/2026 13:15 ET'],
  ])('%s -> %s (%s)', (at, open) => {
    expect(cmeOpen(iso(at))).toBe(open);
  });
});

/** Fonte falsa: uma vela por passo em todo o intervalo pedido, inclusive com a CME fechada (o oraculo anda sozinho). */
function fakeSource(stepMs: number, price: (t: number) => number = (t) => 1000 + ((t / stepMs) % 50)) {
  const calls: Array<{ coin: string; interval: string; startTime: number; endTime: number }> = [];
  const spy = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
    const { req } = JSON.parse(String((init as RequestInit).body));
    calls.push(req);
    const rows: Array<{ t: number; o: string; h: string; l: string; c: string }> = [];
    for (let t = Math.ceil(req.startTime / stepMs) * stepMs; t <= req.endTime; t += stepMs) {
      const p = price(t);
      rows.push({ t, o: String(p), h: String(p + 2), l: String(p - 2), c: String(p + 1) });
    }
    return { ok: true, json: async () => rows } as unknown as Response;
  });
  return { spy, calls };
}

describe('indexCandles', () => {
  beforeEach(() => __resetHyperliquidForTests());
  afterEach(() => jest.restoreAllMocks());

  it('so velas com a CME aberta (fim de semana e pausa diaria saem), no coin do indice', async () => {
    const { calls } = fakeSource(H);
    const end = iso('2026-12-14T15:00:00Z'); // segunda 10h NY
    const candles = await indexCandles('NAS100', '1h', { startMs: end - 4 * 24 * H, endMs: end });
    expect(calls[0]).toMatchObject({ coin: 'xyz:XYZ100', interval: '1h' });
    expect(candles!.length).toBeGreaterThan(0);
    expect(candles!.every((c) => cmeOpen(c[0]))).toBe(true);
    // Sexta 17h NY (22:00Z) ate domingo 18h NY (23:00Z) fora.
    expect(candles!.some((c) => c[0] >= iso('2026-12-11T22:00:00Z') && c[0] < iso('2026-12-13T23:00:00Z'))).toBe(false);
    expect(candles!.every((c) => c[5] === 0)).toBe(true);
  });

  it('S&P 500 pelo xyz:SP500; indice sem fonte devolve null sem chamar a rede', async () => {
    const { calls } = fakeSource(H);
    await indexCandles('US500', '1h', { endMs: iso('2026-12-08T15:00:00Z'), count: 10 });
    expect(calls[0].coin).toBe('xyz:SP500');
    const before = calls.length;
    await expect(indexCandles('US30', '1h', { endMs: iso('2026-12-08T15:00:00Z'), count: 10 })).resolves.toBeNull();
    expect(calls.length).toBe(before);
  });

  it('diario pela sessao da CME (abre 18h da vespera, fecha 17h de NY), nunca pelo dia UTC', async () => {
    fakeSource(H, (t) => t / H); // preco = hora, para conferir abertura e fechamento
    const end = iso('2026-12-11T22:00:00Z'); // sexta, fechamento da semana
    const days = await indexCandles('NAS100', '1d', { endMs: end, count: 5 });
    expect(days).toHaveLength(5);
    // Sessao de segunda 07/12: abre domingo 06/12 18h NY (23:00Z), fecha segunda 17h NY (ultima vela 1h 16h NY = 21:00Z).
    const monday = days![0];
    expect(monday[0]).toBe(iso('2026-12-06T23:00:00Z'));
    expect(monday[1]).toBe(iso('2026-12-06T23:00:00Z') / H);
    expect(monday[4]).toBe(iso('2026-12-07T21:00:00Z') / H + 1);
    // A de sexta fecha na vela das 16h NY.
    expect(days![4][4]).toBe(iso('2026-12-11T21:00:00Z') / H + 1);
    // Cada sessao abre as 18h NY do dia anterior.
    for (const d of days!) expect(new Date(d[0]).getUTCHours()).toBe(23);
  });

  it('diario no horario de verao abre as 22:00Z', async () => {
    fakeSource(H);
    const days = await indexCandles('US500', '1d', { endMs: iso('2026-07-10T21:00:00Z'), count: 3 });
    expect(days!.map((d) => new Date(d[0]).toISOString())).toEqual([
      '2026-07-07T22:00:00.000Z', '2026-07-08T22:00:00.000Z', '2026-07-09T22:00:00.000Z',
    ]);
  });

  it('4h montado do 1h ja filtrado; semanal do 4h pela semana da sessao', async () => {
    const { calls } = fakeSource(H);
    const four = await indexCandles('NAS100', '4h', { endMs: iso('2026-12-10T15:00:00Z'), count: 6 });
    expect(calls.every((c) => c.interval === '1h')).toBe(true);
    // Blocos contados da abertura da sessao (18h NY = 23:00Z no inverno): 23, 03, 07, 11, 15, 19 UTC.
    expect(four!.every((c) => [23, 3, 7, 11, 15, 19].includes(new Date(c[0]).getUTCHours()))).toBe(true);
    jest.restoreAllMocks();
    __resetHyperliquidForTests();
    const weekly = fakeSource(4 * H);
    const weeks = await indexCandles('NAS100', '1w', { endMs: iso('2026-12-10T15:00:00Z'), count: 2 });
    expect(weekly.calls[0].interval).toBe('4h');
    // A semana da sessao abre domingo 18h NY.
    expect(weeks!.map((w) => new Date(w[0]).toISOString())).toEqual(['2026-11-30T00:00:00.000Z', '2026-12-07T00:00:00.000Z']);
  });

  it('Natal 2026: sem velas de 24/12 13h15 ET ate 27/12 18h ET; diario sem sessao de 25/12', async () => {
    fakeSource(H);
    const end = iso('2026-12-29T21:00:00Z');
    const hours = await indexCandles('NAS100', '1h', { startMs: iso('2026-12-22T00:00:00Z'), endMs: end });
    expect(hours!.some((c) => c[0] > iso('2026-12-24T18:00:00Z') && c[0] < iso('2026-12-27T23:00:00Z'))).toBe(false);
    // A vela das 13h ET de 24/12 (abre com a CME aberta) fica.
    expect(hours!.some((c) => c[0] === iso('2026-12-24T18:00:00Z'))).toBe(true);
    jest.restoreAllMocks();
    __resetHyperliquidForTests();
    fakeSource(H);
    const days = await indexCandles('NAS100', '1d', { endMs: end, count: 4 });
    expect(days!.map((d) => new Date(d[0]).toISOString())).toEqual([
      '2026-12-22T23:00:00.000Z', // sessao de 23/12
      '2026-12-23T23:00:00.000Z', // sessao de 24/12 (encurtada)
      '2026-12-27T23:00:00.000Z', // sessao de 28/12
      '2026-12-28T23:00:00.000Z', // sessao de 29/12
    ]);
  });

  it('Ano Novo 2027 e Sexta-feira Santa 2027 sem velas', async () => {
    fakeSource(H);
    const ny = await indexCandles('US500', '1h', { startMs: iso('2026-12-31T00:00:00Z'), endMs: iso('2027-01-04T15:00:00Z') });
    expect(ny!.some((c) => c[0] >= iso('2026-12-31T22:00:00Z') && c[0] < iso('2027-01-03T23:00:00Z'))).toBe(false);
    expect(ny!.some((c) => c[0] === iso('2026-12-31T21:00:00Z'))).toBe(true);
    jest.restoreAllMocks();
    __resetHyperliquidForTests();
    fakeSource(H);
    const gf = await indexCandles('NAS100', '1h', { startMs: iso('2027-03-24T00:00:00Z'), endMs: iso('2027-03-29T15:00:00Z') });
    expect(gf!.some((c) => c[0] >= iso('2027-03-25T21:00:00Z') && c[0] < iso('2027-03-28T22:00:00Z'))).toBe(false);
  });

  it('MLK 2027: parada das 13h as 18h ET e as velas do feriado entram no diario de terca, como na CME', async () => {
    fakeSource(H, (t) => t / H);
    const days = await indexCandles('NAS100', '1d', { endMs: iso('2027-01-20T22:00:00Z'), count: 3 });
    expect(days!.map((d) => new Date(d[0]).toISOString())).toEqual([
      '2027-01-14T23:00:00.000Z', // sexta 15/01
      '2027-01-17T23:00:00.000Z', // terca 19/01: abre domingo 18h ET
      '2027-01-19T23:00:00.000Z', // quarta 20/01
    ]);
    expect(days![1][4]).toBe(iso('2027-01-19T21:00:00Z') / H + 1);
    jest.restoreAllMocks();
    __resetHyperliquidForTests();
    fakeSource(H);
    const hours = await indexCandles('NAS100', '1h', { startMs: iso('2027-01-18T00:00:00Z'), endMs: iso('2027-01-19T00:00:00Z') });
    expect(hours!.some((c) => c[0] >= iso('2027-01-18T18:00:00Z') && c[0] < iso('2027-01-18T23:00:00Z'))).toBe(false);
  });

  it('medidor de peso por instancia: passou do teto do minuto, nao chama e devolve null', async () => {
    const { calls } = fakeSource(60_000);
    const end = iso('2026-12-08T15:00:00Z');
    let got: unknown = [];
    let n = 0;
    while (got !== null && n < 100) {
      got = await indexCandles('NAS100', '1m', { startMs: end - 4000 * 60_000, endMs: end });
      n++;
    }
    expect(got).toBeNull();
    expect(n * (20 + Math.ceil(4001 / 60))).toBeGreaterThan(HYPERLIQUID.perMinuteWeight);
    expect(calls.length).toBe(n - 1);
  });
});

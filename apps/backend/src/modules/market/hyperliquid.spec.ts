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

import { buildZoneScenarios, zonePlanRelation, zonesPrompt, zoneText, ZONES_SCHEMA } from './zone-scenarios';

const zone = (low: number, high: number, chart = 1, what = 'compra forte há 3 dias', price = 4350) => ({
  chart, low, high, position: low > price ? 'above' : high < price ? 'below' : 'inside', what, reaction: 'pavio longo e fechamento acima da zona', breakout: 'fechamento abaixo com corpo cheio',
});
const charts = [
  { chart: 1, top: 4400, bottom: 4300, spanDays: 2 },
  { chart: 2, top: 4500, bottom: 4100, spanDays: 20 },
];

describe('buildZoneScenarios', () => {
  const plan = { state: 'WATCH', direction: 'long' as const };

  it('keeps zones inside the visible range, nearest first, at most 3', () => {
    const out = buildZoneScenarios({
      charts,
      lastPrice: 4350,
      zones: [zone(4200, 4210, 2), zone(4320, 4330), zone(4380, 4390), zone(4440, 4450, 2)],
    }, plan, 4350)!;
    expect(out.zones.map((z) => [z.low, z.side])).toEqual([[4320, 'below'], [4380, 'above'], [4440, 'above']]);
    expect(out.nearest).toEqual({ reaction: 'pavio longo e fechamento acima da zona', breakout: 'fechamento abaixo com corpo cheio', plan: 'behind' });
    expect(out.needsHigherTimeframe).toBe(false);
  });

  it('drops a zone outside the chart it came from', () => {
    const out = buildZoneScenarios({ charts, lastPrice: 4350, zones: [zone(4250, 4260, 1), zone(4320, 4330, 3)] }, plan, 4350);
    expect(out).toBeNull();
  });

  it('drops everything when the last price is outside the main chart range', () => {
    const out = buildZoneScenarios({ charts, lastPrice: 4600, zones: [zone(4320, 4330)] }, plan, 4350);
    expect(out).toBeNull();
  });

  it('asks for a higher timeframe when every print covers less than 3 days', () => {
    const out = buildZoneScenarios({ charts: [{ chart: 1, top: 4400, bottom: 4300, spanDays: 1 }], lastPrice: 4350, zones: [] }, plan, 4350)!;
    expect(out).toEqual({ zones: [], nearest: null, needsHigherTimeframe: true });
  });

  it('skips overlapping zones and empty text', () => {
    const out = buildZoneScenarios({
      charts,
      lastPrice: 4350,
      zones: [zone(4320, 4330), zone(4325, 4335), { ...zone(4370, 4375), what: '  ' }],
    }, plan, 4350)!;
    expect(out.zones).toHaveLength(1);
  });

  it('drops everything when the read price is on another scale (3.655 read as thousands)', () => {
    const out = buildZoneScenarios({ charts: [{ chart: 1, top: 3.728, bottom: 3.632, spanDays: 5 }], lastPrice: 3.655, zones: [zone(3.644, 3.649, 1, 'x', 3.655)] }, plan, 3654.95);
    expect(out).toBeNull();
  });

  it('drops a zone wider than 1.5% of the price', () => {
    const out = buildZoneScenarios({ charts, lastPrice: 4350, zones: [zone(4200, 4300, 2), zone(4320, 4330)] }, plan, 4350)!;
    expect(out.zones.map((z) => z.low)).toEqual([4320]);
  });

  it('drops a zone whose declared position does not match the price', () => {
    const out = buildZoneScenarios({ charts, lastPrice: 4350, zones: [{ ...zone(4320, 4330), position: 'above' }, zone(4380, 4390)] }, plan, 4350)!;
    expect(out.zones.map((z) => z.low)).toEqual([4380]);
  });

  it('ignores junk', () => {
    expect(buildZoneScenarios(null, plan, 4350)).toBeNull();
    expect(buildZoneScenarios({ charts: 'x', zones: 3 }, plan, 4350)).toBeNull();
  });
});

describe('zonePlanRelation', () => {
  it('relates the zone to the recorded plan', () => {
    expect(zonePlanRelation('below', 'ENTER_NOW', 'long')).toBe('behind');
    expect(zonePlanRelation('above', 'ENTER_NOW', 'long')).toBe('ahead');
    expect(zonePlanRelation('above', 'WATCH', 'short')).toBe('behind');
    expect(zonePlanRelation('below', 'WATCH', 'short')).toBe('ahead');
    expect(zonePlanRelation('at', 'WATCH', 'short')).toBe('behind');
    expect(zonePlanRelation('below', 'NO_TRADE', 'long')).toBe('none');
    expect(zonePlanRelation('below', 'WATCH', 'neutral')).toBe('none');
  });
});

describe('zone text', () => {
  it('removes dashes and caps the length on a word', () => {
    expect(zoneText('compra forte — há 3 dias', 90)).toBe('compra forte, há 3 dias');
    const long = zoneText('palavra '.repeat(40), 50);
    expect(long.length).toBeLessThanOrEqual(53);
    expect(long.endsWith('...')).toBe(true);
  });

  it('prompt never asks for a direction or the word signal in the output', () => {
    const p = zonesPrompt('Portuguese (Brazil)');
    expect(p).toContain('Portuguese (Brazil)');
    expect(p).toContain('never use the word signal');
    expect(Object.keys(ZONES_SCHEMA.properties)).toEqual(['charts', 'lastPrice', 'zones']);
  });
});

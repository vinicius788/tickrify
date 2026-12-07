/**
 * Calendario por ativo (07/12/2026): todo nome de Nasdaq e S&P 500 cai nos
 * eventos de USD (antes NASDAQ virava "NAS"/"DAQ" e nunca via evento). Cripto,
 * forex, ouro e B3 seguem como eram. Sem rede: o cache do servico e preenchido.
 */
import { EconomicCalendarService } from './calendar.service';

const REF = new Date('2026-12-08T13:00:00Z');
const events = [
  { title: 'CPI m/m', country: 'USD', date: '2026-12-08T08:30:00-05:00', time: '8:30am', impact: 'High' },
  { title: 'German ZEW', country: 'EUR', date: '2026-12-08T10:00:00-05:00', time: '10:00am', impact: 'Medium' },
  { title: 'BoJ Outlook', country: 'JPY', date: '2026-12-08T19:00:00-05:00', time: '7:00pm', impact: 'High' },
];

function service(): EconomicCalendarService {
  const svc = new EconomicCalendarService();
  (svc as unknown as { cache: unknown }).cache = { data: events, fetchedAt: Date.now() };
  return svc;
}

const countries = async (symbol: string) => [...new Set((await service().getEventsForSymbol(symbol, REF)).events.map((e) => e.country))].sort();

describe('calendario: moedas por ativo', () => {
  it.each(['NASDAQ', 'NAS100', 'US100', 'USTEC.cash', 'NQ1!', 'MNQZ2026', 'NQ100.Z6', 'US500', 'SPX', 'SPX500', 'ES1!', 'MES'])(
    'indice %s ve os eventos de USD',
    async (symbol) => {
      expect(await countries(symbol)).toEqual(['USD']);
    },
  );

  it.each([
    ['BTCUSDT', ['USD']],
    ['XAUUSD', ['USD']],
    ['EURUSD', ['EUR', 'USD']],
    ['USDJPY', ['JPY', 'USD']],
    ['WINZ25', ['USD']],
    ['PETR4', ['USD']],
    // Outros indices seguem em USD, como ja saiam (moeda local fica para decisao do dono).
    ['GER40', ['USD']],
    ['JP225', ['USD']],
  ])('%s segue igual: %p', async (symbol, expected) => {
    expect(await countries(symbol)).toEqual(expected);
  });
});

/* global fetch, AbortSignal, console, process */
// Market chat: confere, DE DENTRO do servidor (Render Shell), que a Binance responde
// pelo host que o chat usa. Uso: node apps/backend/scripts/check-binance-spot.js
// Sai com codigo 1 se algum ativo/tempo grafico falhar.
const HOST = 'https://data-api.binance.vision';
const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'];
const TFS = ['15m', '1h', '4h', '1d', '1w'];

async function one(symbol, tf) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${HOST}/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=500`, { signal: AbortSignal.timeout(5000) });
    const rows = res.ok ? await res.json() : [];
    return { symbol, tf, status: res.status, velas: Array.isArray(rows) ? rows.length : 0, ms: Date.now() - t0 };
  } catch (err) {
    return { symbol, tf, status: err.name, velas: 0, ms: Date.now() - t0 };
  }
}

(async () => {
  const out = [];
  for (const s of SYMBOLS) out.push(...(await Promise.all(TFS.map((tf) => one(s, tf)))));
  console.table(out);
  const bad = out.filter((r) => r.status !== 200 || r.velas < 200);
  const ms = out.map((r) => r.ms).sort((a, b) => a - b);
  console.log(`p50 ${ms[Math.floor(ms.length / 2)]} ms, p90 ${ms[Math.floor(ms.length * 0.9)]} ms, falhas ${bad.length} de ${out.length}`);
  process.exit(bad.length ? 1 : 0);
})();

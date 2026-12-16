/* global fetch, AbortSignal, console, process */
// Market chat: confere, DE DENTRO do servidor (Render Shell), a chave e o modelo da
// Anthropic com uma chamada minima (16 tokens, ~US$ 0,0001). Nao cobra Tick, nao toca
// no banco e nunca imprime a chave. Uso: node /app/apps/backend/scripts/check-anthropic-chat.js
const MODEL = 'claude-haiku-5-5'; // o mesmo de MARKET_CHAT_RULES.model
const key = process.env.ANTHROPIC_API_KEY || '';

(async () => {
  console.log(`ANTHROPIC_API_KEY: ${key ? 'presente' : 'AUSENTE'} | modelo: ${MODEL}`);
  if (!key) process.exit(1);
  const t0 = Date.now();
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 16,
        thinking: { type: 'disabled' },
        messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
      }),
      signal: AbortSignal.timeout(20000),
    });
    const body = await res.json().catch(() => ({}));
    const ms = Date.now() - t0;
    if (!res.ok) {
      console.log(`FALHOU http ${res.status} em ${ms} ms | tipo=${body?.error?.type} | msg=${body?.error?.message}`);
      process.exit(1);
    }
    const text = (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    console.log(`OK http ${res.status} em ${ms} ms | modelo=${body.model} | resposta="${text}" | tokens in=${body.usage?.input_tokens} out=${body.usage?.output_tokens}`);
  } catch (err) {
    console.log(`FALHOU rede em ${Date.now() - t0} ms | ${err.name}: ${err.message}`);
    process.exit(1);
  }
})();

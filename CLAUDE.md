# Tickrify: CLAUDE.md

> **Enxugado em 23/11/2026** (era 212 KB, ~55 mil tokens lidos em toda sessao).
> A versao completa, com todo o detalhe de cada feature, cada pendencia antiga e o
> historico de jun a 23/11/2026, esta sem cortes em
> `_local/CLAUDE-historico-ate-2026-11-23.md` (gitignored) e no git. A anterior,
> de jun a 24/09, em `_local/CLAUDE-historico-ate-2026-09-25.md`.
> **So abra o arquivo historico quando o assunto pedir** (grep pelo termo, nunca
> ler inteiro).
>
> **Como manter este arquivo (curto de proposito):**
> - Ele e lido inteiro em TODA sessao. Cada linha custa limite do dono. Entra so
>   regra, estado atual e pendencia viva. Detalhe de implementacao mora no codigo
>   e no historico do git.
> - Feature nova: no maximo 5 linhas na secao 3 (o que e, onde mora, chave/estado).
> - Item fechado: sai da secao 6 no MESMO commit. Nao existe mais "historico
>   resumido" aqui: o git log e o historico.
> - Pendencia: uma linha, com data e o que falta. Medicoes longas vao para `_local/`.
> - Estado de ambiente (env var, painel, terceiro) so vale se foi LIDO no painel.
>   Este arquivo ja errou tres vezes (`CLERK_SECRET_KEY`, `ENABLE_QUICK_GROUNDING`,
>   `RESEND_API_KEY`).
> - Auditoria, relatorio ou plano de fora: cruze com as secoes 3, 5 e 6 ANTES de
>   abrir codigo (ja custou duas sessoes reconferindo trabalho pronto).

---

## 1. Regras de trabalho do Claude (ler antes de tudo)

### 1.0 Motor e IA: PROIBIDO mexer sem autorizacao do dono (permanente, 30/11/2026)

O dono considera o motor pronto ("copiloto verdadeiramente bom, pegando
operacoes"). Sem pedido explicito dele NA HORA, nao se altera nada de:
motor e regras de decisao (`entry-engine.ts`, `signal-decision.ts`,
`resolveVote`, `filter-*`, `plan-engine.ts`, `trade-plan-validator.ts`),
leitores, modelos, prompts e schema (`modules/ai/**`, `modules/prompt/**`,
`vision-model.ts`, `openai-params.ts`, `engine-contract.ts`), caminho de
analise do worker (`worker/ai.worker.ts` fora dos alertas), velas/grounding,
guardas (news guard, print velho), `ask_analysis`, rastreador, sweeper e
`/accuracy`. Isso inclui "melhoria pequena", refactor, troca de modelo,
timeout ou texto que vai ao modelo. Funcionalidade nova fica POR CIMA do
resultado gravado, sem mudar o que o motor decide. Achou bug no motor:
relatar e esperar.

### 1.1 Nao encher o repo de arquivo (permanente)

1. Arquivo novo no repo so se for **codigo que roda** (`.ts`, `.tsx`, `.sql`,
   config, migracao). Arquivo que nao e codigo: **nao crie, pergunte.**
2. Documento (plano, relatorio, analise, handoff) vai para `_local/` (gitignored)
   ou no chat. **Prompt para outro Claude vai SEMPRE no chat, nunca vira arquivo,
   nem em `_local/`.**
3. Nada de `RESUMO.md`, `HANDOFF.md`, `PLANO_X.md`, `NOTES.md`, README novo.
4. Arquivo de codigo novo precisa de justificativa (por que nao cabe num
   existente). Preferir editar a criar.
5. O `.gitignore` bloqueia `.md`/`.png`/`.csv`/`.xlsx`/`.pdf` na raiz, `_local/`
   e pastas de rascunho. Precisar desligar isso = fazendo a coisa errada.

`docs/` fica so com doc tecnica (ENV_VARIABLES, PROMPTS, runbooks).

### 1.2 Nao deixar codigo morto (permanente)

1. **Quem tira o uso, tira o codigo**, na MESMA mudanca: endpoint, service, hook,
   tipo, DTO, chave de i18n (6 idiomas), mock, dependencia, env documentada.
2. Nada de casca "para nao quebrar import"; codigo comentado, flag sem leitor,
   `console.log` de depuracao e helper duplicado nao entram. Log de operacao
   (`[funnel]`, `[Metrics]`, `[Cost]`, boot) fica.
3. **Antes de apagar, confirme**: busca no repo INTEIRO (frontend, backend,
   worker, scripts, `public/`, workflows, Dockerfile, imports dinamicos), quem
   chama de FORA (Stripe, crons, Actions), se dependencia e peer/runtime. Depois:
   typecheck, lint, testes e build dos DOIS lados.
4. Env var sem uso: listar para o dono remover no painel. Claude nao remove.
5. **Sem feature flag para o dono ligar** (decisao dele): decidir, medir, soltar
   para todos. Chave de /admin so para coisa que pode precisar de pausa de
   emergencia (e-mails, por exemplo).

### 1.3 Portoes e limites do ambiente

- **Portao: `pnpm check` na raiz** (frontend `tsc -b --force` + `vitest run
  --environment jsdom` + build). Backend: `pnpm test` (jest) e `tsc --noEmit` em
  `apps/backend`. **O build do Render NAO checa tipo** (14/09: backend que nao
  compilava ficou ~3h no ar).
- Teste do backend nao sai da maquina: `apps/backend/jest.setup.js` zera as chaves de
  IA (o Prisma le o `.env` local) e recusa `fetch` externo. Antes, o adapter chamava a
  Anthropic de verdade em todo `pnpm test` (25/11).
- Gancho `pre-push` (`.githooks/pre-push`) roda tudo isso; liga com
  `git config core.hooksPath .githooks`. `--no-verify` so com motivo (Actions do
  repo privado: 2.000 min/mes).
- **Extensao (`extension/`, npm proprio, fora do pnpm):** `npm run typecheck`,
  `npm test`, `npm run build`. Nunca `pnpm install` la dentro; nunca `wxt build`.
- O dono nao roda build local: codigo certo na primeira. Typecheck do frontend
  antes de entregar, sempre.
- **VM do Claude:** funcionam `./node_modules/.bin/tsc`, `eslint`,
  `vitest run --environment jsdom` (nunca `vitest` cru). `vitest` e `vite build`
  rodam com os binarios Linux fora do repo: `npm i --no-save @esbuild/linux-arm64@0.25.12
  @rollup/rollup-linux-arm64-gnu@4.60.0` em `/tmp/rnative` e
  `ESBUILD_BINARY_PATH=/tmp/rnative/node_modules/@esbuild/linux-arm64/bin/esbuild NODE_PATH=/tmp/rnative/node_modules`
  (build com `--outDir /tmp/...`). NAO funcionam `prisma generate`, `npx`. A pasta montada nao deixa apagar.
- Erro de tipo de coluna nova = Prisma Client velho; o dono roda
  `npx prisma generate` em `apps/backend`.
- Validar `prerender.mjs`/`geo-body.mjs` sem `vite build`: copiar `scripts/`,
  `src/lib/seo-routes.json` e um `index.html` para pasta temporaria e rodar
  `node scripts/prerender.mjs` duas vezes (nao pode contaminar).
- **Mexeu em dependencia ou infra:** imagem Docker de `git archive HEAD` +
  Postgres/Redis descartaveis, `RUN_MIGRATIONS_ON_START=true`, env falsas para
  `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `OPENAI_API_KEY`. Conferir
  `engines.node` contra `node:20-alpine` (supabase-js fixado em 2.100.1).

### 1.4 Git na maquina do dono

- O dono roda `git add/commit/push`. Comando de terminal em UMA linha, marcado.
- O sandbox nao apaga arquivo: comando git que toca o index deixa
  `.git/index.lock`. Usar `git --no-optional-locks status --porcelain` e avisar
  (`rm -f ~/dev/tickrify/.git/index.lock`).
- Nunca `git add -A` sem olhar o que vai junto.
- Push rejeitado sem motivo = `calendar-mirror.yml` commitou:
  `git pull --rebase --autostash origin main && git push`.
- Commits pequenos e reversiveis. Nunca segredo em doc, commit ou log.

### 1.5 Producao, paineis e dados

- Escrever no banco de producao esta fora do alcance do Claude: entregar SQL
  pronto (id preenchido + comando de desfazer) para o SQL Editor do Supabase.
- Nada que altera producao, cobranca, ou e publico/irreversivel sem o dono
  confirmar na hora (salvar env no Render redeploya; opcoes da Stripe de mao unica).
- **Ler bundle em producao:** WebFetch le so ~185 KB. Usar
  `curl -s "https://tickrify.com/assets/$(curl -s https://tickrify.com | grep -o 'index-[A-Za-z0-9_-]*\.js' | head -1)" | grep -c "<string>"`
  com uma string de controle. Botao "sumido" costuma ser cache (`Cmd+Shift+R`).
- Formulario React que resiste a automacao: setter nativo do `HTMLInputElement`
  + eventos `input`/`change` com `bubbles: true`.
- Responsividade: iframe de largura fixa (`resize_window` nao muda `innerWidth`).
- PageSpeed mobile varia ~17 pontos: rodar 3 na interface `pagespeed.web.dev`.
- Rotulo de painel: extrair do DOM, nunca do screenshot.

---

## 2. O produto

- **Tickrify:** SaaS freemium de analise de grafico com IA. Sobe o print, recebe
  Enter now / Watch / No trade com plano (entrada, stop, alvos) quando ha.
  "A second opinion, not signals." Copiloto: a decisao e do trader. North Star =
  assinantes pagos / MRR. Global, em ingles.
- **Plano unico:** US$ 29/mes, US$ 290/ano ou US$ 7,99/semana. Saldo volta a 200
  ticks por mes (25 por semana no semanal), nao acumula. Quick = 1 tick, deep = 3.
  Na UI se fala em "analyses". Price sempre o de USD; EUR/GBP/JPY/CAD/AUD pelas
  `currency_options` do mesmo price (3.3). Adaptive Pricing NAO converte (conta BR).
- **Gratis:** trial de 3 dias sem cartao (`TRIAL_MODE` LIGADO desde 14/10): 3/2/2
  analises, ate 7 dias. Bonus de opiniao: +3 analises, uma vez.
- **Cupons:** EARLY35 saiu do site e do checkout em 23/11 (ninguem assinou com ele
  desde out). Desconto so do afiliado (link, vinculo ou codigo dele) ou FOUNDER15
  (Founding Member de Natal: codigo `CHRISTMAS`, US$ 14,99 travado, ate 31/12, ver 6.2).
- **Assinantes:** poucos (3 em set/26, 1 semanal em 05/10). Conta do dono =
  `manual_owner_1` no banco: **toda contagem filtra
  `WHERE "stripeId" NOT LIKE 'manual_%'`.**
- **Aquisicao:** organico via ChatGPT (tombou em 24/10). Anuncios de set/26 deram
  0 assinantes. O que converte e USO: `/try` -> analise -> limite -> paywall.
- **Contas:** Bing Webmaster e Google Ads (489-869-2148) em `tickrify@gmail.com`;
  Search Console na conta pessoal; suporte `support@tickrify.com` (Zoho).

---

## 3. Estado atual (o que esta no ar)

Detalhe completo de cada item: `_local/CLAUDE-historico-ate-2026-11-23.md`.

### 3.1 Stack e infra

- **Frontend:** Vite + React 19 + Clerk + React Router 7 + TanStack Query, Vercel
  (`tickrify-frontend`). Monorepo pnpm (pnpm 10.12.4 no Dockerfile).
- **Backend:** NestJS + Prisma no Render (`srv-d6o0b5nafjfc73ap4270`, plano pago,
  nao hiberna, 2 instancias). Supabase (us-west-2, plano gratis, schema `tickrify`
  nao exposto na API; "auto expose" DESLIGADO desde 23/11). Redis (BullMQ).
- **Worker embutido** no mesmo conteiner (`infra/docker-entrypoint.sh`,
  `RUN_EMBEDDED_WORKER` padrao true). Nunca rodar sweeper/monitor em outro lugar
  sem desligar o embutido.
- **Migracoes:** `RUN_MIGRATIONS_ON_START=false`. Coluna nova = migracao Prisma
  **e** `ADD COLUMN IF NOT EXISTS` no `onModuleInit`. Indice/constraint/rename =
  SQL manual entregue ao dono. Varias tabelas novas existem so por SQL, FORA do
  `schema.prisma` (UserTrial, TradeState, SetupAlert, AnalysisTrack, MarketCandle,
  UserTelegram, UserWatchAsset, UserFeedback etc.). Campo novo no `schema.prisma`
  so DEPOIS da coluna existir em producao.
- **i18n:** `apps/frontend/src/lib/i18n/{pt,en,es,fr,de,ja}.ts`, tipo vem do
  `pt.ts`. So o ingles e indexavel.
- **E-mail:** Resend (`noreply@`, gratis = 100/dia para TUDO). Todo envio loga
  `[mail] Enviado kind=...`. Recusa tira a marca (tenta de novo). Ciclo de vida em
  `modules/mail/lifecycle-email.ts` (max 1 por pessoa em 20h, descadastro por HMAC).
  Chaves lidas em 12/11: ligadas `EMAIL_ACTIVATION_NUDGE`, `EMAIL_CHECKOUT_RECOVERY`,
  `EMAIL_CHECKOUT_WINBACK`, `EMAIL_SECOND_ANALYSIS_NUDGE`, `EMAIL_SETUP_ALERTS`,
  `EMAIL_TRIAL_SEQUENCE`, `EMAIL_PAYMENT_FAILED`, `CHAT_EMAIL_NOTIFY`,
  `TELEGRAM_SETUP_ALERTS`; desligada `EMAIL_CANCELLATION_CONFIRM`.
  Novas em 02/12 (padrao desligada = dry-run, ninguem leu no painel): `EMAIL_MONTHLY_RECAP`,
  `EMAIL_WEEKLY_DIGEST`.
- **Actions:** CI, `calendar-mirror.yml` (6h), `backup.yml` (diario), `indexnow.yml`.

### 3.2 Motor de IA

- **Motor pelas velas + tres leitores (23/11, PR #66) com regras
  `filter-2026-11-25` (`result.engine.rules`; antes `filter-2026-11-23`, PR #69).** `ENGINE_VERSION` mora so
  em `modules/ai/engine-contract.ts` (segue 4.0.0; o marcador do motor novo e
  `result.engine.vote`).
  - Vies pelas velas em `common/utils/entry-engine.ts` (`BIAS_RULES`,
    `isStrongBias`), decisao em `decideFromCandles` (`signal-decision.ts`).
  - **Escada de tempos** (`timeframeLadder`): 1m->15m, 5m->1h, 15m/30m->4h,
    1h->1d, 4h->1w.
  - **Leitores:** 2x `AI_MODEL_QUICK` (gpt-5.6-luna, esforco low) + 1x Haiku 5.5
    (`ANTHROPIC_API_KEY`). Maioria antecipada; o 3o tem 6 s. Voto em `resolveVote`:
    sem maioria so vies FORTE desempata, senao No trade (`no_majority`).
    ENTER_NOW so com 2 leitores na mesma direcao ou 1 + vies forte. Codigo nunca
    promove para ENTER_NOW. Filtro de tendencia (`against_trend`). Plano anterior
    do setup so prende com maioria ou vies forte (`priorBinding`).
  - **filter-2026-11-25:** leitor usado com NO_TRADE limita o estado final a WATCH,
    mesmo com vies forte (`capWatch` em `resolveVote`). Replay 23/11: ENTER_NOW 15% -> 12,5%.
  - **Prosa e checklist do leitor que bate com a decisao final** (`pickDisplayReader`,
    `result.engine.displayReader`); null = tela so com o `codeSummary` e "Readers disagreed".
  - IA preenche `read` (direcao + veto com motivo). Entrada pelo plano da IA se o
    validador aceita; senao `chooseEntry` (agora / recuo / rompimento; stop no
    swing a 1 ATR+, risco 0,5 a 2 ATR, TP1 a 1R+, teto 1,5R). Rompimento = WATCH
    `breakout_close`. Grava `candleBias`, `entryPlan`, `codeSummary` (resumo
    montado pelo codigo), `engine.readers`, `engine.vote`.
  - Anthropic: sem os 4 campos de pixel (`ANTHROPIC_UNUSED_ANALYSIS_FIELDS`);
    recusa = 1 tentativa com schema em texto.
  - Sem velas: caminho antigo (`dataMode: print`, niveis do modelo).
  - Custo ~US$ 0,0077/analise; p50 ~15 s, p90 ~19 s. **Limite do dono: nao passar
    muito de 20 s.**
  - Pergunta sobre a analise (`ask_analysis`): ~US$ 0,0002 no Haiku 5.5, ~US$ 0,0008
    no gpt-5.6-luna (estimado pela tabela, ~1,1k tokens de entrada). Sem tick.
- **Velas reais (REAL DATA):** armazem `modules/market/candle-store.ts`
  (`MarketCandle`). Cripto Binance -> data-api.binance.vision -> OKX (aceita
  sufixo de corretora); forex/metal Twelve Data; B3 brapi; Nasdaq-100 e S&P 500
  Hyperliquid. **Outros indices, acoes, petroleo e futuros fora de NQ/ES NAO tem
  fonte** (sem grounding, sem alerta).
- **Indices (07/12, `modules/market/hyperliquid.ts`, unico caminho):** `xyz:XYZ100` e `xyz:SP500`
  (seguem o indice a vista); nomes por `canonicalIndex` (analysis-normalizer). So velas com a CME aberta
  (`cmeOpen`, NY pelo Intl); diario pela sessao CME, 2h/4h/6h do 1h, semanal do 4h. Peso:
  500/min por instancia (teto 1200/IP). CME fechada = `market_closed`; sem preco no print = `price_unreadable`.
  - Feriados por regra (`cmeYear`, sem lista por ano; conferido no calendario da CME de 2026/2027): Ano Novo,
    Sexta-feira Santa e Natal sem pregao; MLK, Presidents, Memorial, Juneteenth, 4 de julho, Labor Day e
    Thanksgiving param as 13h ET e as velas vao para o proximo dia de pregao; 24/12 e a sexta do Thanksgiving
    fecham 13h15 ET. Sabado vale na sexta, domingo na segunda (Ano Novo no sabado nao passa para a sexta).
  - Offset aditivo (`fitIndexPrice` no adapter) = preco do print - ultimo fechamento, gravado em
    `groundingStats.priceOffset`; velas somadas ANTES do motor. Faixa esperada: 0 no a vista/CFD, 0 a 1,5% no
    futuro; fora por mais de 3 ATR = print velho. Alerta, monitor, rastreador e Vigiando somam o mesmo offset
    (lido da analise por SQL); indice sem offset nao tem alerta. My assets usa o preco da fonte (`reference`).
  - Calendario: todo indice em USD (GER40/UK100/JP225 tambem, decisao do dono). Balanco de empresa NAO entra.
- **Twelve Data = cota compartilhada** (`modules/market/twelve-data.ts`, unico
  caminho): gratis 800/dia e 8/min, licenca "internal non-display". Medidor no
  Redis por prioridade (analise 550, monitor 200, resto sweeper). Toda URL pede
  `timezone=UTC` (bug de fuso corrigido em 09/11 14:09:48 UTC). Scripts de
  medicao so com `TWELVE_DATA_API_KEY_EXPERIMENTS`, nunca a chave de producao.
- **Leitura do ativo:** `extractSymbol` com modelo do quick, detalhe alto, teto
  20 s; etapa de dados inteira 25 s. Motivo de "sem velas" sempre gravado em
  `groundingStats`. Dica de ativo do usuario (`applyAssetHint`) so preenche o que
  a imagem nao mostrou.
- **Guardas:** news guard (evento High -15/+45 min = WATCH), print velho
  (`detectStaleChart`, mostra "Historical chart").
- **Perfis de risco** (Conservador/Equilibrado/Arriscado) fixos: validador roda 3x
  na mesma resposta (`PROFILE_GATES` em `plan-engine.ts`); a pessoa ve o dela.
- **Medicao:** rastreador `worker/analysis-tracker.ts` (`AnalysisTrack` e
  `AnalysisProfileTrack`, a cada 30 min) e fonte do motor atual; sweeper
  (48h, velas de 30m, regra `stop_only` desde 20/10) so do motor antigo. Revisao
  mensal: `replay-variants.ts --review` (ENTER_NOW n >= 30: R >= -0,05 mantem,
  R <= -0,15 desliga). Corte de ouro/forex: so depois de 09/11 14:09:48 UTC.
  - **Fila do rastreador (07/12):** de 30/11 a 07/12 parou calado (20 mais antigas por volta; ouro sem cota travava cripto e NO_TRADE). Agora uma raia por classe (cripto 6, fx 3, indice 3 por volta, em paralelo), sem plano grava direto, espera crescente 30 min a 6h em `AnalysisTrackAttempt` (SQL no boot + migracao `20261207120000_analysis_track_queue`), reserva entre as 2 instancias, teto 40 tentativas ou 20 dias = `skipped` `no_candles`. Twelve Data so `sweeper`, 1 pedido a cada 15 s, ate 12 por volta, armazem primeiro; principal e perfis dividem as velas.
  - Log `[tracker] volta:` sempre; `tracker` no /health (ops token, `alert` = pendente com janela fechada ha mais de 24h) e aviso "Rastreador atrasado" na aba Motor.
  - `AnalysisTrack.dirStretched`: tempo de direcao esticado na hora da analise (regra do `stretched` nas 119 velas fechadas), lido do armazem nas primeiras 6h; fora disso so cripto/indice buscam, forex/metal fica null (sem gastar cota). Evento High nas 2h seguintes NAO da para medir: a analise grava so o status do calendario, nao os eventos.
- **Arquivo de noticias e calendario (07/12, `modules/calendar/market-archive.ts`, SO GRAVA, a analise nao le):** job no worker, uma volta por hora (reserva pela hora entre as 2 instancias, todo erro contido, timeout de 20 s em toda chamada). `CalendarEventArchive` = eventos High/Medium do `getEventsForSymbol` (instancia propria do servico), chave moeda + titulo + horario. `MarketBriefing` = por hora e classe (`crypto`, `us_equities`, `usd_gold`) ate 5 manchetes do GDELT DOC 2.0 (1 pedido a cada 7 s; termos: citar GDELT Project com link) + 1 chamada ao Haiku 5.5 sem raciocinio (~US$ 0,0002, teto US$ 0,02/dia). Sem manchete, sem chave, teto ou erro = `risk` null com `reason`. Log `[briefing] volta:`; bloco na aba Motor do /admin. Tabelas por SQL no boot + migracao `20261207180000_market_archive`.
- **Confianca fora da tela desde 30/09** (descalibrada ~30 pontos). Nao voltar sem
  calibracao medida. R/R principal = TP1.
- **`/accuracy` com tres registros** (`current` = com `engine.vote`, `v11` =
  03/11 a 23/11, `previous` = sweeper), nunca somados; derivado so com n >=
  `MIN_N_TO_PUBLISH`. So a AccuracyPage e o prerender leem a rota.
- **Provedor:** toda chamada a modelo passa por `vision-model.ts` (`AI_PROVIDER`,
  contingencia automatica com as duas chaves).
- **Timeouts acoplados:** backend `AI_ANALYZE_TIMEOUT_MS=120000`; frontend
  `ANALYZE_TIMEOUT_MS` 150 s, `POLL_TIMEOUT_MS` 300 s. Nunca mexer em um sem o outro.

### 3.3 Pagamentos (Stripe)

- **Moeda fixa `usd` no servidor** (fronteira de seguranca, nao reverter). Moeda
  local so pelas `currency_options` do price de USD (cadastradas 17/11 via
  `prices.update` no Shell do Render; o painel nao edita). Site escolhe pelo fuso
  (`detectChargeCurrency`); servidor so usa se o price tiver a opcao.
- **Webhook na API `2025-07-30.basil`:** assinatura da fatura em
  `parent.subscription_details` (`invoiceSubscriptionRef`). Campo novo do payload:
  conferir no formato basil.
- **Idempotencia:** `StripeWebhookEvent` por `event.id`; estado sempre RELIDO na
  Stripe; credito com chave `allowance:<assinatura>:<inicio da janela>`.
  **NAO reenviar `invoice.payment_succeeded` antigos pelo painel.**
- Checkout: cartao, Apple Pay, Google Pay, Link; `billing_address_collection: auto`.
  Recusas sao quase todas falta de saldo. Abandono e o buraco, nao bug.
- Portal criado por API (`ensurePortalConfiguration`, cancelar no fim do periodo,
  sem troca de plano). Ex-assinante = modo leitura.
- Afiliados (`modules/affiliates`): pedido com codigo escolhido (cupom e `?ref=`),
  aviso ao support@ (teto 10/h); aprovar no /admin so libera se a Stripe criar o
  promotion code no cupom de `STRIPE_AFFILIATE_COUPON_ID`; boas-vindas 1x
  (`affiliate_welcome_sent`) no idioma do perfil. 20% por 12 meses, saque manual.
- Kit e previa (02/12): /affiliates mostra a bio e o post ao vivo com o @ e o codigo digitados e manda o codigo
  para `/affiliate?code=`; afiliado ACTIVE tem "Your post kit" (`buildAffiliateCard`/`buildAffiliateCaption` em
  `lib/share-card.ts`, imagem e video nos 3 formatos, 3 legendas). Eventos `affiliate_apply_clicked`,
  `affiliate_kit_shared`, `affiliate_caption_copied`. Taxa de comissao segue fora da pagina publica.
- Pacotes avulsos removidos; se voltarem, separar saldo comprado do reset mensal.
- **Indique e ganhe** (02/12, `modules/referrals`): todo usuario tem codigo (`ReferralCode`) e link `/?ref=`; entra pelo mesmo `/affiliates/track` e `/claim`, NUNCA vira cupom; afiliado ACTIVE fica fora e vence o vinculo. Tabelas `ReferralCode`/`UserReferral` por SQL no boot + migracao `20261202120000_user_referral`.
  - 1 mes gratis quando: soma paga (sem imposto, USD) >= mensal de lista, 14 dias sem reembolso/disputa e analises em 5 dias UTC. Varredura `runReferralSweep` no worker embutido a cada 6 h (log `[referral]`), tudo relido na Stripe.
  - Credito = customer balance na moeda do cliente, `min(mes dele, mensal de lista)`, chave `referral-reward:<id>` + metadata `referralId`. Sem assinatura fica EARNED; teto 12 por ano UTC. Reembolso/disputa antes do credito cancela.

### 3.4 Analytics

- **PostHog:** backend e fonte da verdade (distinctId = id do Clerk). Cookieless
  sem aceite (depende do "Enable cookieless tracking" ligado no painel; sem pais,
  usar `$timezone`). Testar pela rede ou chave `ph_*`, nunca `window.posthog`.
- Funil: `signup_completed`, `free_analysis_started/completed` (com `symbol` e
  `timeframe` canonicos), `free_quota_exhausted`, `checkout_*`,
  `subscription_created`, `payment_succeeded/failed`, `trial_*`. Ativacao: somar
  `analysis_started` OU `free_analysis_started` (o do servidor so existe desde 21/09).
- Filtro de usuarios internos por e-mail ligado; 4 alertas de trafego por e-mail.
- Consultar: `POST /api/projects/473872/query/` (HogQL) logado em us.posthog.com.
- Meta Pixel, GA4 (`G-SME6X097T6`), Google Ads (`AW-18439434622`) so com aceite.
- **Sentry:** descarta erro so do tradutor (`isTranslatorOnlyError`).
- Paginas estaticas medidas por `public/static-analytics.js` (pagina nova precisa
  da tag).

### 3.5 Painel e funcionalidades no ar (resumo)

- **Rotas por URL** (`parseDashboardPath` em `DashboardPage.tsx`): `/dashboard`,
  `/new`, `/analysis/:id`, `/trades`, `/journal`, `/watching`, `/strategy`,
  `/plans`, `/settings`, `/news`, `/affiliate` (o `/affiliate` solto redireciona para ca, com o `?code=`), `/setups/:id`. `noindex`, fora do sitemap.
- **Gratis esgotado** (`isFreeLocked`): servidor responde 402 em historico,
  diario, resultado, alertas, setups. Paywall unico `Paywall.tsx` (6 idiomas).
- **Setups e alertas:** seguir (`TrackedSetup`), atualizar = analise nova com
  `setupId`. Todo WATCH com velas vira alerta sozinho (`createWatchAlert`) e
  expira com a validade. Monitor por minuto (cripto 1m, forex/metal 5m pela cota).
  Envio por e-mail `setup_alert` e Telegram (`@TickrifyAlertsBot`, Telegram
  primeiro). Tetos em `ALERT_RULES`.
- **Watching** (`/dashboard/watching`): WATCH e item pendente, nunca operacao;
  My Trades e Diario mostram so operacoes. "I entered" registra entrada num WATCH
  (`Analysis.watchEntry`).
  Reached vence sozinho (10/12): sem abrir nem dispensar, vai para Closed 24h depois do disparo ou no fim da validade, o que vier primeiro, e para de contar; Closed mostra so os encerrados nos ultimos 3 dias (o servidor manda 7, nada apaga). Regra unica em `lib/setups.ts` (`REACHED_TTL_HOURS`, `CLOSED_VISIBLE_DAYS`, `splitWatching`, `useReachedAlerts`) para a aba, o card "Price reached (N)", a lateral, a ilha e o titulo; o `unseen` do servidor nao tem mais leitor.
- **Esquecer no Vigiando** (01/12, autorizado pelo dono em `modules/ai`, fora do motor): X por linha e "Clear all" no Preco chegou/Encerrados; `POST /setups/watching/dismiss` grava `WatchDismissal` (SQL no boot), cancela os alertas ativos, marca os disparados como vistos e larga o setup so quando nao sobra WATCH dele.
- **My assets** (`watch-assets.ts`): niveis do dia sem IA, alerta nos niveis
  (sem setup). Quiz de conta nova (`OnboardingQuiz.tsx`).
- **Prints extras da nova analise** (`NewAnalysis.tsx`, 24/11, so assinante): espacos fixos por papel (direcao, setup), guia recolhivel `upload_guide_opened`, `analysis_started.extra_charts`; tempo marcado no extra (nao vai ao motor) avisa se menor que o da dica de ativo.
- **Ask about this analysis** (`analysis-questions.service.ts`, `AnalysisQuestions.tsx`, 25/11): explica a decisao gravada, sem imagem, Haiku ou quick low, teto 15 s; 3/analise e 10/dia gratis e trial, 10 e 60 assinante; tabela `AnalysisQuestion` (SQL), falha nao conta.
- **Por cima do resultado (02/12):** linha do empate `1/(1+R)` do TP1 (`breakevenWinRate`); "Ask about this analysis" vira painel flutuante no computador (pilula ou botao em cima do print, evento `tk:ask-analysis`); Diario com "Resultados marcados" (alvo/stop primeiro, abertas, Wilson 95%, curva de R; `computeOutcomeStats`).
- **Seu espelho** (02/12, `MirrorSection.tsx` no topo do inicio, `GET /trades/mirror`, calculo em `modules/ai/trade-mirror.ts`): so operacoes fechadas marcadas (TP1/TP2 x stop, sem breakeven) da propria conta. "Melhor contexto" = ativo + tempo (faixa UTC de 6h so se tiver amostra e melhorar); "habito mais caro" = `watch_entry`, `watch_level_unreached` (rastreador mediu e nao tocou) ou `high_volatility` (`groundingStats.numbers.volRegime`), so se pior que o resto. Minimo 5 por grupo (habito: 5 dos dois lados). Eventos `mirror_viewed` (`cards`), `mirror_card_clicked`.
- **Seu mes no Tickrify** (02/12, `RecapSection.tsx` no topo do inicio, `GET /trades/recap` com trava do gratis, calculo em `modules/ai/monthly-recap.ts`): mes fechado anterior em UTC, so da conta, aparece dias 1 a 7 se houve analise. Fechada/acerto = regra do espelho; taxa so com 5+ fechadas; melhor operacao em R planejado; nunca dinheiro. Card `buildRecapCard` com `?ref` no rodape. Eventos `recap_viewed`, `recap_shared`, `recap_notified`.
  - Aviso 1x por mes (13h UTC em diante): push e Telegram em `runRecapNoticeSweep` (worker, de hora em hora), dedupe em `UserNotice` (`common/user-notice.ts`, por usuario + tipo + periodo, SQL no worker; reaproveitavel). E-mail `monthly_recap` no ciclo de vida, so para quem nao tem push nem Telegram, assinante primeiro, teto 30/24h, chave `EMAIL_MONTHLY_RECAP` (desligada = dry-run).
- **Rituais** (02/12, `modules/ai/rituals.ts`, worker a cada 15 min, log `[rituals]`, dedupe em `UserNotice`): resumo semanal domingo 19h no fuso (sem fuso 21h UTC; semana sem analise = nada) com analises, resultados marcados, destaque do espelho e Watches abertos, por push/Telegram e e-mail (`weekly_digest` no ciclo de vida) so para quem nao tem os dois.
  - E-mail: teto 25/24h e so com 20 livres na cota de 100 da Resend (conta ciclo de vida, campanha, analysis_result e alerta), assinante primeiro. Niveis do dia (so push/Telegram): ativos do My assets, cripto 08h no fuso, forex/metal 08h Londres em dia util, velas pela reserva do monitor ou gravadas (ate 4 dias).
  - Colunas do User `ritualWeeklyDigest`, `ritualPremarket` (NULL = ligado), `timezone` (navegador, gravado no login; senao `UserTrial.timezone`): boot + migracao `20261202180000_user_rituals`, fora do schema.prisma. Liga/desliga em Configuracoes (`RitualsCard`, `/auth/preferences`). Eventos `weekly_digest_sent`/`premarket_levels_sent` (`channel`), `ritual_toggled`, `*_opened` (`source`, `?ritual=` no link).
- **Visual novo da area logada (levas 1, 2, 2b e 3, 09 a 10/12):** todas as telas do painel seguem `_local/novo-visual/telas/*.dc.html`.
  - Daqui para frente: tela nova ou mudada e montada pelo `.dc.html` dela (componente antigo so da dados e acoes); coluna lateral nunca mais comprida que a principal; card sem dado usa o estado vazio do AppStates (`EmptyState`, `LoadingState`, `ErrorState`).
  - Simbolo real do ativo so por `AssetMark`/`lib/asset-symbol.ts` (regra do `canonicalFxPair` copiada do backend); icones com licenca em `public/asset-icons/LICENSES.txt`.
- **Composer de compartilhar** (08/12, `ShareComposerButton` em `ShareCard.tsx`, desenho `renderComposerFrame`): o MESMO em My Trades (trade fechado), Diario (dia com trade fechado, no cabecalho do dia) e resultado (trade da analise fechado); so muda o pre-selecionado. Um trade ou resumo do dia, lista = fechados da conta (`closedTradeOf` em `lib/verdict.ts`), 5 fundos ou foto (FileReader, nunca sai do aparelho), story 1080x1920/post 1080x1080/feed 1080x1350, PNG 2x e video pela mesma cena (`ShareScene`). Sem valor marcado, valor escondido e travado. Eventos `share_card_opened` (`source`), `share_card_background_set` (`kind`), `share_card_shared` (`kind`, `format`, `mode`), sem valor nem imagem.
- **Estado da operacao** (`TradeState`) e modo gerenciamento (chamada separada).
- **Grafico novo, mesmo ativo** (01/12): `POST /trades/match` (`matchOpen`) devolve operacoes abertas (janela de 14 dias contada da ABERTURA, `since`) e a analise mais nova das ultimas 2h do mesmo ativo (`recent`). Le o ativo pela dica ou por `readChartSymbol` com teto de 8 s; sem nada recente nem aberto, a tela nem chama. Escolhas: conferir a operacao (gerenciamento, nao e analise), atualizar a analise (segue o setup dela e envia com `setupId`) ou nova. Eventos `followup_prompt_shown`, `followup_choice`.
- **Alertas da operacao aberta** (01/12): `syncTradeAlerts` (`setup-alerts.service.ts`) roda a cada gravacao do `TradeState`. in_trade = stop e TP1 em `SetupAlert` com `tradeAlert` (sem setup, sem validade, fora dos tetos por setup; cancela os alertas de antes da entrada da mesma analise); fechou, cancelou ou desfez = cancela. Stop tocado cancela o TP1. Texto proprio nos 3 canais (`tradeAlertCopy`), so com a operacao ainda aberta, link `/dashboard/analysis/:id`; e-mail sem o intervalo de 12h por setup.
  - "I entered" do Watch grava `TradeState` (`syncFromVerdict` com o preco; `plan()` le o `watchEntry`) e o painel da operacao aparece abaixo do registro. Backfill no boot: entradas antigas ganham estado; alertas so para abertas ha ate 3 dias. Coluna: migracao `20261201120000_setup_alert_trade` + boot.
- **Notificacao no celular** (`modules/push/web-push.ts`, `PushCard.tsx`, `public/sw.js`, 30/11): PWA instalavel + Web Push sem biblioteca (VAPID e aes128gcm no `crypto`). Alerta de setup sai depois do Telegram e antes do e-mail (mesmas regras, teto 20/24h). So hosts de push conhecidos (SSRF). iPhone so recebe com o site na Tela de Inicio. `sw.js` nao faz cache de proposito.
  - Chaves: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (opcional `VAPID_SUBJECT`) no Render. Gerar: `node -e "const e=require('crypto').createECDH('prime256v1');e.generateKeys();console.log('VAPID_PUBLIC_KEY='+e.getPublicKey('base64url'));console.log('VAPID_PRIVATE_KEY='+e.getPrivateKey('base64url'))"`. Trocar o par derruba todas as inscricoes.
  - Tabelas por SQL no boot: `UserPushSubscription`, `PushAlertSend`, `AnalysisReadyPush`. Eventos: `push_subscribed`, `push_unsubscribed`, `push_test_sent`, `setup_alert_push_sent`, `analysis_ready_push_sent` (servidor); `push_*_clicked`, `push_invite_*`, `push_install_hint_viewed`, `analysis_ready_push_requested`, `shared_chart_received` (site).
  - Convite no resultado Watch (`PushInvite`, dispensa por aparelho em `tk.pushInviteDismissed`). Analise pronta: o site pede ao sair da aba e cancela ao voltar (`notifyWhenReady`); varredura a cada 5 s no `PushService` so LE o status da analise (reserva = o proprio UPDATE). Compartilhar print (Android): `share_target` no manifest, `sw.js` guarda em `tk-share` e abre `/dashboard/new?shared=1`.
- **Novidades** (`/dashboard/news`, `WhatsNew.tsx`, 01/12): lista fixa `WHATS_NEW` (data, destino) + texto em `whatsNew.items` nos 6 idiomas; contador de nao vistas por aparelho (`tk.whatsNewSeen`) na lateral e no Mais. **Feature que a pessoa ve = item novo no MESMO commit** (texto verdadeiro, regra 4.4). Eventos `whats_new_viewed`, `whats_new_item_clicked`. Guia "How to use Tickrify" no topo (`GUIDE_STEPS`, aberto so na 1a visita, `tk.guideOpen`), eventos `guide_step_clicked`/`guide_toggled`; item com blocos (`blocks`) tem botao por bloco.
- **Chat com o fundador** (`modules/support`, feito em casa, polling).
- **Trial** em `common/trial.ts`; anti-abuso (e-mail descartavel, 3 por IP/24h,
  teto US$ 10/dia); e-mail repetido (normalizado) nao ganha trial nem cota gratis
  (`isRepeatEmailAccount`, coluna gerada `User.emailNormalized`, 23/11). Desde 01/12
  tambem a "familia" do e-mail (mesmo dominio, radical so letras >= 8, partes trocadas)
  e a rede de conta repetida em 30 dias (`repeat_network`); repetida nao recebe boas-vindas
  e, se ninguem da familia ja pagou, e travada no Clerk no cadastro (`lockClerkUser`;
  painel do Clerk em "Until unlocked" desde 01/12).
- **Configuracoes** com assinatura e portal; tema claro so na area logada (tokens
  em `styles/trading-tokens.css`). Tema padrao escuro; claro so por escolha (nao seguir o sistema, decisao do dono 08/12).
- **/admin** (PR #67): Inicio, Inspetor de analise, Usuario, Motor, Origem,
  Opinioes, Chat, Cancelamentos. Chaves em "Configuracoes avancadas".
- **Extensao** (`extension/`): PAUSADA pelo dono, so no Chrome dele, nao publicada.
  Regras do teste e2e no historico.

---

## 4. Regras tecnicas que nasceram de bug real (nao desfazer)

### 4.1 Motor e OpenAI

- **Ordem do `json_schema` = ordem de geracao** (reasoning antes do veredito; ha
  teste que le o fonte).
- **GPT-5 rejeita `temperature`, `top_p`, `max_tokens`, `seed`:** tudo por
  `buildSamplingParams` (`openai-params.ts`). `reasoning_effort` `high` estoura o
  timeout. Teto de saida abaixo de ~16k tokens trunca o veredito.
- `model-cost.ts`: `reasoning_tokens` ja esta dentro de `completion_tokens`.
  `⚠️ CUSTO ACIMA DA RECEITA` no log e incidente.
- **Motor so muda com medicao.** Nunca trocar modelo e prompt no mesmo teste.
- **Dois caminhos de producao:** FILA (`worker/ai.worker.ts`, o real) e sincrono
  do `ai.service`. Parametro novo alimenta os dois e o teste confere o que e GRAVADO.
- Calendario degradado nunca vira "sem eventos"; se degradar, reiniciar o servico
  antes de investigar.
- **Par de forex/metal so por `canonicalFxPair`** (aceita sufixo de corretora).
- Noticia em tempo real nao existe (so calendario agendado).

### 4.2 Backend

- `GlobalAuthGuard`: rota sem decorator nasce FECHADA; publica so com `@Public()`
  (`route-access.spec.ts`). `role` vem do banco.
- **DTO:** decorator do class-validator em TODO campo + teste contra o
  `ValidationPipe` real (`whitelist` + `forbidNonWhitelisted`).
- **Query publica:** `isDemo: false` E `strategyHash: null`.
- Perfil de estrategia so com campos fechados (texto livre no prompt = injecao).
- Cursor validado contra o usuario, `orderBy` com `id` de desempate.
- **Env var ausente some calada:** flags que a vitrine vende aparecem no boot e
  no `/health` (ops token).
- Antes de suspeitar de ambiente, confirmar que o codigo chega a ser EXECUTADO.
- **Trava do gratis vale no servidor** (402); rota nova de operacao passa pelo
  `isFreeLocked`.
- **Checagem de operacao e demo reservam ANTES da IA** (`TradeCheck`, `DemoUsage`).
  Linhas `ops.trade_checks.v1` e `ops.demo.v1` na `FeatureFlag` NUNCA podem sair
  (sem elas, 503). Pausar so pelos scripts em `apps/backend/scripts/`. Reserva
  presa volta sozinha em 30 min.
- Estado em memoria vale so na instancia (Render roda 2). Deploy mata trabalho
  longo em memoria.

### 4.3 Frontend

- **Texto que muda no React nunca e no de texto solto ao lado de condicional**
  (Google Translate derruba com `removeChild`). Cada estado num `<span>` com
  `key`. Teste `translate-safety.test.tsx`. Area logada leva `translate="no"`.
- Navegacao do painel e por URL, nunca `useState`.
- **Idioma: vale a escolha MAIS RECENTE** entre o aparelho (`tickrify-language-at`) e a conta
  (`User.languageUpdatedAt`); aba so aplica data mais nova e nunca regrava. Area logada nao pinta
  antes do idioma resolvido (`AccountLanguageSync` mostra o `BrandLoader`, teto 10 s).
- Casca do `index.html`: nada de texto dentro do `#root`.
- **CSS do site publico:** `.site-*`/`.tk-site` ganham do Tailwind. `hidden` num
  `.site-btn` nao esconde (envolver num `<span>`); `tk-site` em portal (Sheet)
  quebra o `fixed`.
- Campo de digitar nunca abaixo de 16px; `maximum-scale` proibido.
- **Resultado do trade: SERVIDOR e a fonte da verdade.** Nada de veredito no
  localStorage. Valor vazio e NULL, nunca 0.
- `useAPIClient`: 1a tentativa com token do cache; `skipCache` so depois de 401.
- Teste que monta componente: `cleanup()` no `afterEach`.
- `prerender.mjs`/`geo-body.mjs`: fonte unica; `String.replace` sempre com FUNCAO.
- Paginas estaticas em `public/` tem `<head>` proprio e visual em
  `public/site.css` (mudou CSS: subir `?v=` nas 23 paginas, hoje `?v=2`). `og.png` em `?v=5`. Cabecalho e rodape delas: mesmos links do `Header.tsx`/`Footer.tsx`, menu do celular em `<details>` (sem JS).
- Meta `msvalidate.01` do Bing: nao remover.
- **Celular:** ilha de navegacao embaixo (`MobileNav.tsx`); area nova no Mais =
  linha em `MORE_ITEMS`. Elemento fixo no rodape fica acima da ilha.
- **Tipografia da area logada: so Geist.** Sem serifa, mono, italico, uppercase.
  Classes `tk-display`, `tk-eyebrow`, `tk-meta`, `tabular-nums`.
- Cor nova na area logada = token, nunca `bg-white/[..]`, `text-zinc-*` ou hex.
- Hover `group-*` do Tailwind nao e gerado (override `postcss-selector-parser`
  6.1.3); usar CSS proprio.

### 4.4 Claims e texto publico

- Toda afirmacao da vitrine verdadeira e verificavel no codigo: abrir o motor
  ANTES de escrever a frase.
- Sem dado real, a secao nao aparece. Nunca inventar numero, avaliacao,
  depoimento, `aggregateRating`. Numero de desempenho so na /accuracy, da API.
- Texto publico em ingles. **Sem travessao. Sem emoji na interface.**
- Leitores: o texto publico diz "more than one independent AI read", nunca
  "tres", ate a `ANTHROPIC_API_KEY` estar confirmada no Render.
- **Nome do dono:** Vinícius. Proibido so o apelido "Vini".
- String com numero ou afirmacao muda nos 6 idiomas no MESMO commit.
- "Second opinion" fica de proposito (falso positivo de auditoria).
- Cards de compartilhar: um renderer so (`lib/share-card.ts`); leitura sem preco
  de entrada/stop/alvo; trade sem moeda; valor nunca vai ao PostHog.
- `LAST_UPDATED` e `dateModified` so com mudanca real. `&amp;` nas UTMs e falta
  de `hreflang` estao corretos.

---

## 5. SEO / GEO

**Resolvido, nao reabrir sem evidencia nova:** meta/canonical por rota
(`useSeo` + `seo-routes.json`), pre-render do head e do corpo em `<noscript>`,
JSON-LD no HTML cru, sitemap com `lastmod`, `/accuracy` no formato que LLM cita,
blog (6 posts), 3 calculadoras, landings `/for/` (sem acoes de proposito),
`noindex` em `/sign-in`/`/sign-up`, `robots.txt` com crawlers de IA, `llms.txt`,
`Organization`, Bing verificado.

**IndexNow:** `scripts/indexnow.mjs` + workflow apos cada deploy da Vercel.
**Pagina publica que mudou = `<lastmod>` novo no `public/sitemap.xml` no MESMO
commit.** ChatGPT = indice proprio + Bing/Google; Claude = Brave; Gemini = Google.

Licoes: `Disallow` nao impede indexar (usar `noindex`); URL sem link interno e
despriorizada; Inspecao de URL: 10 por dia.

---

## 6. Pendencias abertas

Uma linha cada. Detalhe e SQL antigos no arquivo historico (grep pela data).

### 6.1 Com data marcada

- **01/12/2026:** refazer `site:tickrify.com` no Brave e no Bing, "AI
  Performance" do Bing (zero citacoes desde 26/10) e as 10 perguntas no ChatGPT,
  Claude e Gemini.
- **05/01/2027: revisao mensal do motor** (nao rodou em 03/12: o rastreador estava parado; esperar a fila de 30/11 a 07/12 andar) (`replay-variants.ts --review --since
  2026-11-03`; ouro/forex so depois de 09/11 14:09:48 UTC; metais/forex antes de
  03/11 17:28:26 UTC receberam o bloco EUR/USD invertido). Junto: se 3+ WATCH com
  velas tiverem `watchLevels` nulo, testar offline "WATCH sem geometria = No trade".
- **Regras filter-2026-11-25:** com 30 trades fechados sob essas regras, R por
  trade <= -0,15R = voltar as regras do #66. Vigiar estabilidade (caiu de 80% para
  60% no replay) e % de No trade (alerta acima de 40%) na aba Motor.

### 6.2 Abertas

| Desde | Item | Quem |
|---|---|---|
| 10/12 | Grafico ao vivo no Vigiando (ler `MarketCandle`, sem chamar o Twelve Data; ouro/forex so depois da licenca). | dono |
| 07/12 | **04/01/2027 (4 semanas depois do deploy): 1a medicao do arquivo de noticias.** Cruzar `AnalysisTrack` por horario com `CalendarEventArchive` (High a -15/+120 min) e `MarketBriefing` (`risk` high) e ver se o R por trade cai. Antes: nos primeiros dias conferir `[briefing] volta:` e a aba Motor; GDELT deu 429 quase sempre da maquina do dono em 07/12; se no Render as linhas forem quase todas `gdelt_http_429`, trocar de fonte (decisao do dono). `ANTHROPIC_API_KEY` ausente = so manchetes (`no_model_key`). | Claude / dono |
| 07/12 | Rastreador: conferir em 7 dias `[tracker] volta:` e o `tracker` do /health (atrasadas caindo, `twelvedata` por volta, desistidas). Estimativa: backlog de 89 forex/ouro (~254 pedidos) em ~3 semanas com ~40 pedidos/dia do sweeper; parte de 30/11 a 02/12 pode virar `no_candles` no teto de 20 dias. Acelerar = plano pago do Twelve Data (decisao do dono). Medir % de `dirStretched` null. | Claude / dono |
| 07/12 | Indices (Hyperliquid): balanco das grandes do Nasdaq-100/S&P 500 como evento High ficou de fora (Twelve Data `/earnings` so no Grow, horario so rotulo; sem fonte gratis limpa). Decidir moeda local no calendario de GER40/UK100/JP225. Vela de 1h que abre antes do fechamento encurtado (13h ET de 24/12) leva ate 45 min do oraculo; CME pode abrir sessao curta extra (ex.: Sexta-feira Santa com payroll) que a regra nao ve. Ver `market_closed`/`price_unreadable` e `priceOffset` nas primeiras analises de indice. Termos da Hyperliquid/trade.xyz e regiao do Render: dono confere. | dono / Claude |
| 02/12 | Card verificavel: link publico tickrify.com/r/ID com a leitura e o horario gravado antes do resultado. Dono decide se aceita link publico. | dono / Claude |
| 02/12 | Presentear 1 mes (checkout avulso que gera codigo de presente). Prioridade baixa. | Claude |
| 02/12 | Promocao de Natal: 50% nos 2 primeiros meses do mensal. Desativar EARLY35/EARLY50 antes. Deploy separado. | dono / Claude |
| 01/12 | Alertas da operacao aberta: medir em 14 dias `setup_alert_triggered` e `setup_alert_opened` com `trade`, e se `trade_closed` acompanha o alerta de stop. Ver um disparo real chegar (Telegram/push) com o link do painel. | Claude |
| 30/11 | Notificacao no celular (confirmada num aparelho em 10/12). Medir em 14 dias: `push_invite_viewed` -> `push_subscribed`, `setup_alert_opened` com `source=push`, `analysis_ready_push_sent`, `shared_chart_received`. | Claude |
| 23/11 | Stripe: desativar cupom EARLY35 e promotion codes EARLY35 e EARLY50 (saiu do site). | dono |
| 23/11 | **Twelve Data:** licenca gratis nao permite mostrar preco a cliente. Recomendado Venture US$ 149/mes. Antes de pagar, perguntar ao suporte (so formulario de vendas, sem e-mail publico): display externo, XAU/XAG, WebSocket, petroleo, historico de 1m. Petroleo e futuros fora de NQ/ES dependem dessa resposta (Nasdaq e S&P 500 ja tem fonte desde 07/12). | dono |
| 23/11 | `ANTHROPIC_API_KEY` no Render confirmada? Sem ela, 2 leitores. Renomear "Strong read" para algo como "2 reads agreed". /admin: conferir no celular e tema claro. | dono / Claude |
| 17/11 | Checkout de teste por moeda local (sem pagar). Trocar telefone de suporte da Stripe (+55 31 98672 0240 nao e do dono) quando ele mandar. | dono |
| 17/11 | Search Console: pedir /about e /affiliates (/pricing "rastreada, nao indexada"). So 2 backlinks no Bing. | dono / Claude |
| 11/11 | Medir em 14 dias: "I entered", quiz de conta nova (meta retorno dia 2 de 21% para 35%), alerta do My assets, bonus de opiniao. Ver um disparo real chegar pelo Telegram com link do ativo. | Claude |
| 10/11 | /privacy: linha sobre o id do chat do Telegram (texto a aprovar). | dono |
| 09/11 | Branches sem decisao (patches em `_local/arquivo-2026-11-09/`): `claude/funnel-paywall-webhook-ip`, `claude/watch-pending-level-map`, `codex/tracker-confirmation`, `codex/watch-next-steps`, `claude/chart-sketch`, `claude/feedback-why-drawing`, `claude/result-glance-drawing`, `claude/blissful-heisenberg-dwasmg`. | dono |
| 04/11 | Textos publicos antigos ainda com BUY/SELL/WAIT em parte do blog e `og:image:alt`; tabela "48 hours later" da home le o sweeper (decidir se rotula o motor). | dono / Claude |
| 03/11 | Supabase Storage: apagar `_local/storage-recompress/backup` no fim de novembro se nenhuma imagem der problema; ate fim de dezembro decidir Supabase Pro x gravar prints menores. | dono |
| 02/12 | **Natal = Founding Member** (cupom `XMAS2026`, US$ 14,99 travado `forever`, SEM limite, resgate ate 31/12 `FOUNDER_OFFER_ENDS`; UM codigo publico `CHRISTMAS` no e-mail e no story, `?offer=CHRISTMAS`, so quem nunca pagou; remetente `Tickrify <vinicius@>`; UTM `founder_xmas`). Criar o codigo: `POST /admin/campaigns/founder/code` (idempotente; o 1o envio tambem cria). Convite: `POST .../founder/send` (lista A+B filtrada no PostHog por pais e fuso, max 40). Lote 1 (40) enviado em 02/12, 0 falhas. **Piloto automatico** no worker (`runFounderAutopilot`, de hora em hora): uma volta por dia a partir das 13h UTC ate 31/12, ate 40 e-mails: convites da fila (`POST .../founder/queue`, marca `...:xmas:queued`) e depois `reminder` (convite 2+ dias) ou, a partir de 29/12, `last_call`. Manual ainda funciona: `POST .../founder/remind`. Leva de outubro (FOUNDER15, 30 vagas, codigos `FND-`): 32 convites, 0 usos, encerrada. Teste de 02/12: carta com logo e botao caiu em Promocoes; agora carta simples + texto puro. Nada sai sem o OK do dono na hora. | dono / Claude |
| 13/10 | Antes de ligar Anthropic como provedor principal: atualizar /privacy. Cancelamento: aprovar texto "How to cancel" e e-mail de cancelamento. | dono |
| 08/10 | Experimento de teste mais longo: so ideia; "3 dias por US$ 1" RECUSADO pelo dono (nao propor de novo). | dono |
| 05/10 | Decidir `allow_promotion_codes` no anual/semanal (codigo digitado pode valer). | dono |
| 28/09 | Afiliados: criar cupom 10% `once` e por em `STRIPE_AFFILIATE_COUPON_ID`; marcar `charge.refunded` e `charge.dispute.created` no webhook. | dono |
| 21/09 | Env vars sem leitor no Render (dono decide): `ALLOW_UNAUTHENTICATED`, `CLERK_PUBLISHABLE_KEY`, `CLERK_WEBHOOK_SECRET`, `FREE_ANALYSIS_LIMIT_PER_MONTH`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_PRO_MONTHLY`, `SUPABASE_ANON_KEY`, `SUPABASE_JWT_SECRET`, `VITE_GOOGLE_ADS_ID`; e se existirem `AB_PROMPT_V9_PERCENT`, `PROMPT_AUTO_SYNC`, `ENABLE_QUICK_GROUNDING`, `ENABLE_RR_GUARD`. | dono |
| 21/09 | Menores: CLS 0 a 0,128 no mobile; 416 KB de JS nao usado na home; saldo antigo no 1o render do reset mensal; preflight CORS desconhecido da 500; comentario errado no `schema.prisma` sobre a imagem. | Claude |
| 15/09 | Link do e-mail de falha da Stripe aponta para a home (trocar e irreversivel). | dono |
| 26/08 | Blog: imagens reais de analise (dono manda print); autor pessoa no schema `Article`. | dono |

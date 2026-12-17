# Tickrify: CLAUDE.md

> **Enxugado em 10/12/2026** (era 47,8 KB). O texto integral anterior, com o detalhe
> de cada feature e de cada pendencia, esta sem cortes em
> `_local/CLAUDE-historico-ate-2026-12-10.md` (gitignored). Versoes mais antigas:
> `_local/CLAUDE-historico-ate-2026-11-23.md` e `_local/CLAUDE-historico-ate-2026-09-25.md`.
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

Detalhe de cada item: `_local/CLAUDE-historico-ate-2026-12-10.md` (grep pelo nome).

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
  SQL manual entregue ao dono. Varias tabelas existem so por SQL, FORA do
  `schema.prisma` (UserTrial, TradeState, SetupAlert, AnalysisTrack, MarketCandle,
  UserTelegram, UserWatchAsset, UserFeedback etc.). Campo novo no `schema.prisma`
  so DEPOIS da coluna existir em producao.
- **i18n:** `apps/frontend/src/lib/i18n/{pt,en,es,fr,de,ja}.ts`, tipo vem do
  `pt.ts`. So o ingles e indexavel.
- **E-mail:** Resend (`noreply@`, gratis = 100/dia para TUDO). Todo envio loga
  `[mail] Enviado kind=...`. Ciclo de vida em `modules/mail/lifecycle-email.ts`
  (max 1 por pessoa em 20h, descadastro por HMAC). Chaves lidas em 12/11: ligadas
  `EMAIL_ACTIVATION_NUDGE`, `EMAIL_CHECKOUT_RECOVERY`, `EMAIL_CHECKOUT_WINBACK`,
  `EMAIL_SECOND_ANALYSIS_NUDGE`, `EMAIL_SETUP_ALERTS`, `EMAIL_TRIAL_SEQUENCE`,
  `EMAIL_PAYMENT_FAILED`, `CHAT_EMAIL_NOTIFY`, `TELEGRAM_SETUP_ALERTS`; desligada
  `EMAIL_CANCELLATION_CONFIRM`. Novas em 02/12 (padrao desligada = dry-run, ninguem
  leu no painel): `EMAIL_MONTHLY_RECAP`, `EMAIL_WEEKLY_DIGEST`.
- **Actions:** CI, `calendar-mirror.yml` (6h), `backup.yml` (diario), `indexnow.yml`.

### 3.2 Motor de IA

- **Motor pelas velas + tres leitores (PR #66), regras `filter-2026-11-25`**
  (`result.engine.rules`). `ENGINE_VERSION` mora so em `modules/ai/engine-contract.ts`
  (4.0.0; o marcador do motor novo e `result.engine.vote`). Vies em
  `common/utils/entry-engine.ts` (`BIAS_RULES`, `isStrongBias`), decisao em
  `decideFromCandles` (`signal-decision.ts`), voto em `resolveVote`.
  - Leitores: 2x `AI_MODEL_QUICK` (gpt-5.6-luna, esforco low) + 1x Haiku 5.5
    (`ANTHROPIC_API_KEY`); escada de tempos em `timeframeLadder`. ENTER_NOW so com 2
    leitores na mesma direcao ou 1 + vies forte; codigo nunca promove para ENTER_NOW;
    leitor com NO_TRADE limita a WATCH (`capWatch`). Tela usa a prosa do leitor que
    bate com a decisao (`pickDisplayReader`).
  - Entrada pelo plano da IA se o validador aceita, senao `chooseEntry`. Sem velas:
    caminho antigo (`dataMode: print`).
  - Custo ~US$ 0,0077/analise; leitores p50 ~17 s, p90 ~23 s com os 3 votando (16/12). **Limite do dono: nao passar
    muito de 20 s.** `ask_analysis` ~US$ 0,0002 no Haiku 5.5, sem tick.
- **Velas reais:** armazem `modules/market/candle-store.ts` (`MarketCandle`). Cripto
  Binance/OKX, forex/metal Twelve Data, B3 brapi, Nasdaq-100 e S&P 500 Hyperliquid.
  **Outros indices, acoes, petroleo e futuros fora de NQ/ES NAO tem fonte** (sem
  grounding, sem alerta).
- **Indices (07/12, `modules/market/hyperliquid.ts`, unico caminho):** so com a CME
  aberta (`cmeOpen`, feriados por regra em `cmeYear`). Offset aditivo (`fitIndexPrice`,
  `groundingStats.priceOffset`) somado antes do motor e no alerta, monitor, rastreador
  e Vigiando; indice sem offset nao tem alerta. Calendario: todo indice em USD
  (decisao do dono). Balanco de empresa NAO entra.
- **Twelve Data = cota compartilhada** (`modules/market/twelve-data.ts`, unico
  caminho): gratis 800/dia e 8/min, licenca "internal non-display". Medidor no Redis
  por prioridade. Toda URL pede `timezone=UTC`. Scripts de medicao so com
  `TWELVE_DATA_API_KEY_EXPERIMENTS`, nunca a chave de producao.
- **Leitura do ativo:** `extractSymbol` com teto 20 s; etapa de dados inteira 25 s.
  Motivo de "sem velas" sempre gravado em `groundingStats`. Dica de ativo
  (`applyAssetHint`) so preenche o que a imagem nao mostrou.
- **Guardas:** news guard (evento High -15/+45 min = WATCH), print velho
  (`detectStaleChart`, "Historical chart"). **Perfis de risco** fixos
  (`PROFILE_GATES` em `plan-engine.ts`).
- **Medicao:** rastreador `worker/analysis-tracker.ts` (`AnalysisTrack`, fila por
  classe com `AnalysisTrackAttempt`, log `[tracker] volta:`, `tracker` no /health,
  aviso na aba Motor) e fonte do motor atual; sweeper so do motor antigo. Revisao
  mensal: `replay-variants.ts --review` (ENTER_NOW n >= 30: R >= -0,05 mantem,
  R <= -0,15 desliga). Corte de ouro/forex: so depois de 09/11 14:09:48 UTC.
- **Alvo fixo em 1R (15/12, so medicao):** `AnalysisTrack.outcome1R`/`r1R` (R bruto) pelo
  `oneRTarget` do rastreador (mesmo fill e stop, alvo a 1 risco, regua do `resolveTp1`); nao muda
  `outcome` nem tela. Antigas preenchidas pela simulacao vela a vela (`_local/alvo-1r/`).
- **Filtro de volatilidade (15/12, so marca):** `volFilterMark` (`plan-engine.ts`) grava
  `result.volFilter` quando o estado final e ENTER_NOW/WATCH e `volRegime` e `low`; nada do que o
  usuario ve muda, sem flag (regra 1.2.5). Rastreador copia para `AnalysisTrack.wouldDowngrade`.
  Acompanhar com `_local/acompanhar-motor.sql` (decidir com 30+ trades marcados).
- **Decisao com 3 leitores (16/12, muda a tela de proposito):** o terceiro tem `TIE_WAIT_MS` (6 s)
  depois do segundo e vota pela mesma `resolveVote`; falhou ou passou do teto, decide com os 2 e grava
  `fullRead: false`. Sem regra nova ("2/3 oposto vira WATCH" ficou de fora); NO_TRADE do terceiro limita
  a WATCH pela regra de 25/11. `earlyMajority` so registra que os 2 primeiros concordaram.
  `result.engine.vote` guarda `agreementFull`, `dissent`, `diversity`, `wouldDowngrade`, `fullRead`;
  rastreador copia para `AnalysisTrack.voteAgreementFull`/`voteWouldDowngrade`. Acompanhar: `_local/acompanhar-motor.sql`.
- **Arquivo de noticias e calendario (07/12, `modules/calendar/market-archive.ts`,
  SO GRAVA, a analise nao le):** `CalendarEventArchive` + `MarketBriefing` (GDELT,
  citar com link, + Haiku, teto US$ 0,02/dia), log `[briefing] volta:`, bloco na aba Motor.
- **Confianca fora da tela desde 30/09** (descalibrada ~30 pontos). Nao voltar sem
  calibracao medida. R/R principal = TP1.
- **`/accuracy` com tres registros** (`current`, `v11`, `previous`), nunca somados;
  derivado so com n >= `MIN_N_TO_PUBLISH`.
- **Provedor:** toda chamada a modelo passa por `vision-model.ts` (`AI_PROVIDER`,
  contingencia automatica com as duas chaves).
- **Timeouts acoplados:** backend `AI_ANALYZE_TIMEOUT_MS=120000`; frontend
  `ANALYZE_TIMEOUT_MS` 150 s, `POLL_TIMEOUT_MS` 300 s. Nunca mexer em um sem o outro.

### 3.3 Pagamentos (Stripe)

- **Moeda fixa `usd` no servidor** (fronteira de seguranca, nao reverter). Moeda
  local so pelas `currency_options` do price de USD (o painel nao edita; via
  `prices.update`). Site escolhe pelo fuso (`detectChargeCurrency`).
- **Webhook na API `2025-07-30.basil`:** assinatura da fatura em
  `parent.subscription_details` (`invoiceSubscriptionRef`). Campo novo: conferir no
  formato basil.
- **Idempotencia:** `StripeWebhookEvent` por `event.id`; estado sempre RELIDO na
  Stripe; credito com chave `allowance:<assinatura>:<inicio da janela>`.
  **NAO reenviar `invoice.payment_succeeded` antigos pelo painel.**
- Checkout: sem `payment_method_types` (metodos do painel). Campo de codigo em todo
  ciclo sem desconto pre-aplicado. Recusas sao quase todas falta de saldo.
- **Recuperacao (11/12):** sessao com `after_expiration.recovery`; webhook
  `checkout.session.expired` manda o link (`mail/checkout-expired-email.ts`, chave
  `EMAIL_CHECKOUT_RECOVERY`, 1 a cada 7 dias); PostHog `checkout_recovery_email_sent`
  e `checkout_recovered` (`recovered_from`). Abandono = e-mail de 1h (semanal) + link
  em 24h; winback de 3 dias so para quem nao recebeu o link depois daquele checkout. Portal por API (`ensurePortalConfiguration`, cancelar no fim do periodo).
  Ex-assinante = modo leitura.
- **Afiliados** (`modules/affiliates`): aprovar no /admin so libera se a Stripe criar
  o promotion code no cupom de `STRIPE_AFFILIATE_COUPON_ID`. 20% por 12 meses, saque
  manual. Kit de post (`lib/share-card.ts`). Taxa de comissao fora da pagina publica.
- **Renovacao recusada e cancelamento (11/12):** `past_due` mantem acesso 7 dias (`PAYMENT_GRACE_DAYS`,
  sem saldo novo ate pagar); cartao trocado no portal vira o da assinatura e cobra a fatura aberta
  (`customer.updated`). Cancelar e so pelo `CancelFlow` (motivo, pausa 1 mes, semanal; sempre
  `cancel_at_period_end`); portal `portal_v1b` sem cancelar. Pausa em `pausedFrom`/`pausedUntil` (SQL).
  Nenhum codigo nosso cancela assinatura: cancelamento na hora = configuracao da Stripe.
- Pacotes avulsos removidos; se voltarem, separar saldo comprado do reset mensal.
- **Indique e ganhe** (02/12, `modules/referrals`): link `/?ref=`, NUNCA vira cupom;
  afiliado ACTIVE vence o vinculo. 1 mes gratis em customer balance (chave
  `referral-reward:<id>`) depois de 14 dias pagos sem reembolso e uso em 5 dias;
  `runReferralSweep` a cada 6 h, teto 12 por ano.

### 3.4 Analytics

- **PostHog:** backend e fonte da verdade (distinctId = id do Clerk). Cookieless
  sem aceite (depende do "Enable cookieless tracking" no painel; sem pais, usar
  `$timezone`). Testar pela rede ou chave `ph_*`, nunca `window.posthog`.
- Funil: `signup_completed`, `free_analysis_started/completed`, `free_quota_exhausted`,
  `checkout_*`, `subscription_created`, `payment_succeeded/failed`, `trial_*`.
  Ativacao: somar `analysis_started` OU `free_analysis_started` (o do servidor so
  existe desde 21/09).
- Filtro de usuarios internos por e-mail ligado; 4 alertas de trafego por e-mail.
- Consultar: `POST /api/projects/473872/query/` (HogQL) logado em us.posthog.com.
- Meta Pixel, GA4 (`G-SME6X097T6`), Google Ads (`AW-18439434622`) so com aceite.
- **Sentry:** descarta erro so do tradutor (`isTranslatorOnlyError`).
- Paginas estaticas medidas por `public/static-analytics.js` (pagina nova precisa
  da tag).

### 3.5 Painel e funcionalidades no ar (resumo)

- **Rotas por URL** (`parseDashboardPath` em `DashboardPage.tsx`): `/dashboard`,
  `/new`, `/analysis/:id`, `/trades`, `/journal`, `/watching`, `/agenda`, `/strategy`, `/plans`,
  `/settings`, `/news`, `/chat`, `/affiliate`, `/setups/:id`. `noindex`, fora do sitemap.
- **Gratis esgotado** (`isFreeLocked`): servidor responde 402 em historico, diario,
  resultado, alertas, setups. Paywall unico `Paywall.tsx`.
- **Visual novo da area logada (09 a 10/12):** todas as telas seguem
  `_local/novo-visual/telas/*.dc.html`. Tela nova ou mudada e montada pelo `.dc.html`
  dela (componente antigo so da dados e acoes); coluna lateral nunca mais comprida que
  a principal; card sem dado usa `EmptyState`/`LoadingState`/`ErrorState`. Simbolo do
  ativo so por `AssetMark`/`lib/asset-symbol.ts`; icones com licenca em
  `public/asset-icons/LICENSES.txt`.
- **Setups e alertas:** seguir (`TrackedSetup`); todo WATCH com velas vira alerta
  (`createWatchAlert`) e expira com a validade. Monitor por minuto; envio Telegram,
  push e e-mail `setup_alert` (tetos em `ALERT_RULES`). Operacao aberta ganha alertas
  de stop e TP1 (`syncTradeAlerts`, `tradeAlert`).
- **Qualidade do WATCH** (16/12, `watchQuality` em `plan-engine.ts`): "bom" so com `volRegime`
  normal e `watchReach.probability` <= 0,6; senao "fraco" (`result.watchQuality`, `AnalysisTrack.watchGrade`).
  Fraco: o alerta dispara igual, mas como aviso de preco (sem plano, sem `armCheck`, motivo na mensagem;
  `weakWatchReasons` em `watch-pending.ts`). Tela: selo ou aviso no `WatchPlanCard`. Medir na consulta 3 de
  `_local/acompanhar-motor.sql`.
- **Watching** (`/dashboard/watching`): WATCH e item pendente, nunca operacao.
  "I entered" grava `Analysis.watchEntry` e `TradeState`. Reached vence 24h depois
  do disparo ou no fim da validade; Closed mostra 3 dias (servidor corta igual em
  `WATCHING_RULES.closedVisibleMs`). Regra unica em `lib/setups.ts`
  (`REACHED_TTL_HOURS`, `CLOSED_VISIBLE_DAYS`, `splitWatching`, `useReachedAlerts`).
  Esquecer: `POST /setups/watching/dismiss` (`WatchDismissal`).
- **Monitor de noticia** (15/12, `calendar/agenda-monitor.ts`, so por cima, a analise nao le): evento High de USD,
  BTCUSDT/NAS100 (ouro/forex atras de `MONITOR_RULES.includeFx`). T-10 aviso push/Telegram (My assets ou Vigiando),
  T+5 vela de 5m forte = leaning, fechamento de 1m alem do nivel ate T+30 = confirmed (2o aviso). Volta 3 s apos o minuto,
  1 pedido/min por fonte (+1 se a vela do minuto atrasou; reserva `CalendarMonitorFetch`), so de T+5 a T+30. `GET /calendar/live`
  le so o banco (tela: 5 s de T+4 a T+31, 10 s de T-10, 30 s fora). Log `[agenda-monitor] volta:`.
  Fim (16/12): coluna `leaning` (lado da 1a vela forte, nunca some no expired; migracao `20261216150000`) e
  `result1h` (do `level` ao `price1h`, a favor do lado, zero pedido novo). O `price1h` so chega com a reacao medida: a tela mostra a hora (`result1hAt` = evento + `settleMs`).
- **My assets** (`watch-assets.ts`): niveis do dia sem IA, alerta nos niveis. Quiz de
  conta nova (`OnboardingQuiz.tsx`).
- **Nova analise:** prints extras so assinante (`NewAnalysis.tsx`); grafico do mesmo
  ativo pergunta se confere a operacao, atualiza ou faz nova (`POST /trades/match`).
- **Topo curto do No trade e do Watch** (16/12, `buildQuickTop` em `lib/code-summary.ts`): 2 linhas (motivo do
  codigo ou linha do plano + onde olhar de novo pelos niveis gravados) e alerta de um toque; o resto fica em
  "View full analysis" fechado. Sem nivel gravado, so o motivo. Enter now nao muda. Fechado = sem coluna
  lateral (niveis do Watch e alertas logo abaixo do topo; calculadora, leitores, dados e "What would change it"
  so na analise completa). Watch cita a mesma entrada da faixa do grafico. Celular: topo dentro do grafico,
  logo abaixo do veredito (`PHONE_QUERY`).
- **Ask about this analysis** (`analysis-questions.service.ts`): explica a decisao
  gravada, sem imagem, teto 15 s; 3/analise e 10/dia gratis, 10 e 60 assinante.
- **Market chat** (16/12, `modules/market-chat`, `/dashboard/market`): cripto spot (6 pares) pelas velas
  de `data-api.binance.vision` (cache 45 s); Haiku 5.5 com tool use e stream, so explica numero das funcoes.
  So assinante, 1 Tick por pergunta (devolvido se falhar); historico so no navegador. Fora do motor.
  Aba aberta aquece 6 ativos em 1h e 1d (`POST /market-chat/warm`, sem Tick). Eventos `market_chat_*`.
  Medir: `scripts/market-chat-eval.ts`. No Shell do Render: `node /app/apps/backend/scripts/check-binance-spot.js` e
  `check-anthropic-chat.js` (chave e modelo). Rota do backend tem prefixo `/api` (main.ts); erro loga `[market-chat] erro=`.
- **Por cima do resultado:** linha do empate (`breakevenWinRate`), Seu espelho
  (`trade-mirror.ts`, `GET /trades/mirror`), Seu mes (`monthly-recap.ts`, dias 1 a 7),
  Rituais (`rituals.ts`: resumo semanal domingo e niveis do dia; dedupe em
  `UserNotice`; liga/desliga em Configuracoes). Nunca dinheiro nesses cards.
- **Composer de compartilhar** (`ShareComposerButton` em `ShareCard.tsx`): o mesmo em
  My Trades, Diario e resultado; foto nunca sai do aparelho; valor escondido sem valor
  marcado; nada de valor ou imagem no PostHog.
- **Notificacao no celular** (`modules/push/web-push.ts`, `public/sw.js`): Web Push sem
  biblioteca (VAPID no `crypto`), so hosts de push conhecidos (SSRF). Chaves
  `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` no Render; trocar o par derruba todas as
  inscricoes. iPhone so com o site na Tela de Inicio. `sw.js` nao faz cache de proposito.
- **Novidades** (`/dashboard/news`, `WhatsNew.tsx`): lista `WHATS_NEW` + texto nos 6
  idiomas. **Feature que a pessoa ve = item novo no MESMO commit** (texto verdadeiro,
  regra 4.4).
- **Chat com o fundador** (`modules/support`, polling; pagina `/dashboard/chat`).
- **Trial** em `common/trial.ts`; anti-abuso (e-mail descartavel, 3 por IP/24h, teto
  US$ 10/dia); e-mail repetido ou da mesma "familia" nao ganha trial nem cota
  (`isRepeatEmailAccount`); conta repetida sem ninguem pago na familia e travada no
  Clerk (`lockClerkUser`).
- **Login sem Clerk** (11/12, `AuthScreen` em `App.tsx`): em 10 s sem o formulario do Clerk (Clerk nao carregado) ou com o script em erro, card com recarregar e dica do bloqueador; evento `clerk_load_failed`.
- **Configuracoes** com assinatura e portal. Tema padrao escuro; claro so por escolha
  (nao seguir o sistema, decisao do dono 08/12). Tokens em `styles/trading-tokens.css`.
- **/admin** (PR #67): Inicio, Inspetor de analise, Usuario, Motor, Origem, Opinioes,
  Chat, Cancelamentos. Chaves em "Configuracoes avancadas".
- **Extensao** (`extension/`): PAUSADA pelo dono, so no Chrome dele, nao publicada.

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
  linha no grupo certo de `MORE_GROUPS`. Elemento fixo no rodape fica acima da ilha.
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

Uma linha cada. Detalhe, SQL e contexto antigos no arquivo historico (grep pela data).

### 6.1 Com data marcada

- **01/12/2026 (atrasada):** refazer `site:tickrify.com` no Brave e no Bing, "AI
  Performance" do Bing e as 10 perguntas no ChatGPT, Claude e Gemini.
- **04/01/2027:** 1a medicao do arquivo de noticias: cruzar `AnalysisTrack` com
  `CalendarEventArchive` (High -15/+120 min) e `MarketBriefing` (`risk` high). Se no
  Render as linhas forem quase todas `gdelt_http_429`, trocar de fonte (dono decide).
- **05/01/2027: revisao mensal do motor** (`replay-variants.ts --review --since
  2026-11-03`; ouro/forex so depois de 09/11 14:09:48 UTC; metais/forex antes de
  03/11 17:28:26 UTC tem o bloco EUR/USD invertido). Junto: se 3+ WATCH com velas
  tiverem `watchLevels` nulo, testar offline "WATCH sem geometria = No trade".
- **Regras filter-2026-11-25:** com 30 trades fechados, R por trade <= -0,15R = voltar
  as regras do #66. Vigiar estabilidade e % de No trade (alerta acima de 40%) na aba Motor.

### 6.2 Abertas

| Desde | Item | Quem |
|---|---|---|
| 15/12 | Monitor de noticia: nivel do NAS100 sai no preco da Hyperliquid (sem o offset da CME). Medir acerto pelo `price1h` do `CalendarEventMonitor` depois de 20 eventos. | Claude / dono |
| 15/12 | Alvo 1R (branch `alvo-1r`): rodar `_local/alvo-1r/preencher-outcome1R.sql` depois do deploy. Validacao: 1R -17,5R x atual -29,7R liquido (98 trades), ainda negativo; tela e /accuracy so com nova decisao. | dono |
| 15/12 | Filtro de volatilidade (branch `filtro-volatilidade`): backtest com 19 trades `low` em -13,08R; so marca, sem mudar estado. Medir com `_local/acompanhar-motor.sql`. Rebaixar ENTER_NOW so com 30+ marcados e decisao do dono. | dono / Claude |
| 16/12 | Decisao com 3 leitores (branch `decisao-3-leitores`, sobre `votacao-completa`): backtest 39 trades com 3 leitores -0,07R/trade x 24 da maioria antecipada -0,54R (IC cruza 0). Fase dos leitores das antecipadas: p50 15,4 s -> ~16,9 s, p90 19,7 s -> ~22,1 s. Medir com `_local/acompanhar-motor.sql`; regra "2/3 oposto vira WATCH" so com 30+ marcados e decisao do dono. | dono / Claude |
| 17/12 | `https://www.tickrify.com` com certificado VENCIDO (curl: "certificate has expired"); `http://www` manda 308 para ele. Conferir o dominio www na Vercel (Domains) e o DNS. Google: TXT `google-site-verification` ja existe no DNS; meta opcional por `VITE_GOOGLE_SITE_VERIFICATION`. | dono |
| 11/12 | Renovacao recusada (PR do `CancelFlow`): dono informou em 11/12 que a Stripe ja marca unpaid ao fim das tentativas (antes cancelava), Smart Retries 8 em 2 semanas e webhook com `customer.updated`. Falta: desligar o e-mail de falha da Stripe, rodar o SQL da migracao `20261211120000`, testar no modo de teste antes do deploy. Conferir em Billing > Automations se alguma regra cancelava (os cancelamentos vieram apos 2 tentativas em ~3 dias, o que nao bate com 8 em 2 semanas). | dono |
| 11/12 | Login: medir `clerk_load_failed` (page, reason, browser) no painel PostHog "Visual novo e Calendar" (dashboard 2492443). Aviso de React "key duplicada" nas telas de resultado (WebKit e Chromium, so dev). Checklist do dono (env vars, iPhone, Twelve Data, depoimentos) ficou para depois. | Claude / dono |
| 10/12 | Commit de dependencias (`a50050b0`, tira 2 plugins de lint) sem o teste da imagem Docker (regra 1.3): Docker estava desligado. Rodar antes do push. | dono / Claude |
| 10/12 | Grafico ao vivo no Vigiando (ler `MarketCandle`, sem chamar o Twelve Data; ouro/forex so depois da licenca). | dono |
| 07/12 | Rastreador: conferir `[tracker] volta:` e `tracker` do /health (atrasadas caindo, desistidas). Backlog forex/ouro leva ~3 semanas; acelerar = plano pago do Twelve Data (dono). Medir % de `dirStretched` null. | Claude / dono |
| 07/12 | Indices: balanco das grandes como evento High ficou de fora (sem fonte gratis). Moeda local no calendario de GER40/UK100/JP225. Sessao curta extra da CME nao entra na regra. Ver `market_closed`/`price_unreadable`/`priceOffset` nas primeiras analises. Termos da Hyperliquid e regiao do Render: dono confere. | dono / Claude |
| 02/12 | **Natal = Founding Member** (cupom `XMAS2026`, US$ 14,99 `forever`, codigo `CHRISTMAS`, ate 31/12 `FOUNDER_OFFER_ENDS`, so quem nunca pagou). Piloto automatico `runFounderAutopilot` (ate 40 e-mails/dia, lembrete e `last_call` a partir de 29/12). Nada sai sem o OK do dono na hora. Rotas e historico das levas no arquivo historico. | dono / Claude |
| 02/12 | Promocao de Natal: 50% nos 2 primeiros meses do mensal. Desativar EARLY35/EARLY50 antes. Deploy separado. | dono / Claude |
| 02/12 | Card verificavel: link publico tickrify.com/r/ID. Dono decide se aceita link publico. | dono / Claude |
| 02/12 | Presentear 1 mes (checkout avulso que gera codigo de presente). Prioridade baixa. | Claude |
| 01/12 | Alertas da operacao aberta: medir `setup_alert_triggered`/`setup_alert_opened` com `trade` e se `trade_closed` acompanha o alerta de stop; ver um disparo real chegar. | Claude |
| 30/11 | Notificacao no celular (confirmada num aparelho em 10/12). Medir `push_invite_viewed` -> `push_subscribed`, `setup_alert_opened` com `source=push`, `analysis_ready_push_sent`, `shared_chart_received`. | Claude |
| 23/11 | Stripe (lido em 11/12): promotion codes EARLY35 e EARLY50 ja inativos; cupons EARLY35 (5 de 50 usos) e EARLY50 ainda validos, so dao para apagar (assinatura antiga nao muda). Promotion code FOUNDER ativo (cupom dev.cupom, R$ 297 em BRL, 4 de 5) e cupom TICKS 100% forever valido: dono decide. | dono |
| 23/11 | **Twelve Data:** licenca gratis nao permite mostrar preco a cliente. Recomendado Venture US$ 149/mes; antes, perguntar ao suporte (display externo, XAU/XAG, WebSocket, petroleo, 1m). | dono |
| 23/11 | `ANTHROPIC_API_KEY` no Render confirmada? Sem ela, 2 leitores. Renomear "Strong read". /admin no celular e no tema claro. | dono / Claude |
| 17/11 | Checkout de teste por moeda local (sem pagar). Trocar telefone de suporte da Stripe (+55 31 98672 0240 nao e do dono; ainda la em 11/12). | dono |
| 17/11 | Search Console: pedir /about e /affiliates (/pricing "rastreada, nao indexada"). So 2 backlinks no Bing. | dono / Claude |
| 11/11 | Medir: "I entered", quiz de conta nova (retorno dia 2 de 21% para 35%), alerta do My assets, bonus de opiniao. | Claude |
| 10/11 | /privacy: linha sobre o id do chat do Telegram (texto a aprovar). | dono |
| 09/11 | Branches sem decisao (patches em `_local/arquivo-2026-11-09/`): `claude/funnel-paywall-webhook-ip`, `claude/watch-pending-level-map`, `codex/tracker-confirmation`, `codex/watch-next-steps`, `claude/chart-sketch`, `claude/feedback-why-drawing`, `claude/result-glance-drawing`, `claude/blissful-heisenberg-dwasmg` (este so no remoto; `claude/watch-pending-level-map` so no local desde 10/12). | dono |
| 04/11 | Textos publicos antigos com BUY/SELL/WAIT em parte do blog e `og:image:alt`; tabela "48 hours later" da home le o sweeper. | dono / Claude |
| 03/11 | Supabase Storage: backup local `_local/storage-recompress/backup` apagado em 10/12 (aprovado pelo dono). Ate fim de dezembro decidir Supabase Pro x prints menores. | dono |
| 13/10 | Antes de ligar Anthropic como provedor principal: atualizar /privacy. Cancelamento: aprovar texto "How to cancel" e e-mail de cancelamento. | dono |
| 08/10 | Experimento de teste mais longo: so ideia; "3 dias por US$ 1" RECUSADO pelo dono (nao propor de novo). | dono |
| 28/09 | Afiliados: criar cupom 10% `once` e por em `STRIPE_AFFILIATE_COUPON_ID`; marcar `charge.refunded` e `charge.dispute.created` no webhook. | dono |
| 21/09 | Env vars sem leitor no **Render** (backend; dono decide, conferido no codigo em 11/12): `ALLOW_UNAUTHENTICATED`, `CLERK_PUBLISHABLE_KEY`, `CLERK_WEBHOOK_SECRET`, `FREE_ANALYSIS_LIMIT_PER_MONTH`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_PRO_MONTHLY`, `STRIPE_PRICE_PRO_ANNUAL`, `SUPABASE_ANON_KEY`, `SUPABASE_JWT_SECRET`; e se existirem `AB_PROMPT_V9_PERCENT`, `PROMPT_AUTO_SYNC`, `ENABLE_RR_GUARD`. (`ENABLE_QUICK_GROUNDING` e chave da `FeatureFlag`.) | dono |
| 21/09 | Env vars sem leitor na **Vercel** (frontend; dono decide, conferido no codigo em 11/12): `VITE_ENABLE_DEMO`, `VITE_DEBUG_MODE`. (`VITE_GOOGLE_ADS_ID` TEM leitor em `lib/analytics.ts`.) | dono |
| 21/09 | Menores: CLS 0 a 0,128 no mobile; 416 KB de JS nao usado na home; saldo antigo no 1o render do reset mensal; preflight CORS desconhecido da 500; comentario errado no `schema.prisma` sobre a imagem. | Claude |
| 15/09 | Link do e-mail de falha da Stripe aponta para a home (trocar e irreversivel). | dono |
| 26/08 | Blog: imagens reais de analise (dono manda print); autor pessoa no schema `Article`. | dono |

# Assistente (Claude) nos laudos e inspeções

Pedido do Gustavo em 01/01/2027: "implementar o Claude no meu aplicativo, na hora de fazer os laudos a princípio: o técnico vai tirando as fotos, conversando com o Claude dentro do aplicativo, e o laudo vai sendo feito".

Este documento é o plano completo (como o `assinatura-contratos.md`). **Ler antes de mexer no assistente.** Versão 2 do plano, já com os 34 pontos da revisão de 3 revisores.

## 1. Decisões

Do Gustavo (01/01/2027):

- **Modelo:** Claude Opus 5.6 (`claude-opus-5-6`). Fica numa variável do servidor (`IA_MODELO`); troca sem publicar o app.
- **Autonomia:** o Claude **marca direto** (Conforme / Não conforme / N/A, observação, foto no item), cada coisa com **Desfazer** na conversa, e o que ele preencheu fica marcado no formulário até o técnico conferir.
- **Conversa:** o técnico **fala ou digita**; o Claude **responde por escrito**.

Do Claude (o Gustavo pode pedir outra coisa):

- **Quem usa:** função nova `assistente`, **fora do perfil padrão** (cada uso custa). Administrador sempre pode. Vale para contas da VPX e para convidados (equipe de campo).
- **Onde vale:** laudos **e** inspeções (mesmo formulário, `montarLaudo`).
- **O que o Claude não faz:** não escolhe a conclusão (Apto / Apto com ressalvas / Não apto), não escolhe o responsável técnico, não assina, não gera o PDF, não preenche endereço / acompanhante / ART, não remove bloco, sistema nem foto, não troca resposta que o técnico deu à mão (só se o técnico pedir aquela troca).
- **Travas no app, não só no texto:** item de teste, funcionamento ou medição só vira "Conforme" pela palavra do técnico; "N/A" só pela palavra do técnico; item de validade marcado pela foto tem de levar a data lida na observação.
- **Fotos sem item:** foto mandada na conversa que não foi ligada a nenhum item fica só na conversa. Não sai no PDF e é apagada quando o laudo é salvo, pausado ou descartado (o app avisa antes).
- **A conversa fica no aparelho e acaba quando o laudo é salvo ou pausado.** Reabrir (em qualquer aparelho) começa uma conversa nova, já com o que está preenchido. As marcas "preenchido pelo assistente" acompanham o laudo pausado.
- **Sem internet** dá para continuar mandando fotos e texto: ficam guardados no celular e vão quando o sinal voltar (subsolo, casa de bombas).
- **"+" do campo** (pedido do Gustavo em 02/01/2027, "igual o maisinho do Claude"; vale por cima do que está abaixo sobre o botão Foto): menu **Câmera** (`in-assist-cam`, `capture`), **Fotos** (`in-assist-foto`; no iPhone não há o menu do app: o "+" abre direto o do próprio iPhone, Fototeca/Tirar Foto/Escolher Arquivos, com fotos e PDF) e **Arquivo PDF** (`in-assist-pdf`; `paginasPdfAssist` transforma cada página numa imagem de 1400 px que entra como foto F…, até completar 6 por mensagem; PDF maior pergunta a partir de qual página; o servidor não mudou). No computador, só Fotos e Arquivo PDF; arrastar e colar também aceitam PDF. No celular o campo é uma cápsula só com os botões dentro.
- **Câmera:** o seletor do próprio celular (o mesmo do botão Foto dos itens). A câmera do app dentro da conversa fica para depois.
- **Computador:** a mesma tela por cima (coluna), sem painel lateral.

## 2. Visão geral

```
celular (index.html)                       Cloudflare Worker (assinatura/)             Anthropic
  conversa + histórico (IndexedDB)   ──►  /api/ia/mensagens  (login, limites)    ──►  POST /v1/messages (stream)
  executa as ferramentas no rascunho ◄──  repassa o stream SSE sem interpretar   ◄──
  fotos de 1400 px                   ──►  /api/ia/fotos      (Files API)         ──►  POST /v1/files → file_id
```

- A **chave da Anthropic** fica só no Worker (segredo `ANTHROPIC_API_KEY`, posto pelo Gustavo no painel da Cloudflare). Sem ela as rotas respondem 503 com `codigo: "config"`.
- O Worker usa a biblioteca oficial **`@anthropic-ai/sdk` 1.25.0** (versão fixa; o wrangler empacota; conferido que roda sem `nodejs_compat`). Nada de `fetch` direto para a Anthropic.
- O **histórico da conversa fica no navegador** e vai inteiro a cada pedido (só texto: as fotos vão como `file_id`). O Worker não guarda conversa nem foto; guarda só contadores de uso.
- As **ferramentas rodam no navegador**: o Claude devolve `tool_use`, o app aplica no rascunho e manda os `tool_result` no pedido seguinte.
- Plano grátis da Cloudflare: **10 ms de CPU por pedido** e 50 subpedidos. Por isso: foto sobe em binário (uma por pedido), o stream é repassado sem interpretar (`.asResponse()`), o corpo do pedido é limitado a 700 mil caracteres e a conversa recomeça num **segmento novo** quando cresce (5.7). Se aparecer erro 1102 da Cloudflare em uso real, a saída é o Workers Paid.

## 3. Servidor (assinatura/src/worker.js)

Bloco novo "Assistente (IA)" antes do `export default`, no estilo das pesquisas (`rotaPesquisas`). Mensagens em português, sem "erro 4xx/5xx" no texto (o app troca esses textos por "a Microsoft está lenta").

### 3.1 Login, despacho e erros

- `autenticarIa(env, req)`: `loginDoPedido` → `quem.admin` (e-mail em `ADMINS`) ou linha em `ia_pessoas`; senão 403 "Você ainda não tem acesso ao assistente. Peça ao administrador.". Convidado (claim `idp`) é aceito se estiver na lista.
- A assinatura do `fetch` ganha o terceiro parâmetro: `async fetch(req, env, ctx)`; `ctx` vai até `rotaIa`.
- Despacho: ramo `if (p === "/api/ia" || p.startsWith("/api/ia/")) r = await rotaIa(env, req, url, await autenticarIa(env, req), ctx);` antes do `else`.
- `ErroHttp` ganha `codigo` opcional: `falha(status, msg, codigo)`; o `catch` responde `{ erro, codigo }` quando existe. Incluir `/api/ia` no texto do erro 500 ("Erro no serviço do assistente. Tente de novo daqui a pouco.").
- A resposta do stream é `new Response(corpo, { headers })` só com `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform` e `X-Request-Id` (o `request-id` da Anthropic). Nenhum outro cabeçalho da Anthropic é copiado. (O despacho faz `r.headers.set` do CORS: a resposta precisa ter cabeçalhos mutáveis.)

### 3.2 Rotas

`conv` = `[a-z2-7]{16}` (gerado no app).

| Rota | Quem | O que faz |
|---|---|---|
| `PUT /api/ia/pessoas` `{ usar: [emails] }` | só `ADMINS` | Troca a tabela `ia_pessoas` inteira (até 500; minúsculas; lotes de 25). `GET` devolve a lista. |
| `GET /api/ia/estado` | autorizado | `{ configurado, modelo, pedidosHoje, limiteDia }`. `configurado` = existe `ANTHROPIC_API_KEY`. |
| `POST /api/ia/fotos?conv=<id>` | autorizado | Corpo = bytes JPEG (`Content-Type: image/jpeg`; `Content-Length` obrigatório, de 1 a `MAX_IA_FOTO`). Reserva a vaga do dia (linha em `ia_fotos`, INSERT condicional: `MAX_IA_FOTOS_DIA` por pessoa em 24 h), sobe com `cliente.files.upload({ file: new File([bytes], "foto.jpg", { type: "image/jpeg" }), expires_in_seconds: DIAS_IA_FOTO * 86400 })`, grava `file_id` e `expira` (o `expires_at` devolvido) e responde `{ file_id }`. Falha no envio apaga a reserva. |
| `POST /api/ia/mensagens` | autorizado | Ver 3.3. Resposta `text/event-stream` (o SSE da Anthropic como veio). |
| `POST /api/ia/conversas/<conv>/fim` | autorizado | Cliente próprio com `maxRetries: 0`; apaga na Anthropic até 40 arquivos da conversa **da própria pessoa** (`cliente.files.delete`), de 5 em 5 com `Promise.allSettled`, ignorando erros; apaga as linhas de `ia_fotos`. O resto expira sozinho. |
| `GET /api/ia/uso?dias=30` | só `ADMINS` | Por pessoa e no total: pedidos, fotos, tokens (entrada, cache gravado, cache lido, saída), custo em US$ (soma de `custo_micro`), pedidos "sem preço" (modelo fora de `PRECOS_IA`), e `cache = cache_lido / (entrada + cache_grav + cache_lido)`. |

### 3.3 `POST /api/ia/mensagens`

Corpo JSON `{ conv, v, system, tools, messages }`:

1. Tamanho do texto até `MAX_IA_CORPO` (700.000 caracteres) → senão 413 `codigo: "grande"`.
2. Conferências: `conv` válido; `system` texto de 1 a 60.000 caracteres; `tools` lista de 1 a 24 objetos, **remontados** pelo Worker só com `{ name, description, input_schema, strict: true, eager_input_streaming: true }` (`name` `[a-z_]{3,40}`, `description` texto até 2.000, `input_schema` objeto; qualquer outra chave é descartada); `messages` lista de 1 a 300, papéis só `user` / `assistant` (nunca `system`), a última é `user`. Em mensagem `user` só valem blocos `text`, `image` com `source.type === "file"` e `tool_result` (conteúdo texto, ou lista de `text` / `image` de arquivo); qualquer outro tipo → 400. Mensagem `assistant` com chave `file_id` ou `source` em qualquer profundidade → 400. Erro → 400 "Pedido inválido.".
3. Todo `file_id` achado em `messages` tem de estar em `ia_fotos` com o mesmo `conv` e o mesmo e-mail, com `expira` depois de agora + 10 min. **Uma consulta** (`SELECT file_id, expira FROM ia_fotos WHERE conv = ? AND email = ?`) comparada em memória (nunca `IN (...)`: o D1 aceita 100 parâmetros). Senão 409 `codigo: "foto"`.
4. Sem `ANTHROPIC_API_KEY` → 503 `codigo: "config"`.
5. Limites do dia, antes de gastar (24 h corridas): pedidos por pessoa (`MAX_IA_PEDIDOS_DIA` = 400) e de todos (`MAX_IA_PEDIDOS_DIA_TODOS` = 1500) por INSERT condicional em `ia_uso`; e **orçamento em tokens**: soma em `ia_uso` de `entrada + 2*cache_grav + 0.05*cache_lido + 5*saida` (unidade = token de entrada) acima de `MAX_IA_TOKENS_DIA` = 6.000.000 por pessoa (cerca de US$ 24) ou `MAX_IA_TOKENS_DIA_TODOS` = 40.000.000 (cerca de US$ 160) → 429 `codigo: "limite"`, "Limite de uso do assistente por hoje atingido.".
6. Chamada:

```js
const cliente = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 45000,   // o timeout vale só até os cabeçalhos; quem vigia o stream é o app
  ...(env.MODO_TESTE === "1" && env.ANTHROPIC_URL ? { baseURL: env.ANTHROPIC_URL } : {}) });
const resp = await cliente.beta.messages.create({
  model: env.IA_MODELO || "claude-opus-5-6",
  max_tokens: 16000,
  stream: true,
  system: [{ type: "text", text: system, cache_control: { type: "ephemeral", ttl: "1h" } }],
  tools, messages,
  cache_control: { type: "ephemeral", ttl: "1h" },          // cache automático do histórico
  output_config: { effort: env.IA_ESFORCO || "low" },       // pensa pouco: resposta rápida em campo
  betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",   // se o modelo recusar, outro responde
}).asResponse();
```

   Sem `thinking` (adaptativo é o padrão), sem `temperature`, sem `tool_choice` forçado (os três dão 400 no Opus 5.6).
7. Registro de uso sem interpretar o stream: um `TransformStream` com `transform` (guarda os primeiros 4 KB e os últimos 6 KB), `flush` e `cancel`; os dois últimos só resolvem uma promessa `fim` (`"completo"` ou `"cortado"`). Antes de devolver a resposta: `ctx.waitUntil(fim.then(registrarUso).catch(() => {}))`. `registrarUso` nunca lança: tira `usage` do `message_start` e do último `message_delta` (cumulativo: sobrescreve, não soma), `stop_reason` e o modelo; se o último `message_delta` traz `usage.iterations` (houve troca de modelo), soma tentativa por tentativa com o preço do `model` de cada uma; grava na linha de `ia_uso` os tokens, o modelo que respondeu, `parada` (`stop_reason`, ou `"cortado"` com o que tiver) e `custo_micro` (milionésimos de US$, por `PRECOS_IA`; modelo fora da tabela = `NULL`). Nunca registrar texto da conversa nem foto nos logs; em erro, `console.error(status, type, errorCode, requestID)`.
8. Erros **antes** do stream: pela classe e pelo código da biblioteca (nunca pelo texto da mensagem), nesta ordem:

| Caso | Status | `codigo` | Texto |
|---|---|---|---|
| `APIConnectionError` (inclui tempo esgotado) | 503 | `ocupado` | "O Claude está sobrecarregado agora. Tente de novo em um minuto." |
| `errorCode` `enforced_spend_limit_reached` / `contract_spend_limit_reached`, ou `PaymentRequiredError` | 402 | `gasto` | "O limite de gastos do assistente foi atingido. Avise o Gustavo." |
| `AuthenticationError` / `PermissionDeniedError` | 503 | `config` | "O assistente não está configurado." |
| `NotFoundError` com `errorCode === "file_expired"` | 409 | `foto` | "Uma foto desta conversa expirou." |
| outro `NotFoundError` | 503 | `config` | "O modelo configurado não está disponível." |
| `ContentTooLargeError` | 413 | `grande` | "A conversa ficou grande demais." |
| `RateLimitError` | 429 | `cheio` | "Muitos pedidos agora. Tente de novo em alguns segundos." |
| `InternalServerError` (inclui `OverloadedError`) | 503 | `ocupado` | (o mesmo de cima) |
| `BadRequestError` | 400 | `pedido` | "O assistente não aceitou este pedido." (única exceção ao "nunca pelo texto": `/usage limits/i` na `apiMessage` → 402 `gasto`) |
| qualquer outra coisa | 503 | `ocupado` | (o mesmo de cima) |

   A linha reservada em `ia_uso` fica com `parada = "erro:<codigo>"`. Erros **depois** do começo do stream chegam ao app como evento `error` do próprio SSE.

### 3.4 Banco (schema.sql **e** `prepararBanco`)

```sql
CREATE TABLE IF NOT EXISTS ia_pessoas (email TEXT PRIMARY KEY, desde TEXT NOT NULL)
CREATE TABLE IF NOT EXISTS ia_uso (id TEXT PRIMARY KEY, email TEXT NOT NULL, conv TEXT NOT NULL, em TEXT NOT NULL,
  modelo TEXT, entrada INTEGER NOT NULL DEFAULT 0, cache_grav INTEGER NOT NULL DEFAULT 0,
  cache_lido INTEGER NOT NULL DEFAULT 0, saida INTEGER NOT NULL DEFAULT 0, custo_micro INTEGER, parada TEXT)
CREATE INDEX IF NOT EXISTS idx_iau_email ON ia_uso (email, em)
CREATE INDEX IF NOT EXISTS idx_iau_em ON ia_uso (em)
CREATE TABLE IF NOT EXISTS ia_fotos (id TEXT PRIMARY KEY, file_id TEXT, email TEXT NOT NULL, conv TEXT NOT NULL,
  em TEXT NOT NULL, expira TEXT, bytes INTEGER NOT NULL DEFAULT 0)
CREATE INDEX IF NOT EXISTS idx_iaf_conv ON ia_fotos (conv)
CREATE INDEX IF NOT EXISTS idx_iaf_email ON ia_fotos (email, em)
```

Constantes no alto do bloco: `MAX_IA_PEDIDOS_DIA = 400`, `MAX_IA_PEDIDOS_DIA_TODOS = 1500`, `MAX_IA_TOKENS_DIA = 6_000_000`, `MAX_IA_TOKENS_DIA_TODOS = 40_000_000`, `MAX_IA_FOTOS_DIA = 300`, `MAX_IA_FOTO = 1_500_000` bytes, `MAX_IA_CORPO = 700_000`, `DIAS_IA_FOTO = 30`. `PRECOS_IA` (US$ por milhão: entrada, cache 1 h gravado, cache lido, saída): `claude-opus-5-6` e `claude-opus-5-5` 4 / 8 / 0,20 / 20; `claude-opus-5` e `claude-opus-4-8` 5 / 10 / 0,50 / 25; `claude-sonnet-5-6` 2 / 4 / 0,10 / 10; `claude-haiku-5-5` 0,10 / 0,20 / 0,01 / 0,50.

Tarefa diária: apaga `ia_fotos` com `expira` (ou `em` + 35 dias) no passado e `ia_uso` com mais de 400 dias; soma no resumo.

`wrangler.toml` `[vars]`: `IA_MODELO = "claude-opus-5-6"`, `IA_ESFORCO = "low"`. Segredo: `ANTHROPIC_API_KEY`.

### 3.5 Testes (`npm test`)

- `test/anthropic-falso.mjs`: servidor `node:http` que imita `POST /v1/files` (multipart), `DELETE /v1/files/:id` e `POST /v1/messages` com stream SSE. Lê a chave em `Authorization: Bearer` (é assim que a SDK 1.25.0 manda). Escolhe o roteiro por um marcador no texto da última mensagem: texto simples, `tool_use`, stream lento (para o teste de corte), `fallback` no começo, `fallback` no meio com `tool_use` antes, erros 400 / 402 / 404 / 404 `file_expired` / 413 / 429 / 429 de limite de gastos / 529, erro no meio do stream. Conta as chegadas por marcador (com `maxRetries: 1`, os 429 / 529 / 5xx chegam **duas** vezes). Confere que `anthropic-beta` tem `server-side-fallback-2026-07-01`, que o corpo não tem `temperature`, `thinking` nem `tool_choice`, que as ferramentas chegaram com `strict: true`, e que `/v1/files` veio em multipart com `expires_in_seconds`.
- `rodar-testes.mjs`: sobe o falso, passa `--var ANTHROPIC_URL:http://127.0.0.1:<porta>` e `--var ANTHROPIC_API_KEY:teste` ao `wrangler dev`, e roda antes `wrangler deploy --dry-run --outdir <pasta temporária>` (falha se o empacotamento falhar).
- Parte nova "10. Assistente" em `ponta-a-ponta.mjs`: quem não está na lista (403); convidado na lista (passa; usar `jwt({ preferred_username, idp })`, o atalho `teste:` nunca é convidado); rota `pessoas`; foto (tamanho, tipo, limite, reserva apagada na falha); mensagens (stream repassado byte a byte; cada validação; ferramenta com chave extra é limpa; `file_id` de outra conversa ou de outra pessoa; foto vencida pelo `expira`; registro de uso e `custo_micro`; limite de pedidos e orçamento em tokens); dois pedidos seguidos da mesma conversa com o segundo corpo começando igual ao primeiro (cache); cliente que corta no meio → `ia_uso` com `parada = "cortado"` e tokens de entrada; `uso`; `fim`; cada linha da tabela de erros.

## 4. App: permissão e ligação com o servidor

- `FUNCOES`: `["assistente", "Assistente (Claude) nos laudos e inspeções"]` no fim. **Não** entra em `NOVAS_NO_PADRAO`, `CONFIG.funcoesCampo` nem `CLIENTE_JUNTO`. No `chipsFuncoes` do **perfil padrão** o chip não aparece (a função só vale marcada na pessoa).
- `podeAssistente()` = `!!ctBase() && (ehAdmin() || (!!perm && !!perm.usuarios?.[emailDe()]?.funcoes?.includes("assistente")))`. Nunca `pode("assistente")`.
- `enviarPessoasIa()`: só o administrador fixo manda `PUT /api/ia/pessoas { usar }` com `Object.entries(perm.usuarios)` fora os recusados, onde `u?.admin || u?.funcoes?.includes("assistente")` (nunca `padraoDe`); chave de não repetir `vpx_ia_pessoas`; chamada no `salvarPermissoes` e no fim do `carregarPermissoes` (cobre abrir o app e voltar para ele). **Quem acabou de ganhar a função só vale no servidor depois que o Gustavo abrir o app com internet.**
- `iaApi(caminho, op)`: JSON ou bytes, como o `avApi` (erro `erroIa`: `e.ia = true`, `e.status`, `e.codigo`); token com `idTokenAssinatura(forcar, true)` (nunca redireciona no meio do laudo). Erros que não são `e.ia` passam por `erroEmPortugues` antes de aparecer.
- `iaStream(corpo, { sinal, aoEvento })`: `fetch` com `AbortController`; repete uma vez no 401; lê com `getReader()` + `TextDecoder`; separa os eventos SSE por linha em branco (aceita `\r\n`); chama `aoEvento(tipo, dados)`. Espera até 100 s pelo primeiro byte e, depois dele, aborta com 60 s sem nenhum byte ("O assistente demorou para responder."). A rodada inteira roda dentro de `comGravacao` e com `navigator.wakeLock?.request("screen")`.

## 5. App: a conversa

### 5.1 Onde fica cada coisa

No rascunho (gravado pelo `gravarLaudo`, síncrono):

- `laudo.ia = { conv, soltas: [chave…], feitas: { <tool_use_id>: { texto, erro } }, blocos: { <tool_use_id>: uid } }`. **Só é criado no envio da 1ª mensagem ou da 1ª foto** (abrir a tela não cria). `feitas` = ferramentas já aplicadas da última resposta (zerado quando a mensagem com os `tool_result` entra em `api`).
- `laudo.r[k].ia` = `true` (preenchido pelo assistente, falta conferir) | `"ok"` (conferido) | `"nc"` (PDF gerado sem conferir). Mexer no item à mão apaga a marca.
- `laudo.rev = { med: { <chave>: true | "ok" | "nc" }, recom: true | "ok" | "nc" }` = o mesmo para medidas e recomendações.
- `laudo.ia` **não** vai para os "Dados para reabrir": `guardarDadosLaudo` grava uma cópia sem `ia` e lê as fotos por `fotosItensLaudo(l)` (só `x.fotos`); `todasFotosLaudo(l)` (itens + `l.ia?.soltas`) serve só para apagar. `reabrirLaudo` faz `delete l.ia` depois de montar o rascunho. As marcas `r[k].ia` e `rev` acompanham o laudo pausado.
- `laudoIniciado()` e `itensContinuar()` contam `l.ia` ("Conversa com o assistente").

No IndexedDB, store `arquivos`, chave `chat:<conv>` (`lerChat`, `gravarChat`, `apagarChat`):

```js
{ v: IA_V, conv, seg: 1,
  sys, tools,              // congelados no começo do segmento
  api: [ { role, content } ],   // mensagens do segmento atual, EXATAMENTE como foram enviadas e como vieram
  ui: [ { id, de: "tec" | "ia" | "app", t, em, fotos: [chave], acoes: [ acao ], pend, erro } ],   // o que a tela mostra
  fila: [ { id, t, fotos: [chave] } ],   // mensagens do técnico que ainda não foram para o servidor
  rasc: { t, fotos: [chave] },           // o que está escrito e escolhido no campo, ainda sem Enviar
  fotos: { "<chave laudo:…>": { rot: "F3", file_id, em } },
  nFoto: 3,
  visto: { … },            // estado do formulário que o Claude conhece (estadoIa)
  ultima: "<ISO da última resposta>" }
```

- `esquecerChatLaudo(l)`: apaga os arquivos de `l.ia.soltas`, `delete l.ia`, `apagarChat(conv)`, guarda o `conv` em `convsEsquecidas` (memória) e chama `POST /api/ia/conversas/<conv>/fim` em segundo plano. Chamado: no `salvar()` depois de o PDF entrar na fila e **antes** do `guardarDadosLaudo(…, "concluido")`; no `pausarLaudo` antes do `guardarDadosLaudo`; e em todo lugar que hoje faz `todasFotosLaudo().forEach(apagarFotoLaudo)` (limpar, trocar tipo, descartar, reabrir por cima, OS, novo).
- Ao abrir o app: varrer o store `arquivos` com `getAllKeys(IDBKeyRange.bound("chat:", "chat:\uffff"))` e apagar os `chat:<conv>` que não são `rascunhos.laudo.ia?.conv` nem `rascunhos.insp.ia?.conv`.
- Ao abrir o assistente com `laudo.ia.conv` sem `chat:<conv>` no aparelho: apagar as soltas e começar `conv` novo.
- **Toda continuação** (foto enviada, evento do stream, ferramenta, `gravarChat`) confere antes de escrever: `assist.ger === ger && laudo === ld && rascunhos[chaveRasc(ld)] === ld && ld.ia?.conv === conv`; senão descarta (foto recém-gravada: `apagarFotoLaudo`). `assist.ger` aumenta em todo fechar e esquecer. `gravarChat` recusa `conv` que está em `convsEsquecidas`.
- `IA_V` (número) muda quando o texto do sistema ou as ferramentas mudam. Conversa com `v` diferente começa segmento novo.

### 5.2 O que o Claude recebe

- **`system`** (`PROMPT_IA`, seção 6): regras fixas. Sem data, sem estado: nada que mude no meio.
- **1ª mensagem do segmento**: bloco de texto `<contexto_do_laudo>` (`contextoIa(l)`): tipo e norma, cliente (`l.cli || cliente`), técnico, endereço, responsável técnico (só para saber), **o quadro dos blocos** (`hid#3 = Hidrante 2 - Garagem`: o técnico fala o número que vê na tela; na inspeção o nome leva o sistema na frente), **todos os itens** por bloco (`chave | texto | situação | observação | fotos`), medidas (`chave | rótulo | valor`), seções que repetem (`adicionar_bloco("hid")`), a **exigência da norma por item** (2º campo de `REFS_LD`, só como referência), recomendações atuais, e, na inspeção, os sistemas marcados e os que existem. Não manda acompanhante nem ART.
- **Toda mensagem do técnico** é montada na hora do envio, nesta ordem: `tool_result` (se houver), para cada foto `[Foto F7]` + a imagem (`{ type: "image", source: { type: "file", file_id } }`), o texto do técnico, e por último um bloco do app: `[Agora: dd/mm/aaaa hh:mm]` + `<mudancas_no_formulario>` (o que mudou à mão ou por Desfazer desde o estado que o Claude conhece: comparação de `estadoIa(l)` com `chat.visto`; inclui situação, observação e fotos por item, medidas, blocos, sistemas, cliente, recomendações; quando os blocos mudaram, repete o quadro inteiro). Esse bloco é **recalculado em todo envio e reenvio**.
- Fotos: a cópia de 1400 px (`reduzirFotoLaudo`), até 6 por mensagem. Ao escolher, cada foto é reduzida, gravada (`gravarFotoLaudo`), posta em `laudo.ia.soltas`, em `chat.rasc.fotos` e ganha rótulo (`F1`, `F2`…) **antes** de qualquer envio. O envio ao servidor (`POST /api/ia/fotos`, 2 por vez) acontece quando a mensagem sai. `garantirFileIdIa(chave)`: foto sem `file_id`, com mais de 29 dias ou depois do erro `foto` é enviada de novo a partir do IndexedDB.

### 5.3 Ferramentas (`FERRAMENTAS_IA`; todo campo em `required`; opcional = aceita `null`; `additionalProperties: false`)

| Nome | Entrada | Efeito |
|---|---|---|
| `registrar_itens` | `{ itens: [{ item, situacao: "conforme" \| "nao_conforme" \| "nao_se_aplica" \| "sem_resposta" \| "manter", base: "tecnico" \| "foto", observacao: string \| null, fotos: [string] \| null, trocar: boolean }] }` | Situação, observação e fotos de cada item. |
| `registrar_medidas` | `{ medidas: [{ medida, valor }] }` | `laudo.med[chave]` (inclui `<bloco>.local`). |
| `adicionar_bloco` | `{ secao, local: string \| null }` | Nova instância de seção que repete. |
| `adicionar_sistema` | `{ sistema }` | Só inspeção: marca um sistema (nunca desmarca). |
| `escrever_recomendacoes` | `{ texto }` | Texto das recomendações. |
| `consultar_pendencias` | `{}` | Lê do formulário o que falta. |

`executarFerramentaIa(nome, entrada, ctx)` devolve `{ texto, erro, acoes: [acao] }`. Regras gerais:

- Recusa tudo se `$("tela-assist").hidden` ("O assistente foi fechado."), `ldOcupado`, `enviando`, ou se a conferência de continuação (5.1) falha. **Nenhuma ferramenta escreve no formulário com a tela do assistente fechada.**
- Valida a entrada à mão (tipos, chaves). Entrada que não é JSON válido → erro `INVALID_JSON`. Chave que não existe → erro com as chaves parecidas. Só chaves de `blocosLaudo()`.
- Texto que vai para o formulário passa por `pdfLimpo`.
- Muda `laudo.r[k]` **no lugar** (nunca troca o objeto), depois `const w = $("li-" + k); if (w) { pintarItem(w, k); … }` e escreve o `textarea.li-obs` à mão (o `pintarItem` não escreve); no fim `mudouLaudo()`.
- Grava `laudo.ia.feitas[tool_use_id]` junto com a mudança (mesmo `gravarLaudo`).
- Todo resultado repete o par `uid = nome na tela` dos blocos citados.

`registrar_itens`, por item (erro em um item não impede os outros):

- `situacao`: C / NC / NA / vazio / não muda. `observacao`: `null` = não muda; texto = troca; `""` = apaga **só** se `trocar` é `true` ou a observação foi escrita pelo assistente (senão é tratado como `null`). Observação: uma frase, até 300 letras, sem quebra de linha (maior = erro).
- **Trava de troca:** item que já tem situação ou observação e **não** tem a marca `ia === true` (respondido à mão ou já conferido) só muda com `trocar: true`; sem isso, erro só naquele item: "Este item já foi respondido pelo técnico (Não conforme: '…'). Só troque se ele pediu para mudar este item."
- **Trava de base:** `SO_PALAVRA_IA` (conjunto de chaves no formato do `REFS_LD`: teste, funcionamento, medição, "conforme projeto", documento não fotografado): `conforme` com `base: "foto"` → erro "Este item só pode ser marcado pelo que o técnico disser. Pergunte.". `nao_se_aplica` só com `base: "tecnico"`. `VALIDADE_IA` (teste hidrostático, recarga, bateria, flexível / regulador, AVCB, laudo de SPDA): `conforme` com `base: "foto"` exige observação com a data lida; sem ela, erro.
- **Resultado final:** situação final NC com observação final vazia = erro naquele item, sem gravar nada dele. NC novo ganha a sugestão de serviço (`sugestaoServico`), como no toque.
- **Fotos:** rótulos `F…`. Uma foto fica em **um item só**: está nas soltas → liga (tira de soltas, `push` em `x.fotos`, sem regravar o arquivo); está em outro item → move (com linha de ação própria); sem arquivo (`lerFotoLaudo` vazio ou em `fotosLdRemovidas`) → erro "A foto F2 foi apagada.". Nunca usar `fotoLaudoRemovida` para mover.
- Marca `laudo.r[k].ia = true`.

`registrar_medidas`: valor sem unidade; se o rótulo do campo termina com unidade entre parênteses, tem de ser número (`^\d+([.,]\d+)?$`), guardado com vírgula; senão erro. Não converte unidade. O campo ganha `data-med` (achar com `[...raiz.querySelectorAll("input[data-med]")].find(e => e.dataset.med === k)`: as chaves têm `#` e `.`). Marca `laudo.rev.med[k] = true`.

`adicionar_bloco`: só seção de `defDe(laudo).secoes` com `repetir` (na inspeção, de sistema marcado). **Se a seção tem um bloco vazio, devolve esse** (o app já cria o bloco 1 ao escolher o tipo). Com `local`, se já existe bloco com o mesmo local (sem acento), devolve esse. No máximo 5 blocos novos por mensagem do técnico. Idempotente: `laudo.ia.blocos[tool_use_id] = uid`. Usa `adicionarBlocoLaudo(sId)` (função nova, tirada do botão "+ Adicionar"; o botão passa a chamá-la) e termina com `montarLaudo(); mudouLaudo()`. Devolve o `uid`, o nome na tela e as chaves dos itens e medidas.

`adicionar_sistema`: **não** chama `alternarSistema` (é um alternador: tiraria o sistema se já estivesse marcado). Confere `tipo === "insp"`, id em `INSPECOES`; já marcado = devolve os itens, sem erro; senão `laudo.sist.push(id)`, e se a seção repete, `laudo.rep[id] = [id + "#1"]`; `montarLaudo(); mudouLaudo()`.

`escrever_recomendacoes`: se `laudo.recom` tem texto que o assistente não escreveu (sem a marca `rev.recom === true`), **acrescenta no fim**; só troca o texto que ele mesmo escreveu. Marca `laudo.rev.recom = true`.

`consultar_pendencias`: itens sem resposta por bloco, NC sem observação, `faltaLaudo()?.texto`, o que só o técnico faz (responsável, conclusão, assinatura), quantos faltam conferir e quantas fotos estão sem item.

### 5.4 Ações, Desfazer e conferência

- `acao` = `{ id, tipo: "item" | "foto" | "med" | "recom" | "bloco" | "sistema", rotulo, base, troca, antes, depois, desfeito }`. **Uma linha e um Desfazer por item, por medida e por campo** (não por ferramenta). Exemplo: "Hidrante 1 · Abrigo: Não conforme · 'obstruído por caixas' · F3 · pela foto" + **Desfazer**. Troca de resposta do técnico mostra antes e depois, em âmbar ("era Não conforme: teste vencido em 2024 → agora Conforme"). Resposta com mais de 3 linhas ganha "Desfazer tudo desta resposta".
- `desfazerAcaoIa`: devolve cada campo ao valor de antes **só se ele ainda tem o valor que o assistente pôs** (padrão do "Tudo conforme"). Serviço: se `x.serv` ainda é igual ao `depois`, repõe o `antes` (ou `delete`) e escreve `.sv-desc`, `.sv-qtd`, `.sv-un` à mão. Foto volta para as soltas (ou para o item de onde veio) só se a chave ainda está em `x.fotos`. Bloco: `removerBlocoLaudo(uid)` (função nova, tirada do botão Remover) só se está **vazio** = nenhum item com situação, observação ou foto e nenhuma medida além das que a própria ação pôs. Sistema: o mesmo, sem pergunta. Não mexe em `datas` nem `diaAuto`. O Claude fica sabendo pelo `<mudancas_no_formulario>` seguinte.
- **No formulário:** item com `ia === true` mostra a etiqueta "Assistente" e o botão **Conferido** (44 px; vira `ia = "ok"`); cada bloco ganha "Conferi este bloco" ao lado do "Tudo conforme"; medida e recomendações com marca mostram a mesma etiqueta. Tiram a marca (apagam): clique de situação, observação, serviço, "Tudo conforme", digitar na medida ou nas recomendações. A barra de progresso mostra "N para conferir" e, sem item sem resposta, o toque vai ao próximo marcado. Etiquetas e conferência **não dependem de `podeAssistente()`** (laudo reaberto por quem não tem a função).
- **Antes do PDF** (`salvar()`, ramo laudo/inspeção, logo depois de `faltaLaudo() === null`), se há marcas `true` ou fotos sem item: `const rasc = laudo; r = await perguntar({ titulo: "N respostas do assistente ainda não foram conferidas", texto, nao: "Conferir agora", sim: "Gerar sem conferir", destaqueNao: true })`. O texto lista até 8 (trocas, "pela foto" e Não conformes primeiro; depois medidas) e, se houver, "N fotos mandadas ao assistente não foram ligadas a nenhum item: não saem no PDF e serão apagadas.". Depois da pergunta: se o modo mudou, `laudo !== rasc` ou `enviando` → sai; `enviandoFundo` → aviso e sai; resposta nula (inclusive o "voltar") → rola até o primeiro marcado e sai; senão confere `faltaLaudo()` de novo e segue. As marcas **só mudam depois de `gerarLaudoPDF` dar certo**: `true` vira `"nc"`. A pergunta nunca entra no `faltaLaudo()`.
- `pausarLaudo` com fotos sem item pergunta antes ("N fotos … serão apagadas").

### 5.5 A fila e a rodada

- **Enviar** põe a mensagem em `ui` (com `pend: true`) e em `chat.fila`, grava, e chama `processarFilaIa()`. Funciona **sem internet** (balão âmbar "Guardada no celular. Vai quando o sinal voltar.") e **durante uma resposta** (a próxima sai quando a rodada termina).
- `processarFilaIa()` só roda com a tela do assistente aberta, com internet, sem `ldOcupado` / `enviando`. Para cada mensagem da fila: envia as fotos que faltam, monta a mensagem `user` (5.2) e faz a rodada. Com o assistente aberto, roda sozinho no evento `online`; fechado, o botão Assistente mostra um ponto e "N a enviar".
- Se a última mensagem de `api` é `user` sem resposta (falhou ou foi parada), a mensagem seguinte é **acrescentada nela** (depois dos `tool_result`), nunca uma segunda `user` seguida. Limite: 6 fotos e 18 blocos por mensagem; passou, a pendente vai sozinha primeiro.
- **Rodada:** `iaStream` → monta a resposta pelos eventos (`message_start`, `content_block_start`, `content_block_delta` com `text_delta` / `input_json_delta` / `thinking_delta` / `signature_delta`, `content_block_stop`, `message_delta`, `message_stop`; `content_block_stop` com `incomplete: true` → tira o bloco daquele índice; ignora `ping` e tipos desconhecidos; `error` = falhou). O texto aparece enquanto chega. Antes de olhar o `stop_reason`: se `content` tem um bloco `fallback` que **não é o primeiro**, a resposta não entra em `api`, nenhuma ferramenta roda e o app repete o pedido sozinho uma vez.
  - `end_turn`: guarda a mensagem `user` como foi enviada e a resposta em `api`; atualiza `visto` e `ultima`.
  - `tool_use`: guarda a resposta **inteira e sem editar** (blocos `thinking`, mesmo vazios, e `fallback` inicial como vieram), aplica as ferramentas na ordem, acrescenta **uma** mensagem `user` com todos os `tool_result` (erro = `is_error: true`) e pede de novo. No máximo 8 voltas por mensagem do técnico.
  - `max_tokens`, `refusal`, `schema_enforcement_failed`, stream cortado ou evento `error`: a resposta **não** entra em `api` e nenhuma ferramenta roda; aviso com "Tentar de novo" (`schema_enforcement_failed` tenta sozinho uma vez).
  - `model_context_window_exceeded` ou erro `grande` / `foto` / `pedido`: segmento novo (5.7) e tenta de novo **uma** vez; falhou de novo, aviso.
- **Parar** e **fechar a tela** (botão, "voltar" do celular, Esc, `fecharTelasPorCima`, `mostrar`, `aplicarModo`) são a mesma coisa: aborta o stream e os envios de foto; resposta pela metade é descartada; o que já foi aplicado continua, com Desfazer; a fila fica guardada.
- **Retomar** (o iPhone fecha o app no meio): stream cortado com o app escondido, ou até 5 s depois de voltar, é refeito sozinho uma vez no `visibilitychange`. Ao abrir o assistente: se a última de `api` é `assistant` com `tool_use` sem resultado, **não aplica nada**: para cada `tool_use`, usa o resultado de `laudo.ia.feitas` se existir; senão responde `is_error` "Não aplicado: o aplicativo foi fechado. Confira o estado atual antes de refazer."; a rodada continua quando o técnico mandar a próxima mensagem ou tocar em "Continuar". Mensagem pendente há mais de 10 min mostra "Tentar de novo" e "Descartar" (descartar só se ela não tem `tool_result`).
- `ldOcupado` (variável do módulo): `true` dentro de `try { … } finally { ldOcupado = false; atualizarBotao(); }` no ramo laudo/inspeção do `salvar()` (depois da pergunta de conferência) e no `pausarLaudo()`. É cinto de segurança: com a tela do assistente aberta, Salvar e Pausar não são alcançáveis. `abrirAssist()` não abre com `ldOcupado` ou `enviando`.

### 5.6 Regras do histórico (a Anthropic confere)

- Cada resposta guardada volta **idêntica** nos pedidos seguintes: nunca filtrar, reordenar, cortar nem "limpar" blocos (nem `thinking` vazio).
- `sys` e `tools` não mudam dentro do segmento.
- Só a **última mensagem `user` sem resposta** pode ser refeita.
- Ferramentas só rodam com o stream completo (`message_stop`) e `stop_reason === "tool_use"`.
- Todos os `tool_result` de uma resposta vão numa mensagem só, antes de qualquer texto.

### 5.7 Segmento novo

Quando: `api` com mais de 120 mensagens; texto do pedido acima de 350.000 caracteres; `IA_V` diferente; última resposta há mais de 60 min (o cache já venceu e o formulário é a fonte da verdade); erros `grande` / `foto` / `pedido`. O que faz: `seg++`, `api = []`, `sys` / `tools` atuais, `visto` zerado; a 1ª mensagem leva o contexto completo de novo e lista as fotos sem item com seus rótulos (imagens até 20, reenviadas por `garantirFileIdIa`). A tela mostra "A conversa recomeçou. O que está no formulário continua valendo.". O `conv` não muda.

## 6. Texto do sistema (`PROMPT_IA`)

Em português, curto, por princípios. O que tem de estar:

- Quem é: assistente de campo da VPX dentro do app; o técnico está na vistoria, no celular, com uma mão. Respostas de 1 a 3 frases, texto simples, **sem markdown e sem emoji**. No máximo **uma pergunta** por resposta.
- **Grave com as ferramentas** o que o técnico disser e o que a foto mostrar com clareza, sem pedir confirmação antes (o app mostra Desfazer). Depois diga em uma frase o que gravou, repetindo números e datas.
- O texto de cada item descreve a **condição conforme**. "Conforme" só com a palavra do técnico ou foto clara; item com mais de uma condição só é Conforme pela foto se todas aparecem. **Teste, funcionamento e medição só pela palavra do técnico.** Se a foto e a fala não batem, pergunte e não grave. Não responda item que o técnico não citou e que a foto não mostra. Itens "quando houver / se houver / quando exigida" são candidatos a N/A: pergunte uma vez e vale para os outros blocos iguais.
- `base` diz de onde veio cada resposta ("tecnico" ou "foto"): seja honesto, o app confere.
- **Não mude item que o técnico já respondeu**, a não ser que ele peça para mudar aquele item (`trocar`). "Tudo certo" vale só para os itens ainda sem resposta.
- Não conforme sempre com observação objetiva do que foi encontrado (uma frase, sem citar norma). A referência da norma, o risco e a prioridade entram sozinhos no PDF.
- **Nunca** citar número de item nem trecho de NBR. Usar hífen, aspas simples, "ohms", "CO2".
- Cada foto vem com `[Foto Fn]`: ligar ao item que ela comprova. Sem local claro: grave o resto da mensagem, deixe a foto sem item e faça uma pergunta só. Foto ilegível: pedir outra mais de perto. Data lida em etiqueta vai na observação ("Etiqueta: validade 03/2027").
- Blocos: o técnico fala o número que vê na tela; traduza pelo quadro. Use o bloco vazio antes de criar outro. Se o local que ele diz não bate com o do bloco, pergunte.
- Medidas: só o número, sem unidade, sem converter.
- Recomendações: só quando o técnico pedir ou ao fechar o laudo; uma linha por Não conforme ("- Bloco: o que corrigir"); sem dimensionar, sem prazo, sem norma.
- Antes de dizer o que falta ou que está completo, chame `consultar_pendencias`.
- Não decide a conclusão nem o responsável, não assina; pode sugerir a conclusão no texto.
- `<mudancas_no_formulario>` vale mais que a memória da conversa. Mensagem antiga com formulário mudado: vale o formulário.
- Inspeção: não substitui os laudos técnicos; não tem Apto / Não apto.
- Cuidados do CLAUDE.md: não afirmar validade de "12 meses" para AVCB; não afirmar que fio-terra, DR e SPDA são exigidos na renovação de edificação existente.

## 7. Tela

- **Entrada:** `#btn-assist` na barra de baixo do formulário, à esquerda do botão de gerar (`.modo-laudo .barra-in{grid-template-columns:auto 1fr}` no celular; 56 × 52 px, ícone `i-assistente` em cima e "Assistente" embaixo, 12 px; ponto laranja quando há algo pendente). O estado é calculado na **cauda** do `atualizarBotao`, para todos os modos: `hidden = !((modo === "laudo" || modo === "insp") && podeAssistente())`; `disabled = enviando || ldOcupado || !laudo.tipo || !(laudo.cli || cliente)`. O `onclick` é ligado uma vez, fora do `atualizarBotao`. Na inspeção abre mesmo sem sistema marcado.
- **Tela** `tela-assist` (`.tela-avcb` com `.avcb-topo > .avcb-voltar` e `.avcb-corpo`, antes da `tela-perfil` no HTML): topo "‹ Laudo" / "‹ Inspeção", título "Assistente", "N de M itens", link "Sobre o assistente" e "Limpar conversa" (pergunta antes, diz quantas fotos sem item serão apagadas; não mexe no laudo). Faixa "Fotos sem item (N)" quando há. Corpo com as classes `.chat-*` (lista `role="log"` + campo preso embaixo), desenhado por um desenhista próprio que acrescenta e atualiza balões no lugar (o `conversa()` refaz tudo e não serve para stream).
- **Balões:** técnico à direita (miniaturas com o rótulo "F7"; toque abre no visualizador; "foto removida" quando o arquivo não existe mais), assistente à esquerda (`textContent` com quebras de linha, nunca HTML; `aria-live="off"` enquanto chega), linhas de ação com Desfazer, avisos do app no centro. Enquanto trabalha: "Enviando as fotos…" / "Pensando…" / "Preenchendo o laudo…".
- **Campo, no celular:** `[Foto] [texto que cresce] [um botão só à direita]`: microfone com o campo vazio (se houver suporte), **Enviar** quando há texto ou foto, **Parar** durante a resposta com o campo vazio. Foto = `<input type="file" accept="image/*" multiple>` sem `capture` (igual ao do item). Fotos escolhidas aparecem em miniaturas acima do campo, com rótulo e ×. No computador: "Escolher fotos", Enter envia e Shift+Enter pula linha, arrastar e colar imagem entram como fotos.
- **Microfone:** só se existir `SpeechRecognition` / `webkitSpeechRecognition` (`lang = "pt-BR"`, `continuous = false`; o resultado final é acrescentado ao que já está no campo; para ao enviar, ao sair do campo e no `visibilitychange`). Erro `not-allowed` / `service-not-allowed` esconde o botão e avisa "O microfone do app não funciona neste aparelho. Use o microfone do teclado.". Sem suporte, o texto de exemplo diz "Escreva ou use o microfone do teclado".
- **Primeira vez e "Sobre o assistente":** explicação curta, três sugestões de toque e o aviso: "O que você escreve, fala e fotografa aqui vai, junto com os dados deste laudo (cliente, endereço e respostas), para o Claude, da Anthropic, fora do Brasil, e fica guardado lá por até 30 dias. Não fotografe pessoas nem documentos pessoais. Confira o que o assistente preencher: quem assina o laudo é você."
- Todo alvo com 44 px ou mais (× das miniaturas e Desfazer com área invisível em `::after`).
- Ícones novos no sprite: `i-assistente`, `i-microfone`, `i-parar` (24×24, mesmo traço, um detalhe laranja). Sem emoji.
- CSS num bloco "Assistente (Claude)" no fim do `<style>`; escuro só em `@media (prefers-color-scheme:dark)`; pesos com reserva (`var(--p7,700)`, `var(--p6,600)`), porque as variáveis de peso ainda não estão publicadas.
- Teclado do iPhone: `ajustarAssist()` com `visualViewport` (modelo: `ajustarDlgCom`). Campo com letra de 16 px ou mais. Ao enviar, `campo.blur()` antes de limpar.
- Duo: a única regra própria é `html.duo-col #tela-assist .chat-campo{padding-right:calc(16px + var(--faixa))}`.

Ganchos no resto do app:

- `popstate`: logo depois do ramo da `tela-perfil`: `if (!$("tela-assist").hidden) { if (!history.state?.assist) fecharAssist(false); return; }` (passo `{ assist: true }`; visualizador e perguntas são tratados antes).
- `fecharTelasPorCima`: `fecharAssist(false)`. `fecharVisor`: acrescentar `&& $("tela-assist").hidden` na conta da rolagem. `mostrar()` e `aplicarModo` fecham o assistente ao sair do formulário (`history.replaceState({ trab: true }, "")` se o passo era `{ assist }`).
- `rascunhoAberto`: `|| assistComAlgo()` (texto no campo, fotos escolhidas ou rodada em andamento), para o Backspace do computador não fechar a tela.
- Arrastar no computador: com a `tela-assist` à vista, as imagens soltas entram como fotos do campo (ramo antes dos outros no `drop`).
- O bloco "Assistente" fica junto do bloco das Avaliações (antes do `iniciarApp` e do `montarLaudo()` do nível de cima do script). Nenhuma função do laudo usa `let` / `const` do bloco declarado depois desse ponto.

## 8. Administração

Cartão "Assistente (Claude)" na Administração (só administrador fixo): pedidos e custo do mês (`GET /api/ia/uso?dias=30`), por pessoa, "Aproveitamento do cache: N%" (âmbar abaixo de 60% com mais de 50 pedidos), a frase "O valor certo está na fatura da Claude Platform." e o aviso de dados da seção 7. Sem a chave configurada: "Falta pôr a chave da Anthropic na Cloudflare.".

## 9. Custo (estimativa de 01/01/2027, a conferir com o uso real)

Opus 5.6: US$ 4 por milhão de tokens de entrada, US$ 20 de saída, cache lido US$ 0,20, cache gravado (1 h) US$ 8. Uma foto de 1400 px ≈ 1.900 tokens. Um laudo com 30 fotos e 40 mensagens, com o cache de 1 hora: **cerca de US$ 2** (sem cache seriam uns US$ 15: por isso o cache é obrigatório). Não inclui os tokens de pensamento (cerca de US$ 0,20 a cada 10 mil). Depois de uma pausa de mais de 1 hora a conversa recomeça num segmento novo, que é barato (só o estado do formulário). Teto do servidor: cerca de US$ 24 por pessoa por dia e US$ 160 por dia no total. O cartão da Administração mostra o número real.

## 10. O que o Gustavo precisa fazer (uma vez)

1. Criar a conta em `https://platform.claude.com/` e comprar créditos (mínimo US$ 5).
2. Criar um workspace "VPX app".
3. **Obrigatório, antes de criar a chave:** pôr um limite mensal de gastos **no workspace** e um aviso por e-mail (Spend limits).
4. Criar a chave de API do workspace.
5. No painel da Cloudflare: Workers & Pages → `vpx-assinatura` → Settings → Variables and Secrets → Add → tipo **Secret**, nome `ANTHROPIC_API_KEY`, valor = a chave.
6. Ler o aviso de dados (seção 7) e decidir se os clientes precisam ser informados de que fotos e dados do laudo passam pela Anthropic.
7. No app: Administração → marcar a função "Assistente (Claude) nos laudos e inspeções" para quem vai usar e salvar.

## 11. Ficou para depois

Câmera do app dentro da conversa (várias fotos seguidas); resposta em voz alta; painel lateral no computador; conversa que continua depois de pausar; o assistente preencher endereço, acompanhante, ART e serviço para orçamento; o assistente em outras telas (visita, serviço, brigada); apagar na hora todas as fotos da Anthropic quando a conversa tem mais de 40.

## 12. O que mudou depois da revisão do código (vale por cima das seções acima)

### Servidor

- `POST /api/ia/fotos`: espera total de 60 s no envio (`ESPERA_IA_FOTO`); passou disso, 503 `ocupado` e a vaga volta. O `file_id` só é gravado se a conversa ainda existe (`WHERE id = ? AND conv = ?`); encerrada no meio do envio = 409 e o arquivo é apagado na Anthropic.
- `/fim`: as linhas de `ia_fotos` ficam, sem `file_id` e sem a conversa, para as fotos continuarem contando no limite de 300 por dia e no uso; a tarefa diária as tira.
- A linha reservada em `ia_uso` nasce com uma estimativa em `entrada` (letras do corpo / 3 + 2.000 por bloco de imagem), para pedidos simultâneos também baterem no orçamento; o uso real a troca; erro antes da resposta zera; corte sem `message_start` mantém. A estimativa não conta a saída: o limite mensal no workspace da Anthropic continua necessário.
- Créditos zerados (400 com "credit balance") também viram 402 `gasto`.

### Regras e executor (IA_V = 2)

- Não conforme só deixa de ser Não conforme com `trocar: true` e com a observação nova (ou vazia): a do defeito não fica no item Conforme. Foto de item já respondido ou conferido pelo técnico só sai com `trocar: true`.
- `SO_PALAVRA_IA`: 123 dos 186 itens (entraram os de seção única que falam de várias peças ou da instalação inteira). Validade exige a data na observação da mesma chamada. O que foi recusado pela base não passa com base `tecnico` até a próxima mensagem do técnico (`turno.recusados`).
- `adicionar_bloco`: devolve o bloco de mesmo local só se ele está sem respostas; senão abre outro e avisa.
- `registrar_medidas`: valor posto à mão ou conferido não é trocado nem apagado; `1.250` é recusado por ser ambíguo.
- Observação e recomendações com NBR / ABNT são recusadas; na inspeção, apto / inapto nas recomendações também.
- Recomendações: linhas iguais às do técnico não se repetem; se só sobram as já conferidas, as do assistente que estavam depois saem.
- Desfazer: a mudança mais nova do mesmo item, medida, recomendação ou foto sai primeiro (aviso, e o botão continua).

### Fila, fotos e retomada

- `pausarLaudo` e `salvar()` perguntam antes quando há mensagens não enviadas ou resposta pela metade (`perdasIa`, `perguntaPerdasIa`).
- `/fim` que não foi (sem internet) fica em `vpx_ia_fins` e é refeito (`enviarFinsIa`).
- Cada envio de foto desiste com 120 s. Foto sem item de antes que não sobe não segura a mensagem.
- Escolher foto marca o dia da visita; mensagem só quando fica guardada sem internet.
- O segmento não recomeça enquanto a última resposta espera resultados de ferramentas.

### Tela

- Por 0,7 s depois do Enviar o botão ignora Parar e microfone. Com a tela aberta não aparece o aviso "Guardada no celular" (o balão já diz).
- Passos do histórico: `{ trab: true, dup: true }` ao fechar por outra tela; `voltarInicio` usa `history.go(-2)` nesse caso.

### Câmera embaixo, como no app do Claude (02/01/2027, vale por cima do menu do "+" no celular)

O "+" abre a `#cam` com a classe `janela` (`abrirCameraAssist`, `cam.janela = true`) num cartão preso embaixo (8 px da borda, cantos de 36 px, largura do campo, 42% da altura da tela: medidas da foto do app do Claude no Duo fechado). `#tela-assist.com-camera` aumenta o `padding-bottom` do campo em `--cj-h` + 16 px, então o campo e a conversa sobem como com o teclado (`descerCampoCam` desfaz). × à esquerda e lanterna à direita em cima; galeria, disparo e PDF embaixo; o zoom (pinça) só mostra os números depois de aproximar. A imagem preenche o cartão (`object-fit:cover`) e a foto sai com o mesmo recorte (`propCam`, `recorteCentro(…, prop)`). Cada foto passa por `fotosAssist` e a câmera continua aberta até as 6 (`astTela.preparando` segura o Enviar enquanto a foto entra) e também enquanto se grava a fala. Fecha ao enviar, no ×, no "+", ao tocar no campo de texto, ao tocar na conversa (rolar não fecha; um botão da conversa vale e fecha), arrastando o cartão para baixo, no "voltar" e ao sair do assistente. Deitado (tela baixa): câmera em tela cheia, sem recorte. No iPhone, a galeria passa pelo menu do sistema (não dá para pular); o PDF abre direto. Computador: continua o menu.

### Conversa (02/01/2027)

Só as mensagens do técnico têm balão; o texto do assistente (`.ast-ia`, também o que está chegando) vai direto no fundo, na largura toda, e as linhas do que ele gravou (`.ast-ac`) ficam em caixas brancas (escuras no modo noturno). Vale por cima do "assistente à esquerda" em balão.

### Voz (01/01/2027)

**Segurar para falar (02/01/2027, vale por cima do "um botão só à direita"):** `#assist-mic` sempre à vista e `#assist-acao` só Enviar/Parar. Encostar o dedo já começa a gravar; soltar depois de 0,35 s transcreve e envia (com o que houver no campo e as fotos escolhidas); soltar antes = toque comum (texto no campo); arrastar 70 px = apaga; `pointercancel` = texto no campo, sem enviar; dedo saiu para responder à permissão do aparelho = avisa "Microfone pronto"; 1 minuto = para e deixa no campo. Erro na transcrição: "Tentar de novo" também envia.

O microfone do app grava a fala (`MediaRecorder`, até 60 s, webm ou mp4) e `POST /api/ia/voz` (corpo = áudio em base64, texto puro) devolve `{ texto }`, pelo Workers AI (`[ai] binding = "AI"`, `@cf/openai/whisper-large-v3-turbo`). Não usa o reconhecimento de voz do navegador porque no iOS 27 ele só funciona uma vez a cada abertura do app (bug 326069 do WebKit). 422 `audio` = o modelo não leu o formato: o app converte para WAV de 16 kHz e tenta uma vez. Limites em 24 h: 200 gravações por pessoa e 800 no total (`ia_voz`, só e-mail e hora); a cota grátis da Cloudflare dá uns 214 minutos por dia e, no plano grátis, acabar só dá erro. Nem o áudio nem o texto são guardados ou vão para os logs. Falhou: o áudio fica na memória e o aviso tem "Tentar de novo". Para testar com o modelo de verdade, `wrangler dev` sem `--local`; nos testes, `VOZ_FALSA`.

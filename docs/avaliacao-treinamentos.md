# Avaliação dos treinamentos de brigada (pesquisa de satisfação do cliente)

Pedido do Gustavo em 26/11/2026: "uma área onde eu possa mandar uma pesquisa para o meu cliente, para que o meu cliente avalie o
treinamento de brigada… vários itens do treinamento, assim como também o instrutor… um link… o cliente responda no celular ou no
computador dele e isso vai ficando registrado no aplicativo, para que eu possa saber o que melhorar no meu treinamento, ou o conteúdo,
ou a carga horária, ou até o instrutor".

## Visão geral

- O cliente **não tem conta da Microsoft**: a pesquisa precisa de um lugar na internet que aceite respostas de qualquer pessoa.
  Usamos o **mesmo servidor da assinatura de contratos** (Cloudflare Worker `vpx-assinatura`, banco D1, e-mails pela Resend;
  ver [assinatura-contratos.md](assinatura-contratos.md)). Nenhuma permissão nova da Microsoft.
- **Um link por treinamento** (`<URL_PUBLICA>/a/<token>`), que aceita **várias respostas**: o responsável que contratou
  (síndico, gestor, administradora) e os participantes (brigadistas). Cada resposta diz quem respondeu (papel) e, se a pessoa
  quiser, o nome (opcional).
- O link vai **pelo WhatsApp**, **por e-mail** (o servidor manda, com o botão "Avaliar o treinamento") ou pelo **QR code** mostrado
  na tela do celular do instrutor no fim do treinamento (os participantes escaneiam ali mesmo).
- A pesquisa nasce de duas formas: (1) na **tela de sucesso** depois de salvar um treinamento ("Enviar avaliação ao cliente",
  com os dados do treinamento já preenchidos) e (2) pela tela **Avaliações dos treinamentos** ("+ Nova pesquisa", para
  treinamentos feitos antes ou quando faltou internet).
- As respostas ficam no servidor e o app as baixa (sincronização). A tela **Avaliações dos treinamentos** mostra as médias por
  assunto (conteúdo, carga horária e organização, instrutor, resultado), os pontos a melhorar (itens com a menor nota), a carga
  horária (curta / adequada / longa), o NPS, as médias por instrutor e por modelo de treinamento, os comentários e cada resposta.
- **Quem vê as respostas**: o administrador e quem tiver a função nova **`avaliacoes`** ("Avaliações dos treinamentos (ver as
  respostas)"), fora do perfil padrão. **Quem cria e manda a pesquisa**: quem tem a Brigada (`trein`). O instrutor que criou vê a
  pesquisa dele (link, quantas respostas), **mas não as respostas** (decisão do Claude; o Gustavo pode pedir outra coisa).

## Questionário `brigada-v1` (no servidor, constante `QUESTIONARIOS`)

O questionário é **versionado**: o código (`brigada-v1`) vai em cada pesquisa; trocar uma pergunta = criar `brigada-v2` (as
respostas antigas continuam ligadas às perguntas delas). O servidor manda o questionário para a página pública e para o app.

Formato (JSON; o mesmo objeto vai nas respostas do servidor):

```js
{
  id: "brigada-v1",
  titulo: "Avaliação do treinamento",
  escala: ["Muito ruim", "Ruim", "Regular", "Bom", "Excelente"],     // notas 1 a 5
  papeis: [["resp", "Responsável pela contratação (síndico, gestor, administradora)"],
           ["part", "Participante do treinamento (brigadista)"], ["outro", "Outro"]],
  secoes: [
    { id: "conteudo", titulo: "Conteúdo", perguntas: [
      { id: "c1", tipo: "nota", texto: "Adequação do conteúdo à realidade do seu prédio ou empresa" },
      { id: "c2", tipo: "nota", texto: "Clareza na explicação dos assuntos" },
      { id: "c3", tipo: "nota", texto: "Parte prática (uso de extintores, simulado)", na: "Não teve parte prática" },
      { id: "c4", tipo: "nota", texto: "Material e equipamentos usados no treinamento" } ] },
    { id: "carga", titulo: "Carga horária e organização", perguntas: [
      { id: "h1", tipo: "escolha", texto: "A carga horária foi", opcoes: [["curta", "Curta demais"], ["adequada", "Adequada"], ["longa", "Longa demais"]] },
      { id: "h2", tipo: "nota", texto: "Pontualidade e cumprimento do horário combinado" },
      { id: "h3", tipo: "nota", texto: "Organização do treinamento (preparação, local e equipamentos levados)" } ] },
    { id: "instrutor", titulo: "Instrutor", perguntas: [            // a página mostra "Instrutor: <nome>"
      { id: "i1", tipo: "nota", texto: "Domínio do assunto" },
      { id: "i2", tipo: "nota", texto: "Clareza e didática nas explicações" },
      { id: "i3", tipo: "nota", texto: "Atenção às dúvidas e à participação do grupo" },
      { id: "i4", tipo: "nota", texto: "Postura, cordialidade e apresentação" } ] },
    { id: "resultado", titulo: "Resultado", perguntas: [
      { id: "r1", tipo: "nota", texto: "Preparo dos participantes para agir numa emergência depois do treinamento" },
      { id: "r2", tipo: "nota", texto: "Satisfação geral com o treinamento" },
      { id: "r3", tipo: "nps", texto: "De 0 a 10, quanto você indicaria a VPX Engenharia a outro condomínio ou empresa?" } ] },
    { id: "coment", titulo: "Comentários (opcional)", perguntas: [
      { id: "t1", tipo: "texto", texto: "O que você mais gostou?" },
      { id: "t2", tipo: "texto", texto: "O que podemos melhorar? (conteúdo, carga horária, instrutor…)" },
      { id: "t3", tipo: "texto", texto: "Algum assunto que gostaria de ver num próximo treinamento?" } ] }
  ]
}
```

Regras das respostas (conferidas no servidor e na página):
- `nota`: inteiro de 1 a 5, **obrigatória**; com `na`, aceita também `0` = "não se aplica" (não entra na média).
- `escolha`: uma das chaves de `opcoes`, obrigatória.
- `nps`: inteiro de 0 a 10, obrigatório.
- `texto`: opcional, até 1000 caracteres (espaços nas pontas tirados; vazio = não respondeu).
- `papel`: uma das chaves de `papeis`, obrigatório. `nome`: opcional, até 80 caracteres.
- Resposta guardada como `{ notas: { c1: 5, c3: 0, h1: "adequada", r3: 9, … }, textos: { t1: "…", t2: "…" } }`.

Contas do app (todas sobre as respostas que passam nos filtros):
- **Média de uma pergunta** = média das notas 1–5 (0 = não se aplica fica de fora). **Média do assunto** = média de todas as notas
  1–5 das perguntas `nota` da seção (a seção "Carga horária e organização" usa só h2 e h3). **Nota geral** = média de todas as notas
  1–5 de todas as perguntas `nota`.
- **Carga horária**: % de "curta", "adequada", "longa" (h1).
- **NPS** = % de notas 9–10 − % de notas 0–6 (r3), de −100 a +100; mostrar também quantos promotores/neutros/detratores.
- **Pontos a melhorar**: as 3 perguntas `nota` com a menor média (só as com média abaixo de 4,5 e com pelo menos 1 resposta).
- Cores: média ≥ 4,5 verde; ≥ 3,5 âmbar; abaixo de 3,5 vermelho.

## Servidor (`assinatura/src/worker.js`, `assinatura/schema.sql`, `assinatura/src/pagina-avaliar.html`)

### Banco (acrescentar ao `schema.sql` e ao ramo "banco antigo" do `prepararBanco`, com `CREATE TABLE IF NOT EXISTS`)

```sql
CREATE TABLE IF NOT EXISTS pesquisas (
  id TEXT PRIMARY KEY,               -- 16 letras base32 minúsculas (gerado pelo app, para poder criar sem internet)
  token TEXT NOT NULL UNIQUE,        -- 12 letras base32 minúsculas: o link é /a/<token>
  questionario TEXT NOT NULL,        -- "brigada-v1"
  cliente TEXT NOT NULL,             -- até 120
  titulo TEXT NOT NULL,              -- ex.: "Brigada básico" (até 120)
  dados TEXT NOT NULL,               -- JSON: { treinamento, data (AAAA-MM-DD), carga, local, participantes (número), instrutor, instrutor_email, rt }
  status TEXT NOT NULL,              -- "aberta" | "encerrada"
  aceita_ate TEXT NOT NULL,          -- ISO; depois disso a página diz que a pesquisa foi encerrada
  criado_por TEXT NOT NULL, criado_por_nome TEXT, criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL,
  n_respostas INTEGER NOT NULL DEFAULT 0, ultima_resposta TEXT
);
CREATE INDEX IF NOT EXISTS idx_pesq_atual ON pesquisas (atualizado_em);
CREATE INDEX IF NOT EXISTS idx_pesq_criador ON pesquisas (criado_por);
CREATE TABLE IF NOT EXISTS pesq_respostas (
  id TEXT PRIMARY KEY, pesquisa_id TEXT NOT NULL, criado_em TEXT NOT NULL,
  nome TEXT, papel TEXT NOT NULL, notas TEXT NOT NULL, textos TEXT,     -- JSON
  ip_hash TEXT, aparelho TEXT                                           -- ip_hash: SHA-256 (CHAVE_LINKS + rede do ip: IPv4 inteiro, IPv6 só o /64), só para limitar abusos
);
CREATE INDEX IF NOT EXISTS idx_presp_pesq ON pesq_respostas (pesquisa_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_presp_quando ON pesq_respostas (criado_em);
CREATE TABLE IF NOT EXISTS pesq_pessoas (email TEXT PRIMARY KEY, criar INTEGER NOT NULL DEFAULT 0, ver INTEGER NOT NULL DEFAULT 0, desde TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pesq_envios (id INTEGER PRIMARY KEY AUTOINCREMENT, pesquisa_id TEXT NOT NULL, para TEXT NOT NULL, quando TEXT NOT NULL, por TEXT NOT NULL, ok INTEGER NOT NULL, detalhe TEXT);
CREATE INDEX IF NOT EXISTS idx_penv_pesq ON pesq_envios (pesquisa_id);
CREATE INDEX IF NOT EXISTS idx_penv_por ON pesq_envios (por, quando);
CREATE TABLE IF NOT EXISTS pesq_excluidas (id TEXT PRIMARY KEY, excluida_em TEXT NOT NULL, por TEXT NOT NULL);
```

### Login das rotas das pesquisas (`autenticarPesq`)

Igual ao dos contratos (id_token da Microsoft conferido por `conferirJwt`; atalho `teste:<email>|<nome>` só com `MODO_TESTE=1`),
**mas aceita convidados** (a equipe de campo entra como convidada e é quem dá os treinamentos):
- `admin` = e-mail em `ADMINS`.
- `podeCriar` = conta da VPX (não convidada e do domínio) **ou** `pesq_pessoas.criar = 1` **ou** admin.
- `podeVer` (ver as respostas de todas as pesquisas) = admin **ou** `pesq_pessoas.ver = 1`.
- Sem `podeCriar` nem `podeVer` → 403 "Peça ao administrador para liberar a Brigada no app."
- `pesq_pessoas` vem do app: o administrador fixo manda a lista (ver `PUT /api/pesquisas/pessoas`).

### Rotas do app (com login; CORS só para as origens do app, como os contratos)

Todas respondem JSON; erro = `{ erro: "mensagem em português" }` com o código HTTP. Formato de uma pesquisa nas respostas
(`pubPesq`): `{ id, token, link, questionario, cliente, titulo, dados, status, aceita_ate, aberta (status aberta e dentro do
prazo, na hora da resposta: o app calcula pelos campos), criado_por, criado_por_nome, criado_em, atualizado_em, n_respostas, ultima_resposta, envios: [{ para, quando, ok, enviando? }] }`
(`link` = `<URL_PUBLICA>/a/<token>`). Resposta (`pubResp`): `{ id, pesquisa_id, criado_em, nome, papel, notas, textos }`
(sem ip_hash nem aparelho).

| Rota | Quem | O que faz |
|---|---|---|
| `GET /api/pesquisas?desde=<ISO>` | quem cria ou vê | `{ agora, podeVer, podeCriar, admin, questionarios: { "brigada-v1": {…} }, pesquisas: [...], respostas: [...], excluidas: [ids], mais }`. `podeVer`: todas as pesquisas + todas as respostas. Senão: só as pesquisas que a pessoa criou (`criado_por`) e `respostas: []`. Com `desde`: só o que mudou depois de `desde − 5 min` (pesquisas por `atualizado_em`, respostas por `criado_em`, excluídas por `excluida_em`). Até 500 de cada por página; `mais: true` quando passou. A resposta traz `cursores: { p, r, e }` (`<data>|<id>` da última linha de cada lista) e as páginas seguintes são pedidas com `apos_p`, `apos_r` e `apos_e` (cada lista anda pelo seu cursor exato, `ORDER BY data, id`, sem voltar os 5 min: mais de 500 linhas na mesma janela não fazem a mesma página voltar). O app só grava o `agora` quando chega ao fim (`mais: false`); se parar antes, a próxima sincronização relê o intervalo. |
| `POST /api/pesquisas` | `podeCriar` | Cria. Corpo `{ id, token, questionario, cliente, titulo, dados, dias }` (`dias` = dias aceitando respostas, 1–365, padrão 60). Confere formatos (id `^[a-z2-7]{16}$`, token `^[a-z2-7]{12}$`, questionário conhecido, cliente/título 1–120, dados: só as chaves acima, textos até 120, data AAAA-MM-DD, participantes 0–500, instrutor_email válido ou vazio). **Idempotente**: o mesmo `id` do mesmo criador devolve a pesquisa que já existe (200); `id` ou `token` de outra pessoa/pesquisa → 409 "Conflito: gere a pesquisa de novo.". Id de pesquisa excluída → 410. Limite: 60 pesquisas por pessoa em 24 h (429; a conta e a gravação num comando só). Resposta 201 `{ pesquisa }`. |
| `POST /api/pesquisas/:id/status` | criador ou `podeVer` | `{ status: "aberta" \| "encerrada" }`. Reabrir põe `aceita_ate` = agora + 30 dias se já tinha vencido. `{ pesquisa }`. |
| `POST /api/pesquisas/:id/email` | criador ou `podeVer` | `{ para, nome }`: manda o e-mail "Avalie o treinamento de brigada" (assunto `Avaliação do treinamento - <título> - <cliente>`, botão "Avaliar o treinamento", texto com o cliente, o treinamento, a data e o instrutor, `reply_to` = e-mail de quem pediu). Só com a pesquisa aberta. Limites: 10 e-mails por pesquisa, 40 por pessoa em 24 h (429). A vaga é **reservada antes de mandar**, num comando só (`INSERT … SELECT … WHERE` contagens abaixo do limite, `detalhe = 'enviando'`): pedidos ao mesmo tempo não passam juntos do limite. Depois de mandar, atualiza a linha (ok ou não; os que falharam continuam contando) e `atualizado_em`. Enquanto sai, o envio aparece com `enviando: true`. Falha da Resend → 502 com a mensagem. `{ pesquisa }`. |
| `POST /api/pesquisas/:id/excluir` | admin, ou o criador enquanto `n_respostas = 0` | Apaga a pesquisa, as respostas e os envios; grava `pesq_excluidas`. `{ ok: true }`. |
| `PUT /api/pesquisas/pessoas` | só admin (`ADMINS`) | `{ criar: [emails], ver: [emails] }` (até 500 cada): troca a tabela `pesq_pessoas` inteira. `{ ok: true }`. |

`/:id` = `^[a-z2-7]{16}$`; pesquisa que não existe → 404 "Pesquisa não encontrada." (410 se estiver em `pesq_excluidas`).

### Página pública e rotas públicas (sem login)

- `GET /a/<token>` (token `^[a-z2-7]{12}$`) → `pagina-avaliar.html` pela função `pagina()` (mesma CSP com o hash do script,
  LF; sem bibliotecas externas). `GET /a/` sem token → página com "Link incompleto".
- As rotas `/api/p/…` entram no mesmo controle de origem das `/api/s/` (só a própria página chama).
- `GET /api/p/info?t=<token>` → `{ pesquisa: { cliente, titulo, dados: { treinamento, data, carga, instrutor, local }, aberta,
  aceita_ate }, questionario }` (sem e-mails, sem quem criou). Encerrada ou vencida → `aberta: false` (a página diz "Esta
  avaliação foi encerrada. Obrigado!"). Token desconhecido → 404 "Link de avaliação inválido ou excluído." (a página diz "Não encontramos esta avaliação. Se você acabou de receber o link, tente de novo daqui a alguns minutos…" com o botão "Tentar de novo": serve também para a pesquisa criada sem internet que ainda não chegou).
- `POST /api/p/responder` `{ t, nome, papel, notas, textos }` → confere tudo pelo questionário (mensagem clara do que faltou),
  pesquisa aberta (senão 409 "Esta avaliação foi encerrada."), limites: 300 respostas por pesquisa (409); por `ip_hash` por pesquisa por hora, o maior entre 40 e participantes + 10 (até 300: o QR
  mostrado na sala, com todos no mesmo Wi-Fi saindo pelo mesmo IP), e por `ip_hash` no total por hora, o maior entre 120 e o da pesquisa
  (429 "Muitas respostas seguidas. Tente de novo mais tarde. Se estiver no Wi-Fi do local, tente pelos dados móveis do celular.").
  Um 409 com o formulário aberto (encerrada ou cheia) troca o formulário pelo cartão "Esta avaliação foi encerrada. Obrigado…". Grava a resposta, soma `n_respostas`, `ultima_resposta` e `atualizado_em` (num `batch`). `{ ok: true }`.

**A página** (celular primeiro, cores e fontes da VPX, sem emojis, logo `https://vpxengenharia.github.io/vpx-visitas/logo.png`):
- Cabeçalho: logo, "Avaliação do treinamento", cartão com cliente, treinamento, data (dd/mm/aaaa), carga horária e instrutor.
- Texto curto: "Sua opinião ajuda a VPX Engenharia a melhorar os treinamentos. Leva uns 2 minutos."
- "Você participou como" (os 3 papéis, botões grandes) e "Seu nome (opcional)".
- Seções com as perguntas: `nota` = 5 botões grandes lado a lado com o número e, embaixo, o rótulo (Muito ruim … Excelente;
  no celular estreito o rótulo só no primeiro e no último), marcado em azul; com `na`, um 6º botão "Não teve parte prática".
  `escolha` = botões. `nps` = 11 botões 0–10 (duas linhas no celular), com "Nada provável" / "Muito provável". `texto` =
  campo que cresce, contador 1000.
- Seção do instrutor com o título "Instrutor: <nome>".
- Botão "Enviar avaliação" grande; ao tocar com algo faltando, rola até a primeira pergunta sem resposta, destaca e diz quantas
  faltam. Enviando: botão desligado com "Enviando…". Erro de rede: mensagem e botão de novo (nada se perde).
- Rascunho no `localStorage` (`vpx_aval_<token>`) enquanto responde; depois de enviar, tela "Obrigado pela avaliação!" e marca
  `vpx_aval_ok_<token>`. Voltando ao link já respondido: "Você já respondeu esta avaliação neste aparelho. Obrigado!" com
  "Responder de novo (outra pessoa neste aparelho)".
- Acessível: `fieldset`/`legend` por pergunta, botões com `aria-pressed`, foco visível, contraste alto, `lang="pt-BR"`.
- Rodapé: "VPX Engenharia · (71) 99194-9900 · contato@vpxengenharia.com.br".

### Testes do servidor

Parte nova no `test/ponta-a-ponta.mjs` ("pesquisas"): criar (VPX, convidado sem e com `pesq_pessoas`, idempotência, 409, formatos),
listar (quem vê × quem criou, `desde`), página `/a/<token>` (200, CSP, sem `'unsafe-inline'` no script), info, responder (válida,
faltando nota, nota fora da escala, `na` só onde existe, texto grande, encerrada, limite por IP), status, e-mail (modo teste),
excluir (criador com respostas = 403; admin ok; depois 410/404 e `excluidas` na lista), pessoas (só admin).

## App (`index.html`, bloco "Avaliações dos treinamentos")

- Chamadas pelo mesmo caminho dos contratos (`ctBase()`, `idTokenAssinatura`, mesma forma do `ctApi`), mas com mensagens de
  erro próprias ("Sem internet: as avaliações precisam de conexão.", "Sem conexão com o serviço de avaliações…") — `avApi`.
- Permissões: `podeAvaliacoes()` = administrador ou função `avaliacoes` marcada nas funções da pessoa (como `podeTrans`);
  `podeCriarAv()` = `pode("trein")`. Função nova em `FUNCOES`: `["avaliacoes", "Avaliações dos treinamentos (ver as respostas)"]`,
  **fora** do perfil padrão (não entra em `NOVAS_NO_PADRAO`).
- Lista de pessoas para o servidor (`enviarPessoasAv`, como `enviarGestoresCt`; só o administrador fixo, quando as permissões
  são lidas/salvas, só quando mudou, `vpx_av_pessoas`): `criar` = convidados (e-mail fora do domínio ou `convidado: true`) não
  recusados cujas funções têm `trein`; `ver` = usuários não recusados com `admin` ou a função `avaliacoes`.
- Dados no aparelho: `vpx_av` = `{ email, agora, quest, pesq: { id: pesquisa }, resp: { id: resposta } }` (sincronização com
  `desde`; `excluidas` tiram a pesquisa e as respostas dela). Pesquisas criadas sem internet: `vpx_av_pend` (fila; tenta ao
  abrir o app, ao voltar, quando a internet volta e a cada sincronização). O id (16) e o token (12) são gerados no aparelho
  (`crypto.getRandomValues`, base32 minúsculo), então o link já existe antes de chegar ao servidor (a página diz "Não encontramos
  esta avaliação… tente de novo daqui a alguns minutos" até a pesquisa chegar — o app avisa isso ao mostrar o link de uma pesquisa
  pendente e, no WhatsApp, Compartilhar QR code e Copiar link, tenta enviar e, se continuar na fila, pergunta antes: `linkProntoAv`).
- `sincronizarAv()`: ao abrir o app (quem cria ou vê), ao abrir a tela, a cada 60 s com a tela aberta, ao voltar para o app e
  quando a internet volta.
- **Tela de sucesso do treinamento**: botão `#ok-aval` "Enviar avaliação ao cliente" (só quando o salvo foi um treinamento e a
  pessoa tem `trein`). Antes do `limparTrein()` no `salvar()`, guardar em `relatorio.trein` os dados (`modelo`, `curto`, `data`,
  `ch`, `local`, `nPart`, `rt`) + instrutor = `d.autor` e `emailDe()`. O botão cria a pesquisa (ou reaproveita a já criada para esse
  treinamento) e abre o detalhe dela.
- **Tela `tela-av`** "Avaliações dos treinamentos" (`abrirAvaliacoes({ cliente, pesquisa })`): resumo (respostas, nota geral,
  NPS, carga horária), médias por assunto com barras, pontos a melhorar, por instrutor, por treinamento, comentários recentes e a
  tabela das pesquisas com o núcleo de filtros no título das colunas (`filtrarFC`/`cabecalhoFC`: Treinamento/Cliente (principal),
  Data (período), Instrutor, Respostas (com/sem), Nota, Situação (aberta/encerrada)); o resumo vale para as pesquisas filtradas.
  "+ Nova pesquisa" (cliente, modelo de `TREINAMENTOS` ou outro, data, carga, instrutor da lista da equipe, participantes).
  Exportar PDF (`gerarRelatorioPDF`) e planilha (uma linha por resposta). Quem só cria (sem `podeAvaliacoes`) vê só as suas
  pesquisas, sem notas nem respostas, com o aviso "As respostas ficam com a administração.".
- **Detalhe da pesquisa**: dados do treinamento, situação, link com **Enviar pelo WhatsApp** (texto + link), **Copiar link**,
  **Mostrar QR code** (tela cheia, grande, para os participantes escanearem; `QRCODE_LIB`), **Compartilhar QR code** (imagem PNG),
  **Enviar por e-mail** (sugere o e-mail do contato principal da ficha do cliente), envios feitos, **Encerrar/Reabrir respostas**,
  **Excluir** (admin, ou o criador sem respostas). Para quem vê: o resumo só desta pesquisa e cada resposta (papel, nome, data,
  notas por seção, comentários).
- Onde aparece: tela de sucesso do treinamento; página do assunto Brigada (`abrirModulo("trein")`, linha "Avaliações dos
  treinamentos" com o número de respostas e a nota); Operacional › Consultas e controles (quadrado "Avaliações", celular) e
  submenu do Operacional no computador (Controles › "Avaliações dos treinamentos"); página do cliente (Documentos e controles,
  quando o cliente tem pesquisa); Início (cartão "N avaliações novas" para quem vê, desde a última vez que abriu a tela,
  `vpx_av_visto_<email>`, vermelho se alguma nota geral da resposta for abaixo de 3).
- "Voltar"/Esc/Backspace: passos `{ av }` / `{ av, avSub }` no histórico; QR em tela cheia fecha pelo "voltar".

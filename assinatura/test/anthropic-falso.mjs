// Servidor de mentira da Anthropic para os testes do assistente dos laudos (parte 10 do ponta-a-ponta.mjs; docs/assistente-laudos.md, 3.5).
// Imita só o que o Worker usa: POST /v1/files (multipart), DELETE /v1/files/:id e POST /v1/messages com a resposta em SSE.
// A chave vem em "Authorization: Bearer" (é assim que a biblioteca @anthropic-ai/sdk 1.25.0 manda).
//
// O roteiro de cada resposta é escolhido por um marcador no texto da última mensagem do pedido: "[[nome]]" ou "[[nome:dados]]".
// Sem marcador = texto simples. Marcadores:
//   [[tool]]                      resposta com tool_use (a 1ª ferramenta do pedido)
//   [[tool:{"name":"…","input":{…}}]]   tool_use com esta ferramenta e esta entrada (ou uma lista delas): para experimentar o app sem gastar
//   [[lento:ms]]                  começa a responder e para por "ms" (padrão 20 s) antes de terminar: para o teste do corte
//   [[fallback-inicio]]           outro modelo responde desde o começo (bloco "fallback" primeiro; usage.iterations com as duas tentativas)
//   [[fallback-meio]]             o modelo recusa no meio, depois de um tool_use: bloco cortado (incomplete), "fallback" e outro modelo termina
//   [[erro-meio]]                 começa a responder e manda um evento "error" no meio
//   [[uso:e,g,l,s]]               texto simples com estes tokens: entrada, cache gravado, cache lido, saída
//   [[modelo:id]]                 texto simples respondido por este modelo
//   [[recusa]]                    stop_reason "refusal"
//   [[mudo:ms]]                   fica "ms" sem responder nada (padrão 3 s) e depois responde o texto simples: para o teste da espera máxima
//   [[calado:ms]]                 manda só os cabeçalhos (200), fica "ms" sem mandar nada (padrão 3 s) e fecha: resposta sem o message_start
//   [[sem-conexao]]               derruba a conexão sem responder
//   [[e400]] [[e400-limite]] [[e400-credito]] [[e401]] [[e402]] [[e403]] [[e404]] [[e404-arquivo]] [[e413]] [[e422]] [[e429]] [[e429-gasto]] [[e500]] [[e529]]
// Depois do nome pode vir qualquer coisa ("[[e429:a1]]"): as chegadas são contadas pelo marcador inteiro (com maxRetries: 1, os 429,
// 5xx e a conexão derrubada chegam DUAS vezes).
// Na foto, o marcador vai dentro dos bytes: FALHA-ENVIO (500), SEM-COTA (400 storage_quota_exceeded), VENCE-LOGO (expira em 5 min),
// JA-VENCEU (já veio vencida) e DEMORA (a resposta leva 1 s: para o teste da conversa encerrada enquanto a foto sobe).
//
// O servidor confere o pedido como a Anthropic conferiria o que importa aqui (cabeçalho do beta, corpo sem temperature / thinking /
// tool_choice, ferramentas só com as chaves certas e strict: true, cache de 1 h, fotos só por file_id conhecido, envio em multipart
// com expires_in_seconds). O que estiver errado entra em "problemas" e o pedido recebe 400.
// O teste lê tudo em GET /_falso/estado: chegadas, problemas, os últimos pedidos (com o corpo), o SSE mandado por marcador, os arquivos.
//
// Sozinho (para experimentar o app no computador sem gastar): node test/anthropic-falso.mjs 8790
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

export const CHAVE_FALSA = "teste";
export const BETA_FALLBACK = "server-side-fallback-2026-07-01";
// as duas tentativas dos roteiros de fallback (a 1ª é a do modelo pedido, que recusou; a 2ª é a do modelo que respondeu)
export const USO_FALLBACK = { a: { entrada: 1000, grav: 2000, lido: 3000, saida: 10 }, b: { entrada: 1100, grav: 0, lido: 5000, saida: 200 } };
export const MODELO_FALLBACK = { inicio: "claude-opus-5-5", meio: "claude-opus-5" };
export const TEXTO_FALSO = "Anotado: pressão de 7 kgf/cm² no hidrante 1. Qual é o próximo?";

const ERROS = {
  "e400": [400, "invalid_request_error", "messages.0.content: conteúdo inválido (servidor de mentira)"],
  "e400-limite": [400, "invalid_request_error", "You have reached your specified API usage limits. You will regain access on 2027-02-01 at 00:00 UTC."],
  // os créditos da conta acabaram: pode vir como 400 comum (só o texto diz o que é) ou como 402 (e402)
  "e400-credito": [400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."],
  "e401": [401, "authentication_error", "invalid x-api-key"],
  "e402": [402, "billing_error", "Your credit balance is too low to access the Anthropic API."],
  "e403": [403, "permission_error", "Your API key does not have permission to use the specified resource."],
  "e404": [404, "not_found_error", "model: claude-que-nao-existe"],
  "e404-arquivo": [404, "not_found_error", "The file has expired.", "file_expired"],
  "e413": [413, "request_too_large", "Request exceeds the maximum allowed number of bytes."],
  "e422": [422, "invalid_request_error", "pedido que não dá para processar (servidor de mentira)"],
  "e429": [429, "rate_limit_error", "This request would exceed your organization's rate limit."],
  "e429-gasto": [429, "rate_limit_error", "You have reached your usage tier's monthly spend limit.", "enforced_spend_limit_reached"],
  "e500": [500, "api_error", "Internal server error"],
  "e529": [529, "overloaded_error", "Overloaded"]
};
const ESFORCOS = ["low", "medium", "high", "xhigh", "max"];
const pausa = ms => new Promise(r => setTimeout(r, ms));
const b32 = n => Array.from(randomBytes(n), b => "abcdefghijklmnopqrstuvwxyz234567"[b % 32]).join("");
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ev = (tipo, dados) => `event: ${tipo}\ndata: ${JSON.stringify(dados)}\n\n`;
const tokens = s => Math.ceil(s.length / 4);
const resumo = s => createHash("sha1").update(s).digest("hex");

export async function iniciarFalso(porta = 0) {
  const est = { seq: 0, total: 0, chegadas: {}, problemas: [], pedidos: [], fluxos: {}, arquivos: {}, envios: [], apagados: [] };
  const vistos = new Set();                              // os começos de conversa já "guardados no cache"
  const problema = (n, txt) => { est.problemas.push(`pedido ${n}: ${txt}`); };
  const chegou = chave => { est.chegadas[chave] = (est.chegadas[chave] || 0) + 1; };

  function responder(res, status, corpo, id, extra = {}) {
    const txt = JSON.stringify(corpo);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(txt), ...(id ? { "request-id": id } : {}), ...extra });
    res.end(txt);
  }
  function erro(res, id, [status, tipo, msg, codigo]) {
    // 429 e 5xx: a biblioteca tenta de novo; "retry-after-ms" pequeno para o teste não ficar esperando
    responder(res, status, { type: "error", error: { type: tipo, message: msg, ...(codigo ? { details: { error_code: codigo } } : {}) }, request_id: id }, id,
      status === 429 || status >= 500 ? { "retry-after-ms": "20" } : {});
  }
  const lerCorpo = req => new Promise((ok, ruim) => { const p = []; req.on("data", d => p.push(d)); req.on("end", () => ok(Buffer.concat(p))); req.on("error", ruim); });

  /* ---- POST /v1/files (multipart) ---- */
  function partesMultipart(req, corpo) {
    const m = /^multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^;]+))/i.exec(req.headers["content-type"] || "");
    if (!m) return null;
    const limite = Buffer.from("--" + (m[1] || m[2]).trim()), partes = [];
    let i = corpo.indexOf(limite);
    while (i >= 0) {
      const j = corpo.indexOf(limite, i + limite.length);
      if (j < 0) break;
      const pedaco = corpo.subarray(i + limite.length + 2, j - 2), fimCab = pedaco.indexOf("\r\n\r\n");   // tira o CRLF depois do limite e antes do próximo
      if (fimCab >= 0) {
        const cab = pedaco.subarray(0, fimCab).toString("latin1");
        partes.push({ nome: (/[;\s]name="([^"]*)"/i.exec(cab) || [])[1], arquivo: (/[;\s]filename="([^"]*)"/i.exec(cab) || [])[1], tipo: (/content-type:\s*([^\r\n]+)/i.exec(cab) || [])[1], dados: pedaco.subarray(fimCab + 4) });
      }
      i = j;
    }
    return partes;
  }
  async function enviarArquivo(req, res, corpo, id, n) {
    const partes = partesMultipart(req, corpo), ruins = [];
    if (!partes) ruins.push("/v1/files não veio em multipart/form-data");
    const arq = partes?.find(p => p.nome === "file"), exp = partes?.find(p => p.nome === "expires_in_seconds");
    const segundos = exp ? Number(exp.dados.toString("utf8").trim()) : NaN;
    if (partes && !arq) ruins.push("multipart sem a parte 'file'");
    if (partes && !exp) ruins.push("multipart sem o campo expires_in_seconds");
    else if (partes && !(Number.isInteger(segundos) && segundos >= 3600 && segundos <= 7776000)) ruins.push("expires_in_seconds fora de 3600 a 7776000");
    if (req.headers["anthropic-beta"]) ruins.push("o envio de arquivo não precisa de anthropic-beta: " + req.headers["anthropic-beta"]);
    if (ruins.length) { ruins.forEach(r => problema(n, r)); return erro(res, id, [400, "invalid_request_error", "servidor de mentira: " + ruins.join("; ")]); }
    const marca = ["FALHA-ENVIO", "SEM-COTA", "VENCE-LOGO", "JA-VENCEU", "DEMORA"].find(m => arq.dados.includes(m)) || "";
    chegou("foto" + (marca ? ":" + marca : ""));
    est.envios.push({ n, bytes: arq.dados.length, nome: arq.arquivo, tipo: arq.tipo, expires_in_seconds: segundos, sha256: createHash("sha256").update(arq.dados).digest("hex"), marca });
    if (marca === "DEMORA") await pausa(1000);
    if (marca === "FALHA-ENVIO") return erro(res, id, ERROS.e500);
    if (marca === "SEM-COTA") return erro(res, id, [400, "invalid_request_error", "Your organization's file storage quota is exhausted.", "storage_quota_exceeded"]);
    const agora = Date.now(), fid = "file_falso" + b32(14);
    const expira = new Date(marca === "VENCE-LOGO" ? agora + 5 * 60000 : marca === "JA-VENCEU" ? agora - 60000 : agora + segundos * 1000).toISOString();
    est.arquivos[fid] = { bytes: arq.dados.length, expires_at: expira, apagado: false };
    responder(res, 200, { id: fid, type: "file", filename: arq.arquivo || "unnamed", mime_type: arq.tipo || "application/octet-stream", size_bytes: arq.dados.length,
      created_at: new Date(agora).toISOString(), expires_at: expira, downloadable: false }, id);
  }

  /* ---- POST /v1/messages ---- */
  function conferirMensagens(req, c) {
    const r = [];
    if (!String(req.headers["anthropic-beta"] || "").split(",").map(s => s.trim()).includes(BETA_FALLBACK)) r.push("anthropic-beta sem " + BETA_FALLBACK);
    for (const k of ["temperature", "top_p", "top_k", "thinking", "tool_choice"]) if (k in c) r.push("o corpo não pode ter " + k);
    // nada além do que o plano manda (o conv e o v do app, e o betas da biblioteca, não podem ir no corpo)
    for (const k of Object.keys(c)) if (!["model", "max_tokens", "stream", "system", "tools", "messages", "cache_control", "output_config", "fallbacks"].includes(k)) r.push("chave a mais no corpo: " + k);
    if (c.stream !== true) r.push("stream tem de ser true");
    if (c.max_tokens !== 16000) r.push("max_tokens tem de ser 16000");
    if (typeof c.model !== "string" || !c.model) r.push("falta o model");
    if (c.fallbacks !== "default") r.push('fallbacks tem de ser "default"');
    if (!igual(c.cache_control, { type: "ephemeral", ttl: "1h" })) r.push("falta o cache_control de 1 h no topo");
    if (!Array.isArray(c.system) || c.system.length !== 1 || c.system[0]?.type !== "text" || typeof c.system[0].text !== "string" || !igual(c.system[0].cache_control, { type: "ephemeral", ttl: "1h" }))
      r.push("system tem de ser um bloco de texto com cache_control de 1 h");
    if (!ESFORCOS.includes(c.output_config?.effort)) r.push("output_config.effort inválido");
    if (!Array.isArray(c.tools) || !c.tools.length) r.push("faltam as ferramentas");
    else for (const t of c.tools) {
      if (!igual(Object.keys(t).sort(), ["description", "eager_input_streaming", "input_schema", "name", "strict"])) r.push(`ferramenta ${t?.name} com chaves a mais ou a menos: ${Object.keys(t).sort().join(",")}`);
      if (t.strict !== true || t.eager_input_streaming !== true) r.push(`ferramenta ${t?.name} sem strict: true / eager_input_streaming: true`);
    }
    if (!Array.isArray(c.messages) || !c.messages.length) r.push("faltam as mensagens");
    else {
      if (c.messages.some(m => m.role !== "user" && m.role !== "assistant")) r.push("mensagem com papel que não é user nem assistant");
      if (c.messages.at(-1).role !== "user") r.push("a última mensagem tem de ser user");
      const fotos = [];
      const olhar = b => { if (b?.type === "image") fotos.push(b.source); if (b?.type === "tool_result" && Array.isArray(b.content)) b.content.forEach(olhar); };
      for (const m of c.messages) if (m.role === "user" && Array.isArray(m.content)) m.content.forEach(olhar);
      for (const s of fotos) {
        if (s?.type !== "file") r.push("foto que não veio por file_id");
        else if (!est.arquivos[s.file_id] || est.arquivos[s.file_id].apagado) r.push("file_id desconhecido ou apagado: " + s.file_id);
      }
    }
    return r;
  }
  const marcadorDe = c => {
    const ult = c?.messages?.at?.(-1), t = typeof ult?.content === "string" ? ult.content : Array.isArray(ult?.content) ? ult.content.filter(b => b?.type === "text").map(b => b.text).join("\n") : "";
    const todos = [...String(t).matchAll(/\[\[([\s\S]+?)\]\](?!\])/g)];
    return todos.length ? todos.at(-1)[1] : "";
  };
  // o "cache" de mentira: o pedido que começa igual a um anterior (system, tools e as primeiras mensagens) lê esse começo do cache
  function usoDoPedido(c) {
    const base = JSON.stringify([c.system, c.tools]);
    let lido = 0;
    for (let j = c.messages.length - 1; j >= 1 && !lido; j--) if (vistos.has(resumo(base + JSON.stringify(c.messages.slice(0, j))))) lido = tokens(base) + tokens(JSON.stringify(c.messages.slice(0, j)));
    const tudo = tokens(base) + tokens(JSON.stringify(c.messages));
    return { chave: resumo(base + JSON.stringify(c.messages)), uso: { entrada: 4, grav: Math.max(0, tudo - lido), lido, saida: 30 } };
  }
  const usoApi = (u, saida) => ({ input_tokens: u.entrada, cache_creation_input_tokens: u.grav, cache_read_input_tokens: u.lido, output_tokens: saida ?? u.saida });
  const comeco = (id, modelo, u) => ev("message_start", { type: "message_start", message: { id: "msg_falso" + id.slice(9), type: "message", role: "assistant", model: modelo, content: [],
    stop_reason: null, stop_sequence: null, stop_details: null,
    usage: { ...usoApi(u, 1), cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: u.grav }, service_tier: "standard" } } });
  const pensamento = i => [ev("content_block_start", { type: "content_block_start", index: i, content_block: { type: "thinking", thinking: "", signature: "" } }),
    ev("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "signature_delta", signature: "EqQBassinaturaDeMentira" + i + "==" } }),
    ev("content_block_stop", { type: "content_block_stop", index: i })];
  const texto = (i, frase, cortado) => {
    const terco = Math.ceil(frase.length / 3), pedacos = [frase.slice(0, terco), frase.slice(terco, 2 * terco), frase.slice(2 * terco)].filter(Boolean);
    return [ev("content_block_start", { type: "content_block_start", index: i, content_block: { type: "text", text: "" } }),
      ...pedacos.map(p => ev("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "text_delta", text: p } })),
      ev("content_block_stop", { type: "content_block_stop", index: i, ...(cortado ? { incomplete: true } : {}) })];
  };
  const ferramenta = (i, nome, entrada) => {
    const j = JSON.stringify(entrada), meio = Math.ceil(j.length / 2);
    return [ev("content_block_start", { type: "content_block_start", index: i, content_block: { type: "tool_use", id: "toolu_falso" + b32(10), name: nome, input: {} } }),
      ev("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: j.slice(0, meio) } }),
      ev("content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: j.slice(meio) } }),
      ev("content_block_stop", { type: "content_block_stop", index: i })];
  };
  const troca = (i, de, para) => [ev("content_block_start", { type: "content_block_start", index: i, content_block: { type: "fallback", from: { model: de }, to: { model: para }, trigger: { type: "refusal", category: "cyber" } } }),
    ev("content_block_stop", { type: "content_block_stop", index: i })];
  const final = (parada, u, tentativas, detalhes = null) => [ev("message_delta", { type: "message_delta", delta: { stop_reason: parada, stop_sequence: null, stop_details: detalhes },
    usage: { ...usoApi(u), ...(tentativas ? { iterations: tentativas } : {}) } }), ev("message_stop", { type: "message_stop" })];
  const tentativa = (tipo, modelo, u) => ({ type: tipo, model: modelo, ...usoApi(u), cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: u.grav } });
  const PING = ev("ping", { type: "ping" });

  async function mensagens(req, res, corpo, id, n) {
    let c; try { c = JSON.parse(corpo.toString("utf8")); } catch { problema(n, "corpo que não é JSON"); return erro(res, id, [400, "invalid_request_error", "servidor de mentira: corpo que não é JSON"]); }
    const marcador = marcadorDe(c), [nome, ...resto] = marcador.split(":"), dados = resto.join(":");
    est.total++; chegou(marcador || "texto");
    est.pedidos.push({ n, marcador, corpo: c, beta: req.headers["anthropic-beta"] || "", versao: req.headers["anthropic-version"] || "", tentativa: req.headers["x-stainless-retry-count"] || "" });
    while (est.pedidos.length > 40) est.pedidos.shift();
    const ruins = conferirMensagens(req, c);
    if (ruins.length) { ruins.forEach(r => problema(n, r)); return erro(res, id, [400, "invalid_request_error", "servidor de mentira: " + ruins.join("; ")]); }
    if (nome === "sem-conexao") return req.socket.destroy();
    if (nome === "mudo") {
      await Promise.race([pausa(Number(dados) > 0 ? Number(dados) : 3000), new Promise(r => req.socket.once("close", r))]);
      if (req.socket.destroyed) return;               // quem pediu desistiu
    }
    if (ERROS[nome]) return erro(res, id, ERROS[nome]);
    if (nome === "calado") {                            // a resposta começa (os cabeçalhos) e não traz nada: nem o message_start
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "request-id": id });
      res.flushHeaders();
      await Promise.race([pausa(Number(dados) > 0 ? Number(dados) : 3000), new Promise(r => res.once("close", r))]);
      return res.end();
    }

    const pedido = usoDoPedido(c), modeloPedido = c.model;
    let modelo = modeloPedido, u = pedido.uso, partes, espera = 0;
    if (nome === "tool") {
      let chamadas = [{ name: c.tools[0].name, input: { itens: ["hid#1.abrigo"] } }];
      if (dados) try { const j = JSON.parse(dados); chamadas = (Array.isArray(j) ? j : [j]).filter(x => typeof x?.name === "string"); } catch {}
      partes = [comeco(id, modelo, u), ...pensamento(0), PING, ...chamadas.flatMap((ch, i) => ferramenta(i + 1, ch.name, ch.input ?? {})), ...final("tool_use", u)];
    }
    else if (nome === "lento") { espera = Number(dados) > 0 ? Number(dados) : 20000; partes = [comeco(id, modelo, u), ...texto(0, TEXTO_FALSO).slice(0, 2), { espera }, ...texto(0, TEXTO_FALSO).slice(2), ...final("end_turn", u)]; }
    else if (nome === "fallback-inicio") {
      modelo = MODELO_FALLBACK.inicio; u = USO_FALLBACK.b;
      partes = [comeco(id, modelo, u), ...troca(0, modeloPedido, modelo), ...texto(1, TEXTO_FALSO),
        ...final("end_turn", u, [tentativa("message", modeloPedido, USO_FALLBACK.a), tentativa("fallback_message", modelo, USO_FALLBACK.b)])];
    } else if (nome === "fallback-meio") {
      // o modelo pedido pensa, chama uma ferramenta e é cortado no meio de um texto; o substituto termina com texto (end_turn)
      const para = MODELO_FALLBACK.meio;
      partes = [comeco(id, modelo, USO_FALLBACK.a), ...pensamento(0), ...ferramenta(1, c.tools[0].name, { itens: ["hid#1.abrigo"] }), ...texto(2, "Vou gravar", true),
        ...troca(2, modeloPedido, para), ...texto(3, TEXTO_FALSO),
        ...final("end_turn", USO_FALLBACK.b, [tentativa("message", modeloPedido, USO_FALLBACK.a), tentativa("fallback_message", para, USO_FALLBACK.b)])];
    } else if (nome === "erro-meio") partes = [comeco(id, modelo, u), ...texto(0, TEXTO_FALSO).slice(0, 2), ev("error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" }, request_id: id })];
    else if (nome === "recusa") partes = [comeco(id, modelo, u), ...final("refusal", { ...u, saida: 1 }, null, { type: "refusal", category: "cyber", explanation: "servidor de mentira" })];
    else {
      if (nome === "uso") { const [e, g, l, s] = dados.split(",").map(Number); u = { entrada: e || 0, grav: g || 0, lido: l || 0, saida: s || 0 }; }
      if (nome === "modelo" && dados) modelo = dados;
      partes = [comeco(id, modelo, u), ...pensamento(0), PING, ...texto(1, TEXTO_FALSO), ...final("end_turn", u)];
    }
    vistos.add(pedido.chave);
    // cabeçalhos a mais, como os da Anthropic: o Worker só pode repassar o request-id
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "request-id": id, "anthropic-organization-id": "org_falso",
      "anthropic-ratelimit-requests-remaining": "99", "x-falso": "sim" });
    let mandado = "", fechou = false, acordar = () => {};
    res.on("close", () => { fechou = true; acordar(); });
    for (const p of partes) {
      if (fechou) break;
      if (typeof p !== "string") { await Promise.race([pausa(p.espera), new Promise(r => { acordar = r; })]); continue; }
      mandado += p; res.write(p);
      await pausa(3);                                  // um evento por pedaço, como na rede de verdade
    }
    est.fluxos[marcador || "texto"] = mandado;
    if (!fechou) res.end();
  }

  const servidor = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://falso"), corpo = await lerCorpo(req);
      if (url.pathname === "/_falso/estado") return responder(res, 200, est);
      if (url.pathname === "/_falso/zerar") { Object.assign(est, { total: 0, chegadas: {}, problemas: [], pedidos: [], fluxos: {}, envios: [], apagados: [] }); return responder(res, 200, { ok: true }); }
      const n = ++est.seq, id = "req_falso" + String(n).padStart(6, "0");
      if (req.headers.authorization !== "Bearer " + CHAVE_FALSA) { problema(n, "chave errada ou fora do Authorization: Bearer"); return erro(res, id, ERROS.e401); }
      if (req.headers["anthropic-version"] == null) problema(n, "sem anthropic-version");
      if (req.method === "POST" && url.pathname === "/v1/files") return await enviarArquivo(req, res, corpo, id, n);
      const apagar = req.method === "DELETE" && /^\/v1\/files\/([^/]+)$/.exec(url.pathname);
      if (apagar) {
        const fid = decodeURIComponent(apagar[1]), a = est.arquivos[fid];
        chegou("apagar");
        if (!a || a.apagado) return erro(res, id, [404, "not_found_error", "File not found"]);
        a.apagado = true; est.apagados.push(fid);
        return responder(res, 200, { id: fid, type: "file_deleted" }, id);
      }
      if (req.method === "POST" && url.pathname === "/v1/messages") return await mensagens(req, res, corpo, id, n);
      problema(n, "rota que o servidor de mentira não conhece: " + req.method + " " + url.pathname);
      erro(res, id, [404, "not_found_error", "rota desconhecida"]);
    } catch (x) {
      est.problemas.push("o servidor de mentira falhou: " + (x?.stack || x));
      try { res.writeHead(500); res.end(); } catch {}
    }
  });
  await new Promise((ok, ruim) => { servidor.once("error", ruim); servidor.listen(porta, "127.0.0.1", ok); });
  const url = "http://127.0.0.1:" + servidor.address().port;
  return { url, porta: servidor.address().port, estado: est, fechar: () => new Promise(r => { servidor.closeAllConnections?.(); servidor.close(() => r()); }) };
}

// rodado direto: fica no ar até o Ctrl+C
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const f = await iniciarFalso(Number(process.argv[2]) || 8790);
  console.log(`Anthropic de mentira em ${f.url} (chave "${CHAVE_FALSA}"). No .dev.vars: ANTHROPIC_URL="${f.url}" e ANTHROPIC_API_KEY="${CHAVE_FALSA}".`);
}

// "npm test": confere que o Worker empacota (wrangler deploy --dry-run, com a biblioteca da Anthropic dentro), sobe um servidor de
// mentira da Anthropic (test/anthropic-falso.mjs) e o wrangler dev em modo de teste numa porta própria (8788), com banco e KV novos
// numa pasta temporária, roda o teste de ponta a ponta (test/ponta-a-ponta.mjs) e desliga tudo.
import { spawn, execSync } from "node:child_process";
import { existsSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { iniciarFalso, CHAVE_FALSA } from "./anthropic-falso.mjs";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!existsSync(join(raiz, ".dev.vars"))) copyFileSync(join(raiz, ".dev.vars.exemplo"), join(raiz, ".dev.vars"));
const PORTA = 8788, BASE = `http://localhost:${PORTA}`;
const ambiente = { ...process.env, WRANGLER_SEND_METRICS: "false" };
// o empacotamento primeiro: se uma versão nova da biblioteca da Anthropic passar a pedir algo que o Worker não tem, falha aqui (e não na publicação)
const pacote = mkdtempSync(join(tmpdir(), "vpx-assinatura-pacote-"));
try {
  execSync(`npx wrangler deploy --dry-run --outdir "${pacote}"`, { cwd: raiz, stdio: "pipe", env: ambiente });
  console.log("Empacotamento do Worker (wrangler deploy --dry-run): ok");
} catch (x) {
  console.error("O empacotamento do Worker falhou (wrangler deploy --dry-run):\n" + String(x.stdout || "") + String(x.stderr || x.message || ""));
  process.exit(1);
} finally { try { rmSync(pacote, { recursive: true, force: true }); } catch {} }
// a Anthropic de mentira: o Worker fala com ela pela biblioteca oficial (ANTHROPIC_URL só vale no modo de teste)
const falso = await iniciarFalso();
const estado = mkdtempSync(join(tmpdir(), "vpx-assinatura-teste-"));
const wr = spawn(`npx wrangler dev --port ${PORTA} --local --persist-to "${estado}" --var URL_PUBLICA:${BASE} --var ANTHROPIC_URL:${falso.url} --var ANTHROPIC_API_KEY:${CHAVE_FALSA} --var VOZ_FALSA:hidrante_um_conforme --show-interactive-dev-session=false`,
  { cwd: raiz, shell: true, stdio: ["ignore", "pipe", "pipe"], env: ambiente });
let log = "";
wr.stdout.on("data", d => log += d); wr.stderr.on("data", d => log += d);
async function parar() {
  try { if (process.platform === "win32") execSync(`taskkill /pid ${wr.pid} /T /F`, { stdio: "ignore" }); else wr.kill("SIGTERM"); } catch {}
  try { await falso.fechar(); } catch {}
  try { rmSync(estado, { recursive: true, force: true }); } catch {}
}
let codigo = 1;
try {
  let pronto = false;
  for (let i = 0; i < 90 && !pronto; i++) {
    await new Promise(r => setTimeout(r, 1000));
    try { pronto = (await fetch(BASE + "/v")).ok; } catch {}
  }
  if (!pronto) { console.error("O wrangler dev não subiu:\n" + log.slice(-3000)); throw new Error("sem servidor"); }
  const t = spawn(process.execPath, [join(raiz, "test", "ponta-a-ponta.mjs")], { stdio: "inherit", env: { ...process.env, BASE, FALSO: falso.url } });
  codigo = await new Promise(ok => t.on("exit", ok));
  if (codigo) console.error("\n--- final do registro do wrangler ---\n" + log.split("\n").filter(l => /error|exception|✘/i.test(l)).slice(-20).join("\n"));
} finally { await parar(); }
process.exit(codigo);

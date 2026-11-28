// Provisiona e limpa o PostgreSQL e o Redis exclusivos da rodada de integração da fila.
// O globalSetup apenas lê os marcadores gravados aqui.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import Redis from "ioredis";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const modo = process.argv[2];

function erro(mensagem) {
  console.error(`[fila-teste] ${mensagem}`);
  process.exit(1);
}

function exigirAmbiente(nome) {
  const valor = process.env[nome];
  if (!valor) erro(`${nome} não está configurada.`);
  return valor;
}

function identificadorDaRodada() {
  const bruto =
    process.env.FILA_RUN_ID ??
    (process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? "1"}`
      : `${Date.now()}-${process.pid}`);
  const limpo = bruto
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  if (!limpo) erro("FILA_RUN_ID não gerou um identificador válido.");
  return limpo;
}

function arquivoDoAmbiente(runId) {
  return (
    process.env.FILA_AMBIENTE_ARQUIVO ??
    path.join("/tmp/opencode", `frequenciapp-fila-${runId}.env`)
  );
}

function urlComBanco(url, banco) {
  const destino = new URL(url);
  destino.pathname = `/${banco}`;
  return destino.toString();
}

function nomeDoBanco(url) {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
}

function escaparShell(valor) {
  return `'${String(valor).replaceAll("'", `'\\''`)}'`;
}

async function criar() {
  const runId = identificadorDaRodada();
  const directUrl = exigirAmbiente("DIRECT_URL");
  const redisUrl = exigirAmbiente("REDIS_URL");
  const banco = `fila_qa_${runId}`;
  const databaseUrl = urlComBanco(directUrl, banco);
  const prefixo = `{frequenciapp-teste-${runId}}`;
  const arquivo = arquivoDoAmbiente(runId);
  const authSecret = process.env.AUTH_SECRET ?? "segredo-dummy-de-32-bytes-para-testes-00";

  const linhas = [
    `export FILA_RUN_ID=${escaparShell(runId)}`,
    `export FILA_AMBIENTE_SINTETICO=true`,
    `export DATABASE_URL=${escaparShell(databaseUrl)}`,
    `export DIRECT_URL=${escaparShell(databaseUrl)}`,
    `export FILA_DIRECT_URL_ADMIN=${escaparShell(directUrl)}`,
    `export REDIS_URL=${escaparShell(redisUrl)}`,
    `export BULLMQ_PREFIX=${escaparShell(prefixo)}`,
    `export AUTH_SECRET=${escaparShell(authSecret)}`,
    `export NODE_ENV=test`,
    `export FILA_DRIVER=redis`,
    `export FILA_PLANILHA_TRANSPORTE=bullmq`,
    `export FILA_TRABALHOS_HABILITADA=true`,
    `export WORKER_TIMEOUT=30`,
    `export POOL_MAX_CONEXOES=5`,
    `export TZ_APP=America/Fortaleza`,
    "",
  ];
  const admin = new pg.Client({ connectionString: directUrl });
  await admin.connect();
  try {
    const existente = await admin.query("select 1 from pg_database where datname = $1", [banco]);
    if (existente.rowCount > 0) erro(`O banco ${banco} já existe. Use outro FILA_RUN_ID.`);
    await mkdir(path.dirname(arquivo), { recursive: true });
    await writeFile(arquivo, linhas.join("\n"), { mode: 0o600 });
    await admin.query(`CREATE DATABASE "${banco}"`);
  } finally {
    await admin.end();
  }

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: RAIZ,
    env: { ...process.env, DATABASE_URL: databaseUrl, DIRECT_URL: databaseUrl },
    stdio: "inherit",
  });

  const bancoCliente = new pg.Client({ connectionString: databaseUrl });
  await bancoCliente.connect();
  try {
    await bancoCliente.query(`
      CREATE TABLE fila_ambiente_teste (
        run_id text PRIMARY KEY,
        criado_em timestamptz NOT NULL DEFAULT now()
      )
    `);
    await bancoCliente.query("INSERT INTO fila_ambiente_teste (run_id) VALUES ($1)", [runId]);
  } finally {
    await bancoCliente.end();
  }

  const redis = new Redis(redisUrl);
  try {
    const chave = `${prefixo}:ambiente`;
    const existente = await redis.get(chave);
    if (existente && existente !== runId)
      erro(`O marcador Redis ${chave} já pertence a outra rodada.`);
    await redis.set(chave, runId, "EX", 86_400);
  } finally {
    redis.disconnect();
  }

  console.warn(`[fila-teste] banco ${banco}, prefixo ${prefixo}, ambiente ${arquivo}`);
}

async function limpar() {
  const arquivo = process.env.FILA_AMBIENTE_ARQUIVO;
  if (!arquivo) return;
  let conteudo;
  try {
    conteudo = await readFile(arquivo, "utf8");
  } catch {
    return;
  }
  const valores = {};
  for (const linha of conteudo.split("\n")) {
    const encontrado = /^export ([A-Z0-9_]+)='(.*)'$/.exec(linha);
    if (encontrado) valores[encontrado[1]] = encontrado[2].replaceAll(`'\\''`, "'");
  }
  const databaseUrl = valores.DATABASE_URL;
  const directUrl = valores.FILA_DIRECT_URL_ADMIN ?? valores.DIRECT_URL;
  const redisUrl = valores.REDIS_URL;
  const prefixo = valores.BULLMQ_PREFIX;
  const banco = databaseUrl ? nomeDoBanco(databaseUrl) : "";
  if (directUrl && banco.startsWith("fila_qa_")) {
    const admin = new pg.Client({ connectionString: directUrl });
    await admin.connect().catch(() => undefined);
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${banco}" WITH (FORCE)`);
    } catch (erro) {
      console.error(`[fila-teste] falha ao apagar ${banco}: ${erro.message}`);
    } finally {
      await admin.end().catch(() => undefined);
    }
  }
  if (redisUrl && prefixo) {
    const redis = new Redis(redisUrl);
    try {
      const chaves = await redis.keys(`${prefixo}:*`);
      if (chaves.length > 0) await redis.del(...chaves);
    } catch (erro) {
      console.error(`[fila-teste] falha ao limpar Redis: ${erro.message}`);
    } finally {
      redis.disconnect();
    }
  }
  await rm(arquivo, { force: true });
}

if (modo === "criar") {
  await criar();
} else if (modo === "limpar") {
  await limpar();
} else {
  erro("Uso: node provisionar.mjs criar|limpar");
}

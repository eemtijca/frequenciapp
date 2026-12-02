// Compara a CLI Go e a agenda anterior por HTTP no loopback, sem serviços do aplicativo.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const binario = process.env.AGENDA_BIN;
const legado = fileURLToPath(new URL("./fixtures/agenda-legada.mjs", import.meta.url));
const seletores = ["AGENDA_NOTIFICACOES", "AGENDA_PLANILHAS", "AGENDA_INDICADORES"];
const rotas = ["/api/notificacoes/agenda", "/api/planilha/fila/agenda", "/api/indicadores/agenda"];
const segredo = "agenda-segredo-sintetico";
const janela = (ms) => new Date(Math.floor(ms / 300_000) * 300_000).toISOString();

async function iniciarServidor(t, responder) {
  const servidor = createServer(responder);
  servidor.listen(0, "127.0.0.1");
  await once(servidor, "listening");
  t.after(() => {
    servidor.closeAllConnections();
    servidor.close();
  });
  return `http://127.0.0.1:${servidor.address().port}`;
}

async function executar(comando, args, env, cwd) {
  const inicio = Date.now();
  const filho = spawn(comando, args, { env, cwd, timeout: 10000, killSignal: "SIGKILL" });
  let saida = "";
  let erro = "";
  filho.stdout.setEncoding("utf8").on("data", (dados) => (saida += dados));
  filho.stderr.setEncoding("utf8").on("data", (dados) => (erro += dados));
  const [status, sinal] = await once(filho, "close");
  assert.equal(sinal, null);
  assert.ok(!`${saida}${erro}`.includes(segredo));
  assert.ok(!`${saida}${erro}`.includes("corpo-sintetico"));
  return { inicio, status, saida, erro };
}

function observar(requisicao, recebidas) {
  const url = new URL(requisicao.url, "http://sintetico");
  recebidas.push({
    metodo: requisicao.method,
    rota: url.pathname,
    query: url.search,
    auth: requisicao.headers.authorization ?? "",
    em: Date.now(),
  });
}

const desabilitar = Object.fromEntries(seletores.map((nome) => [nome, "false"]));

test("o comando histórico aceita as duas imagens; a ponte nunca volta à agenda Node", async (t) => {
  assert.ok(binario && isAbsolute(binario), "AGENDA_BIN deve apontar para a CLI Go compilada");
  const raiz = await mkdtemp(join(tmpdir(), "agenda-imagens-"));
  t.after(() => rm(raiz, { force: true, recursive: true }));
  const entrada = "scripts/servidor/agenda.mjs";
  const antiga = join(raiz, "antiga");
  const ponte = join(raiz, "ponte");
  for (const imagem of [antiga, ponte]) {
    await mkdir(dirname(join(imagem, entrada)), { recursive: true });
  }
  await copyFile(legado, join(antiga, entrada));
  await copyFile(new URL(`../../${entrada}`, import.meta.url), join(ponte, entrada));
  const executavel = join(ponte, "bin/frequenciapp-agenda");
  await mkdir(dirname(executavel));
  await copyFile(binario, executavel);

  const recebidas = [];
  let codigo = 202;
  const base = await iniciarServidor(t, (req, res) => {
    observar(req, recebidas);
    res.writeHead(codigo).end();
  });
  const env = {
    ...desabilitar,
    AGENDA_NOTIFICACOES: "true",
    AGENDA_URL: base,
    AGENDA_TIMEOUT: "1",
    CRON_SECRET: segredo,
  };
  const chamar = (imagem, config = env) => executar(process.execPath, [entrada], config, imagem);
  for (const imagem of [antiga, ponte]) {
    for (const [http, status, saida, erro] of [
      [202, 0, `[agenda] ${rotas[0]}: ok\n`, ""],
      [503, 1, "", `[agenda] ${rotas[0]}: HTTP 503\n`],
    ]) {
      codigo = http;
      recebidas.length = 0;
      const resultado = await chamar(imagem);
      assert.equal(resultado.status, status, resultado.erro);
      assert.equal(resultado.saida, saida);
      assert.equal(resultado.erro, erro);
      assert.deepEqual(
        recebidas.map(({ metodo, rota, query, auth }) => ({ metodo, rota, query, auth })),
        [{ metodo: "GET", rota: rotas[0], query: "", auth: `Bearer ${segredo}` }],
      );
    }
  }

  recebidas.length = 0;
  const inativa = await chamar(ponte, desabilitar);
  assert.equal(inativa.status, 0, inativa.erro);
  assert.deepEqual(recebidas, []);

  async function verificarRecusa(config) {
    const resultado = await chamar(ponte, config);
    assert.equal(resultado.status, 1);
    assert.equal(resultado.saida, "");
    assert.match(resultado.erro, /não foi possível executar a agenda Go/);
    assert.deepEqual(recebidas, []);
  }
  await chmod(executavel, 0o444);
  await verificarRecusa(env);
  await rm(executavel);
  await verificarRecusa(env);
  await verificarRecusa(desabilitar);
});

test("o wrapper usa spawn quando process.execve não existe", async (t) => {
  const raiz = await mkdtemp(join(tmpdir(), "agenda-fallback-"));
  t.after(() => rm(raiz, { force: true, recursive: true }));
  const entrada = join(raiz, "scripts", "servidor", "agenda.mjs");
  await mkdir(dirname(entrada), { recursive: true });
  await copyFile(new URL("../../scripts/servidor/agenda.mjs", import.meta.url), entrada);
  const executavel = join(raiz, "bin", "frequenciapp-agenda");
  await mkdir(dirname(executavel), { recursive: true });
  await writeFile(executavel, "#!/bin/sh\nexit 23\n", { mode: 0o755 });
  await chmod(executavel, 0o755);

  const resultado = await executar(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `process.execve = undefined; await import(${JSON.stringify(entrada)});`,
    ],
    {},
    raiz,
  );
  assert.equal(resultado.status, 23, resultado.erro);
});

test("a CLI Go preserva o prefixo HTTP enviado pela agenda legada", async (t) => {
  assert.ok(binario && isAbsolute(binario), "AGENDA_BIN deve apontar para a CLI Go compilada");
  const recebidas = [];
  const base = await iniciarServidor(t, (req, res) => {
    recebidas.push(req.url);
    res.writeHead(202).end();
  });
  for (const [entrada, prefixo] of [
    ["/a/../app//", "/app"],
    ["/a/%2e%2E/app", "/app"],
    ["/a/.%2E/app", "/app"],
    ["/a/%2e/app", "/a/app"],
    ["/a//../app", "/a/app"],
    ["/a//app%2Fx/", "/a//app%2Fx"],
  ]) {
    const config = {
      ...desabilitar,
      AGENDA_NOTIFICACOES: "true",
      AGENDA_URL: base + entrada,
      CRON_SECRET: segredo,
    };
    for (const [comando, args] of [
      [process.execPath, [legado]],
      [binario, []],
    ]) {
      recebidas.length = 0;
      const resultado = await executar(comando, args, config);
      assert.equal(resultado.status, 0, resultado.erro);
      assert.deepEqual(recebidas, [prefixo + rotas[0]], entrada);
    }
  }
});

test("a CLI Go reproduz a agenda legada no contrato HTTP e na saída", async (t) => {
  assert.ok(binario && isAbsolute(binario), "AGENDA_BIN deve apontar para a CLI Go compilada");
  const recebidas = [];
  let modo = "ok";
  const base = await iniciarServidor(t, (req, res) => {
    observar(req, recebidas);
    if (req.url === `/sub${rotas[0]}`) {
      if (modo === "timeout") return; // Mantém a resposta pendente até o cliente cancelar.
      if (modo === "rede") return req.socket.destroy();
    }
    res.writeHead(modo === "http" && req.url === `/sub${rotas[1]}` ? 503 : 202);
    res.end("corpo-sintetico");
  });

  async function comparar(ambiente, esperadas, codigo) {
    const config = { CRON_SECRET: segredo, AGENDA_URL: `${base}/sub//`, ...ambiente };
    const resultados = [];
    for (const [comando, args] of [
      [process.execPath, [legado]],
      [binario, []],
    ]) {
      recebidas.length = 0;
      const { inicio, ...resultado } = await executar(comando, args, config);
      assert.equal(resultado.status, codigo, resultado.erro);
      assert.deepEqual(
        recebidas.map((r) => r.rota),
        esperadas.map((rota) => `/sub${rota}`),
      );
      for (const r of recebidas) {
        assert.equal(r.metodo, "GET");
        assert.equal(r.auth, `Bearer ${segredo}`);
        if (r.rota.endsWith(rotas[2])) {
          const janelas = [janela(inicio), janela(recebidas[0].em)];
          assert.ok(
            janelas.some((j) => r.query === `?janela=${encodeURIComponent(j)}`),
            r.query,
          );
        } else assert.equal(r.query, "");
      }
      resultados.push(resultado);
    }
    assert.deepEqual(resultados[1], resultados[0]);
    return resultados[1];
  }

  await comparar({}, rotas, 0);
  for (let mascara = 0; mascara < 8; mascara++) {
    const ambiente = Object.fromEntries(
      seletores.map((n, i) => [n, String(!!(mascara & (1 << i)))]),
    );
    await comparar(
      ambiente,
      rotas.filter((_, i) => mascara & (1 << i)),
      0,
    );
  }
  await comparar(
    { ...desabilitar, AGENDA_TIMEOUT: "inválido", AGENDA_URL: "", CRON_SECRET: "" },
    [],
    0,
  );
  for (const nome of seletores) {
    for (const valor of ["", "TRUE", "1", "sim"]) {
      assert.match((await comparar({ [nome]: valor }, [], 1)).erro, /deve ser true ou false/);
    }
  }
  assert.match((await comparar({ CRON_SECRET: "" }, [], 1)).erro, /CRON_SECRET não configurado/);
  for (const valor of ["", "0", "-1", "1.5", "2147484", " 3", "1e1", "NaN"]) {
    assert.match((await comparar({ AGENDA_TIMEOUT: valor }, [], 1)).erro, /AGENDA_TIMEOUT/);
  }
  for (const valor of ["1", "0003", "2147483"]) await comparar({ AGENDA_TIMEOUT: valor }, rotas, 0);
  for (const valor of ["", "ftp://sintetico", "http://["]) {
    assert.match((await comparar({ AGENDA_URL: valor }, [], 1)).erro, /AGENDA_URL/);
  }

  for (const valor of [
    `${base}?segredo=${segredo}`,
    `${base}#${segredo}`,
    base.replace("://", `://${segredo}@`),
  ]) {
    recebidas.length = 0;
    const r = await executar(binario, [], { CRON_SECRET: segredo, AGENDA_URL: valor });
    assert.equal(r.status, 1);
    assert.match(r.erro, /AGENDA_URL/);
    assert.deepEqual(recebidas, []);
  }

  modo = "http";
  assert.match((await comparar({}, rotas, 1)).erro, /HTTP 503/);
  modo = "rede";
  assert.match((await comparar({}, rotas, 1)).erro, /falha de rede ou timeout/);
  modo = "timeout";
  assert.match(
    (await comparar({ AGENDA_TIMEOUT: "1" }, rotas, 1)).erro,
    /falha de rede ou timeout/,
  );
});

test("redirecionar preserva o segredo só na mesma origem e não o reintroduz", async (t) => {
  assert.ok(binario && isAbsolute(binario), "AGENDA_BIN deve apontar para a CLI Go compilada");
  const recebidas = [];
  const outro = await iniciarServidor(t, (req, res) => {
    observar(req, recebidas);
    res.writeHead(302, { Location: `${base}/volta` }).end();
  });
  const base = await iniciarServidor(t, (req, res) => {
    observar(req, recebidas);
    if (req.url === rotas[0]) return res.writeHead(302, { Location: "/mesma-origem" }).end();
    if (req.url === "/mesma-origem")
      return res.writeHead(302, { Location: `${outro}/salto` }).end();
    res.writeHead(200).end();
  });
  for (const [comando, args] of [
    [process.execPath, [legado]],
    [binario, []],
  ]) {
    recebidas.length = 0;
    const r = await executar(comando, args, {
      ...desabilitar,
      AGENDA_NOTIFICACOES: "true",
      AGENDA_URL: base,
      CRON_SECRET: segredo,
    });
    assert.equal(r.status, 0, r.erro);
    assert.deepEqual(
      recebidas.map(({ rota, auth }) => [rota, auth]),
      [
        [rotas[0], `Bearer ${segredo}`],
        ["/mesma-origem", `Bearer ${segredo}`],
        ["/salto", ""],
        ["/volta", ""],
      ],
    );
  }
});

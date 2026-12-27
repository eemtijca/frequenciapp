// Ensaia logs correlacionados com Alloy, Loki, Grafana, Caddy e Nginx descartáveis.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rodada = randomBytes(4).toString("hex");
const projeto = `frequenciapp-logs-${rodada}`;
const prefixo = `logs-${rodada}`;
const volumeApp = `${projeto}_logs_app`;
const pasta = mkdtempSync(path.join(tmpdir(), "frequenciapp-logs-"));
const imagemNode =
  "node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214";
const imagemCaddy =
  "caddy:2.11-alpine@sha256:78bd35025c7ba85961dd149ae670315129954e77abe2383ac47c89106b35ade9";
const imagemNginx = `frequenciapp-nginx:logs-${rodada}`;
const imagemApp = `frequenciapp-app-logs-${rodada}`;
const dominios = "frequencia.exemplo.invalid";
const senhaGrafana = `senha-${randomBytes(12).toString("hex")}`;
const chaveGrafana = randomBytes(32).toString("hex");
const marcador = `MARCADOR-${randomBytes(8).toString("hex")}`;
const containers = [];
const envBase = {
  ...process.env,
  AUTH_SECRET: "segredo-sintetico-de-validacao-com-32-caracteres",
  METRICAS_TOKEN: "token-sintetico-de-validacao-com-32-caracteres",
  POSTGRES_USER: "frequencia",
  POSTGRES_PASSWORD: "frequencia",
  POSTGRES_DB: "frequencia",
  COMPOSE_PROJECT_NAME: projeto,
};
let portaGrafana = 0;
let ambienteCompose = {};
let arquivoSobreposicao = "";

function executar(binario, argumentos, opcoes = {}) {
  const resultado = spawnSync(binario, argumentos, {
    cwd: repo,
    env: { ...envBase, ...(opcoes.env ?? {}) },
    encoding: "utf8",
    timeout: opcoes.prazo ?? 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (resultado.error || resultado.signal || resultado.status !== 0) {
    throw new Error(
      `${binario} ${argumentos.slice(0, 4).join(" ")} falhou: ${
        resultado.error?.message ?? resultado.stderr ?? resultado.signal
      }`,
    );
  }
  return resultado.stdout.trim();
}

function docker(...argumentos) {
  return executar("docker", argumentos);
}

function argumentosCompose(...argumentos) {
  return [
    "compose",
    "-p",
    projeto,
    "-f",
    path.join(repo, "compose.logs.yml"),
    "-f",
    path.join(repo, "compose.logs-nginx.yml"),
    ...(arquivoSobreposicao ? ["-f", arquivoSobreposicao] : []),
    "--profile",
    "logs",
    ...argumentos,
  ];
}

function compose(...argumentos) {
  return executar("docker", argumentosCompose(...argumentos), { env: ambienteCompose });
}

function iniciarContainer(nome, imagem, argumentos = [], opcoes = {}) {
  const id = docker(
    "run",
    "-d",
    "--name",
    nome,
    ...(opcoes.rede ? ["--network", opcoes.rede] : []),
    ...(opcoes.ip ? ["--ip", opcoes.ip] : []),
    ...(opcoes.alias ? ["--network-alias", opcoes.alias] : []),
    ...(opcoes.env ?? []).flatMap((valor) => ["-e", valor]),
    ...(opcoes.volumes ?? []).flatMap((valor) => ["-v", valor]),
    ...(opcoes.argumentos ?? []),
    imagem,
    ...argumentos,
  );
  if (!opcoes.registrar) containers.push(nome);
  return id;
}

function prepararFixtureApp() {
  const diretorio = path.join(pasta, "app-imagem");
  mkdirSync(diretorio, { recursive: true });
  copyFileSync(
    path.join(repo, "src/infra/eventos-api-escritor.ts"),
    path.join(diretorio, "eventos-api-escritor.ts"),
  );
  chmodSync(path.join(diretorio, "eventos-api-escritor.ts"), 0o644);
  escritaApp(path.join(diretorio, "app-fixture.mjs"));
  chmodSync(path.join(diretorio, "app-fixture.mjs"), 0o644);
  writeFileSync(
    path.join(diretorio, "Dockerfile"),
    `FROM ${imagemNode}
RUN install -d -o node -g node -m 0755 /var/log/frequenciapp/api
WORKDIR /app
COPY eventos-api-escritor.ts app-fixture.mjs ./
USER node
CMD ["node", "/app/app-fixture.mjs"]
`,
    { mode: 0o644 },
  );
  executar("docker", ["build", "-q", "-t", imagemApp, diretorio]);
  executar("docker", ["build", "-q", "-t", imagemNginx, path.join(repo, "infra/servidor/nginx")]);

  arquivoSobreposicao = path.join(pasta, "compose.logs-teste.yml");
  writeFileSync(
    arquivoSobreposicao,
    `services:
  app:
    image: ${imagemApp}
    entrypoint: ["node", "/app/app-fixture.mjs"]
    command: []
    networks:
      logs_ingestao:
        ipv4_address: 10.240.0.4
        aliases:
          - app
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
  nginx:
    image: "${imagemNginx}"
`,
    { mode: 0o644 },
  );
}

function portaLocalLivre() {
  return new Promise((resolver, rejeitar) => {
    const servidor = net.createServer();
    servidor.once("error", rejeitar);
    servidor.listen(0, "127.0.0.1", () => {
      const endereco = servidor.address();
      const porta = typeof endereco === "object" && endereco ? endereco.port : 0;
      servidor.close(() => resolver(porta));
    });
  });
}

async function esperarGrafana() {
  const limite = Date.now() + 90000;
  while (Date.now() < limite) {
    try {
      const resposta = await fetch(`http://127.0.0.1:${portaGrafana}/api/health`);
      if (resposta.ok) return;
    } catch {
      // Ainda subindo.
    }
    await new Promise((resolver) => setTimeout(resolver, 1000));
  }
  throw new Error("O Grafana não ficou saudável.");
}

async function consultarGrafana(consulta, limite = 20, quantidade = 1) {
  const login = await fetch(`http://127.0.0.1:${portaGrafana}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user: "admin", password: senhaGrafana }),
  });
  assert.equal(login.status, 200, "Login administrativo do Grafana falhou.");
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const url =
    `http://127.0.0.1:${portaGrafana}/api/datasources/proxy/uid/frequenciapp-logs/` +
    `loki/api/v1/query_range?query=${encodeURIComponent(consulta)}&limit=100`;
  const fim = Date.now() + limite * 1000;
  while (Date.now() < fim) {
    const resposta = await fetch(url, { headers: { Cookie: cookie } });
    if (resposta.ok) {
      const json = await resposta.json();
      const linhas = (json.data?.result ?? []).flatMap((serie) =>
        (serie.values ?? []).map(([, linha]) => ({
          rotulos: serie.stream,
          linha,
          evento: JSON.parse(linha),
        })),
      );
      if (linhas.length >= quantidade) return linhas;
    }
    await new Promise((resolver) => setTimeout(resolver, 500));
  }
  return [];
}

function lerVolume(volume, arquivo) {
  return docker(
    "run",
    "--rm",
    "--entrypoint",
    "/usr/local/bin/node",
    "-v",
    `${volume}:/vol:ro`,
    imagemNode,
    "-e",
    `process.stdout.write(require('node:fs').readFileSync('/vol/${arquivo}','utf8'))`,
  );
}

function requisitarCaddy(caminho, metodo = "GET", extras = {}) {
  const script = `
    const https = require("node:https");
    const opcoes = {
      hostname: ${JSON.stringify(`${prefixo}-caddy`)},
      port: 443,
      path: ${JSON.stringify(caminho)},
      method: ${JSON.stringify(metodo)},
      servername: ${JSON.stringify(dominios)},
      rejectUnauthorized: false,
      headers: {
        Host: ${JSON.stringify(dominios)},
        "X-Request-ID": "cliente-escolheu",
        Cookie: "sessao=${marcador}",
        "X-Marcador": "${marcador}",
        ...${JSON.stringify(extras)}
      },
    };
    const req = https.request(opcoes, (res) => {
      let corpo = "";
      res.on("data", (parte) => (corpo += parte));
      res.on("end", () => {
        console.log(JSON.stringify({ status: res.statusCode, id: res.headers["x-request-id"], corpo }));
      });
    });
    req.on("error", (erro) => { console.error(erro); process.exit(1); });
    if (${JSON.stringify(metodo)} !== "GET" && ${JSON.stringify(metodo)} !== "HEAD") req.write("corpo ${marcador}");
    req.end();
  `;
  return JSON.parse(
    executar("docker", [
      "run",
      "--rm",
      "--network",
      `${projeto}_logs_ingestao`,
      "--ip",
      "10.240.0.6",
      imagemNode,
      "node",
      "-e",
      script,
    ]),
  );
}

async function esperarEstatisticas(quantidade) {
  const limite = Date.now() + 15000;
  let ultimas = null;
  while (Date.now() < limite) {
    const resposta = requisitarCaddy("/__stats");
    assert.equal(resposta.status, 200, "A aplicação não respondeu às estatísticas do escritor.");
    ultimas = JSON.parse(resposta.corpo);
    if (ultimas.falhas > 0) {
      throw new Error(`O escritor registrou falhas: ${resposta.corpo}`);
    }
    if (ultimas.gravados >= quantidade) return ultimas;
    await new Promise((resolver) => setTimeout(resolver, 200));
  }
  throw new Error(`O escritor não gravou ${quantidade} eventos: ${JSON.stringify(ultimas)}`);
}

async function esperarNginx() {
  const limite = Date.now() + 15000;
  let ultimoErro = "";
  while (Date.now() < limite) {
    try {
      const resposta = requisitarNginx("/api/saude");
      if (resposta.status === 503) return resposta;
      ultimoErro = `status ${resposta.status}`;
    } catch (erro) {
      ultimoErro = erro.message;
    }
    await new Promise((resolver) => setTimeout(resolver, 500));
  }
  throw new Error(`O Nginx não ficou pronto: ${ultimoErro}`);
}

function requisitarNginx(caminho, metodo = "GET", extras = {}) {
  const script = `
    fetch("http://nginx${caminho}", {
      method: ${JSON.stringify(metodo)},
      headers: {
        "X-Request-ID": "cliente-escolheu",
        Cookie: "sessao=${marcador}",
        "X-Marcador": "${marcador}",
        ...${JSON.stringify(extras)}
      },
      ...(${JSON.stringify(metodo)} === "GET" ? {} : { body: "corpo ${marcador}" })
    }).then(async (res) => {
      console.log(JSON.stringify({ status: res.status, id: res.headers.get("x-request-id"), corpo: await res.text() }));
    });
  `;
  return JSON.parse(
    executar("docker", [
      "run",
      "--rm",
      "--network",
      `${projeto}_logs_ingestao`,
      "--ip",
      "10.240.0.6",
      imagemNode,
      "node",
      "-e",
      script,
    ]),
  );
}

async function principal() {
  prepararFixtureApp();
  writeFileSync(path.join(pasta, "admin"), senhaGrafana, { mode: 0o644 });
  writeFileSync(path.join(pasta, "key"), chaveGrafana, { mode: 0o644 });
  chmodSync(path.join(pasta, "admin"), 0o644);
  chmodSync(path.join(pasta, "key"), 0o644);
  portaGrafana = await portaLocalLivre();
  ambienteCompose = {
    GRAFANA_ADMIN_SENHA_ARQUIVO: path.join(pasta, "admin"),
    GRAFANA_SECRET_KEY_ARQUIVO: path.join(pasta, "key"),
    GRAFANA_PORTA: String(portaGrafana),
    GRAFANA_URL: `http://127.0.0.1:${portaGrafana}`,
    LOGS_RETENCAO: "168h",
  };
  docker("volume", "create", volumeApp);
  compose("up", "-d", "loki", "alloy", "grafana", "grafana-ui");
  await esperarGrafana();
  compose("up", "-d", "app");

  const redeIngestao = `${projeto}_logs_ingestao`;
  iniciarContainer(
    `${prefixo}-caddy`,
    imagemCaddy,
    ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"],
    {
      rede: redeIngestao,
      ip: "10.240.0.5",
      env: [`DOMINIO=${dominios}`],
      volumes: [
        `${path.join(repo, "infra/observabilidade/logs/Caddyfile.interno")}:/etc/caddy/Caddyfile:ro`,
        `${path.join(repo, "infra/observabilidade/logs/caddy/log-api.caddy")}:/etc/caddy/log-api.caddy:ro`,
        `${path.join(repo, "infra/observabilidade/logs/rotas.caddy")}:/etc/caddy/rotas.caddy:ro`,
        `${projeto}_logs_caddy:/var/log/frequenciapp/caddy`,
      ],
    },
  );

  await new Promise((resolver) => setTimeout(resolver, 2000));

  const sucesso = requisitarCaddy(`/api/alunos/aluno-sintetico?x=${marcador}`);
  assert.equal(sucesso.status, 200);
  assert.notEqual(sucesso.id, "cliente-escolheu");
  assert.match(sucesso.id, /^[A-Za-z0-9][A-Za-z0-9_-]{15,63}$/);

  const falha = requisitarCaddy("/api/frequencias", "POST");
  assert.equal(falha.status, 500);
  assert.notEqual(falha.id, sucesso.id);

  const metricas = requisitarCaddy("/api/metricas");
  assert.equal(metricas.status, 404);
  assert.match(metricas.id, /^[A-Za-z0-9][A-Za-z0-9_-]{15,63}$/);

  const desconhecida = requisitarCaddy(`/api/nao-existe/${marcador}`);
  assert.equal(desconhecida.status, 404);

  const saude = requisitarCaddy("/api/saude");
  assert.equal(saude.status, 200);

  const linhasSucesso = await consultarGrafana(
    `{servico="frequenciapp"} | json | request_id="${sucesso.id}"`,
    20,
    2,
  );
  assert.equal(linhasSucesso.length, 2, "Sucesso precisa ter evento da borda e da aplicação.");
  assert.deepEqual(linhasSucesso.map((item) => item.evento.origem).sort(), ["aplicacao", "proxy"]);
  for (const item of linhasSucesso) {
    assert.equal(item.evento.rota, "/api/alunos/:id");
    assert.equal(item.evento.status, 200);
    assert.equal(typeof item.evento.duracao_s, "number");
  }
  const seriesBrutas = await consultarGrafana('{servico="frequenciapp"}');
  for (const item of seriesBrutas) {
    assert.deepEqual(Object.keys(item.rotulos).sort(), ["origem", "servico"]);
  }

  const linhasFalha = await consultarGrafana(
    `{servico="frequenciapp"} | json | request_id="${falha.id}"`,
    20,
    2,
  );
  assert.equal(linhasFalha.length, 2);
  const aplicacao = linhasFalha.find((item) => item.evento.origem === "aplicacao");
  assert.equal(aplicacao?.evento.categoria, "erro_interno");
  assert.equal(aplicacao?.evento.etapa, "aplicacao");

  const estatisticas = await esperarEstatisticas(2);
  assert.equal(estatisticas.falhas, 0, "A aplicação precisa gravar como usuário node.");
  assert.ok(estatisticas.gravados >= 2);

  const linhasMetricas = await consultarGrafana(
    `{servico="frequenciapp"} | json | request_id="${metricas.id}"`,
  );
  assert.equal(linhasMetricas.length, 1);
  assert.equal(linhasMetricas[0]?.evento.origem, "proxy");
  assert.equal(linhasMetricas[0]?.evento.status, 404);

  const linhasDesconhecida = await consultarGrafana(
    `{servico="frequenciapp"} | json | request_id="${desconhecida.id}"`,
  );
  assert.equal(linhasDesconhecida.length, 1);
  assert.equal(linhasDesconhecida[0]?.evento.rota, "desconhecida");

  const linhasSaude = await consultarGrafana(
    `{servico="frequenciapp"} | json | request_id="${saude.id}"`,
  );
  assert.equal(linhasSaude.length, 1);
  assert.equal(linhasSaude[0]?.evento.origem, "proxy");

  // A indisponibilidade do Alloy não impede a API; as posições retomam sem duplicar.
  docker("stop", `${projeto}-alloy-1`);
  const duranteQueda = requisitarCaddy(`/api/alunos/${marcador}`);
  assert.equal(duranteQueda.status, 200);
  const idQueda = duranteQueda.id;

  // Nginx inicia e recarrega com o Alloy parado graças ao IP fixo da rede interna.
  compose("up", "-d", "nginx");
  const nomeNginx = `${projeto}-nginx-1`;
  await esperarNginx();
  assert.equal(
    docker("inspect", "-f", "{{.State.Running}}", nomeNginx),
    "true",
    "O Nginx precisa permanecer em execução sem o Alloy.",
  );
  const nginxParado = requisitarNginx(`/api/alunos/${marcador}`);
  assert.equal(nginxParado.status, 503);
  assert.notEqual(nginxParado.id, "cliente-escolheu");
  docker("exec", nomeNginx, "nginx", "-t");
  docker("exec", nomeNginx, "nginx", "-s", "reload");
  await esperarNginx();
  assert.equal(
    docker("inspect", "-f", "{{.State.Running}}", nomeNginx),
    "true",
    "O Nginx precisa recarregar sem o Alloy.",
  );

  docker("start", `${projeto}-alloy-1`);
  const linhasQueda = await consultarGrafana(
    `{servico="frequenciapp"} | json | request_id="${idQueda}"`,
    20,
    2,
  );
  assert.equal(linhasQueda.length, 2, "O evento enfileirado deve chegar uma vez após o reinício.");

  const nginx = requisitarNginx(`/api/alunos/${marcador}?x=${marcador}`);
  assert.equal(nginx.status, 503);
  assert.notEqual(nginx.id, "cliente-escolheu");
  const linhasNginx = await consultarGrafana(
    `{servico="frequenciapp"} | json | request_id="${nginx.id}"`,
  );
  assert.equal(linhasNginx.length, 1);
  assert.equal(linhasNginx[0]?.evento.origem, "proxy");
  assert.equal(linhasNginx[0]?.evento.rota, "/api/alunos/:id");
  assert.equal(linhasNginx[0]?.evento.status, 503);

  // Nenhum marcador sensível chega ao arquivo nem ao Loki.
  const arquivoApp = lerVolume(volumeApp, "eventos.jsonl");
  const arquivoCaddy = lerVolume(`${projeto}_logs_caddy`, "eventos.jsonl");
  const eventosArquivo = arquivoApp
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((linha) => JSON.parse(linha));
  assert.ok(
    eventosArquivo.some((evento) => evento.request_id === sucesso.id),
    "O arquivo da aplicação precisa conter o evento gravado como node.",
  );
  assert.ok(eventosArquivo.some((evento) => evento.request_id === falha.id));
  const donoArquivo = docker(
    "run",
    "--rm",
    "--entrypoint",
    "/usr/local/bin/node",
    "-v",
    `${volumeApp}:/vol:ro`,
    imagemNode,
    "-e",
    "process.stdout.write(String(require('node:fs').statSync('/vol/eventos.jsonl').uid))",
  );
  assert.equal(donoArquivo, "1000", "O arquivo de eventos precisa pertencer ao usuário node.");
  for (const conteudo of [arquivoApp, arquivoCaddy]) {
    assert.ok(!conteudo.includes(marcador), "Marcador sensível encontrado na fonte de log.");
    assert.ok(!conteudo.includes("cliente-escolheu"), "ID do cliente não pode ser aceito.");
  }
  const todos = await consultarGrafana(`{servico="frequenciapp"} | json | request_id=~".+"`);
  const corpoLoki = JSON.stringify(todos);
  assert.ok(!corpoLoki.includes(marcador), "Marcador sensível encontrado no Loki.");
  assert.ok(!corpoLoki.includes("cliente-escolheu"), "ID do cliente encontrado no Loki.");

  // A aplicação continua respondendo mesmo com Loki desligado.
  docker("stop", `${projeto}-loki-1`);
  const semLoki = requisitarCaddy(`/api/alunos/${marcador}`);
  assert.equal(semLoki.status, 200);

  // O upstream indisponível gera 502 na borda e nenhum evento da aplicação.
  docker("start", `${projeto}-loki-1`);
  await new Promise((resolver) => setTimeout(resolver, 4000));
  compose("stop", "app");
  const indisponivel = requisitarCaddy("/api/frequencias", "POST");
  assert.equal(indisponivel.status, 502);
  const linhas502 = await consultarGrafana(
    `{servico="frequenciapp"} | json | request_id="${indisponivel.id}"`,
    30,
  );
  assert.equal(linhas502.length, 1);
  assert.equal(linhas502[0]?.evento.origem, "proxy");
  assert.equal(linhas502[0]?.evento.status, 502);

  process.stdout.write("Ensaio aprovado: logs correlacionados, privacidade e falhas.\n");
}

function escritaApp(arquivo) {
  writeFileSync(
    arquivo,
    `import http from "node:http";
import { criarEscritorDeEventos } from "./eventos-api-escritor.ts";

const arquivo = process.env.LOGS_API_ARQUIVO;
if (!arquivo) throw new Error("LOGS_API_ARQUIVO ausente.");
const escritor = criarEscritorDeEventos({
  arquivo,
  tamanhoMaximo: Number(process.env.LOGS_API_TAMANHO_MAX_BYTES) || undefined,
  arquivosMaximos: Number(process.env.LOGS_API_ARQUIVOS_MAXIMOS) || undefined,
  filaMaxima: Number(process.env.LOGS_API_FILA_MAXIMA) || undefined,
});

http.createServer((req, res) => {
  const url = new URL(req.url, "http://app");
  if (url.pathname === "/__stats") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(escritor.estatisticas()));
    return;
  }
  const id = req.headers["x-request-id"];
  const metodo = req.method;
  let status = 404;
  let rota = "desconhecida";
  let categoria;
  let etapa;
  if (metodo === "GET" && /^\\/api\\/alunos\\/[^/]+$/.test(url.pathname)) {
    status = 200;
    rota = "/api/alunos/:id";
  } else if (metodo === "POST" && url.pathname === "/api/frequencias") {
    status = 500;
    rota = "/api/frequencias";
    categoria = "erro_interno";
    etapa = "aplicacao";
  } else if (metodo === "GET" && url.pathname === "/api/saude") {
    status = 200;
    rota = "/api/saude";
  }
  if (rota !== "/api/saude" && (rota !== "desconhecida" || status !== 404)) {
    const evento = {
      ts: new Date().toISOString(),
      origem: "aplicacao",
      request_id: id,
      metodo,
      rota,
      status,
      duracao_s: 0.001,
      ...(categoria ? { categoria, etapa } : {}),
    };
    escritor.escrever(JSON.stringify(evento) + "\\n");
  }
  res.writeHead(status, { "Content-Type": "application/json", "X-Request-ID": id ?? "" });
  res.end(JSON.stringify({ ok: status < 400 }));
}).listen(3000, "0.0.0.0");

for (const sinal of ["SIGTERM", "SIGINT"]) {
  process.once(sinal, async () => {
    await escritor.encerrar();
    process.exit(0);
  });
}
`,
  );
}

let codigo = 0;
try {
  await principal();
} catch (erro) {
  codigo = 1;
  console.error(erro);
  for (const [volume, arquivo] of [
    [volumeApp, "eventos.jsonl"],
    [`${projeto}_logs_caddy`, "eventos.jsonl"],
  ]) {
    try {
      process.stderr.write(`--- ${volume}/${arquivo}\n${lerVolume(volume, arquivo)}\n`);
    } catch (falhaLeitura) {
      process.stderr.write(`--- ${volume}: ${falhaLeitura.message}\n`);
    }
  }
  for (const nome of [
    `${projeto}-alloy-1`,
    `${projeto}-loki-1`,
    `${projeto}-grafana-1`,
    `${projeto}-app-1`,
    `${prefixo}-caddy`,
    `${projeto}-nginx-1`,
  ]) {
    try {
      process.stderr.write(`--- logs ${nome}\n${docker("logs", "--tail", "80", nome)}\n`);
    } catch {
      // O contêiner pode não ter sido criado; o diagnóstico continua.
    }
  }
} finally {
  for (const nome of containers.reverse()) {
    spawnSync("docker", ["rm", "-f", nome], { env: envBase, stdio: "ignore" });
  }
  spawnSync("docker", argumentosCompose("down", "-v", "--remove-orphans"), {
    cwd: repo,
    env: { ...envBase, ...ambienteCompose },
    stdio: "ignore",
  });
  spawnSync("docker", ["volume", "rm", "-f", volumeApp], { stdio: "ignore" });
  spawnSync("docker", ["image", "rm", "-f", imagemNginx, imagemApp], { stdio: "ignore" });
  rmSync(pasta, { recursive: true, force: true });
}
process.exitCode = codigo;

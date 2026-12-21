// Confere a validação de leitura dos arquivos versionados de observabilidade.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { conferirLeituraObservabilidade } from "../../scripts/instalador/observabilidade.mjs";

const DIRETORIOS = [];

after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

function criarArvore({ monitores = true } = {}) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-observabilidade-"));
  DIRETORIOS.push(raiz);
  const arquivos = [
    "infra/observabilidade/prometheus/prometheus.yml",
    "infra/observabilidade/prometheus/regras.yml",
    "infra/observabilidade/prometheus/entrypoint.sh",
    "infra/observabilidade/blackbox/blackbox.yml",
    "infra/observabilidade/blackbox/entrypoint.sh",
    "infra/observabilidade/alertmanager/alertmanager.yml",
    "infra/observabilidade/alertmanager/entrypoint.sh",
  ];
  if (!monitores) return { raiz, arquivos: [] };
  for (const relativo of arquivos) {
    const caminho = path.join(raiz, relativo);
    fs.mkdirSync(path.dirname(caminho), { recursive: true, mode: 0o755 });
    fs.writeFileSync(caminho, "# fixture\n", { mode: 0o644 });
    fs.chmodSync(caminho, 0o644);
  }
  for (const relativo of [
    "infra",
    "infra/observabilidade",
    "infra/observabilidade/prometheus",
    "infra/observabilidade/blackbox",
    "infra/observabilidade/alertmanager",
  ]) {
    fs.chmodSync(path.join(raiz, relativo), 0o755);
  }
  return { raiz, arquivos };
}

function ambiente(extras = []) {
  return new Map([["OBSERVABILIDADE_HABILITADA", "true"], ...extras]);
}

it("ignora a conferência quando a observabilidade não está habilitada", () => {
  const { raiz } = criarArvore({ monitores: false });
  assert.deepEqual(
    conferirLeituraObservabilidade({
      appDir: raiz,
      ambiente: new Map([["OBSERVABILIDADE_HABILITADA", "false"]]),
    }),
    [],
  );
  assert.deepEqual(conferirLeituraObservabilidade({ appDir: raiz, ambiente: new Map() }), []);
});

it("aceita arquivos versionados legíveis pelos contêineres", () => {
  const { raiz } = criarArvore();
  assert.deepEqual(conferirLeituraObservabilidade({ appDir: raiz, ambiente: ambiente() }), []);
});

it("recusa arquivo versionado sem leitura para outros", () => {
  const { raiz } = criarArvore();
  const regras = path.join(raiz, "infra/observabilidade/prometheus/regras.yml");
  fs.chmodSync(regras, 0o600);
  const problemas = conferirLeituraObservabilidade({ appDir: raiz, ambiente: ambiente() });
  assert.equal(problemas.length, 1);
  assert.match(problemas[0], /regras\.yml.*modo 600 sem leitura para outros.*0644/);
  fs.chmodSync(regras, 0o644);
  assert.deepEqual(conferirLeituraObservabilidade({ appDir: raiz, ambiente: ambiente() }), []);
});

it("confere os overrides locais do Prometheus e do blackbox", () => {
  const { raiz } = criarArvore();
  const prometheus = path.join(raiz, "config/prometheus.yml");
  const blackbox = path.join(raiz, "config/blackbox");
  fs.mkdirSync(blackbox, { recursive: true, mode: 0o700 });
  fs.chmodSync(blackbox, 0o700);
  fs.writeFileSync(prometheus, "# override\n", { mode: 0o600 });
  fs.chmodSync(prometheus, 0o600);
  fs.writeFileSync(path.join(blackbox, "blackbox.yml"), "# override\n", { mode: 0o600 });
  fs.chmodSync(path.join(blackbox, "blackbox.yml"), 0o600);
  const problemas = conferirLeituraObservabilidade({
    appDir: raiz,
    ambiente: ambiente([
      ["PROMETHEUS_CONFIG", prometheus],
      ["BLACKBOX_CONFIG_DIR", blackbox],
    ]),
  });
  assert.equal(problemas.length, 3);
  assert.match(problemas.join("\n"), /configuração do Prometheus.*prometheus\.yml.*modo 600/);
  assert.match(problemas.join("\n"), /diretório de configuração do blackbox.*modo 700/);
  assert.match(problemas.join("\n"), /blackbox\.yml.*modo 600/);
  fs.chmodSync(prometheus, 0o644);
  fs.chmodSync(blackbox, 0o755);
  fs.chmodSync(path.join(blackbox, "blackbox.yml"), 0o644);
  assert.deepEqual(
    conferirLeituraObservabilidade({
      appDir: raiz,
      ambiente: ambiente([
        ["PROMETHEUS_CONFIG", prometheus],
        ["BLACKBOX_CONFIG_DIR", relative(raiz, blackbox)],
      ]),
    }),
    [],
  );
});

function relative(raiz, caminho) {
  return `./${path.relative(raiz, caminho)}`;
}

it("só exige os arquivos do Alertmanager quando o perfil está ativo", () => {
  const { raiz } = criarArvore();
  const configuracao = path.join(raiz, "infra/observabilidade/alertmanager/alertmanager.yml");
  const entrypoint = path.join(raiz, "infra/observabilidade/alertmanager/entrypoint.sh");
  fs.chmodSync(configuracao, 0o600);
  fs.chmodSync(entrypoint, 0o600);

  assert.deepEqual(conferirLeituraObservabilidade({ appDir: raiz, ambiente: ambiente() }), []);
  assert.deepEqual(
    conferirLeituraObservabilidade({
      appDir: raiz,
      ambiente: ambiente([["COMPOSE_PROFILES", "outro"]]),
    }),
    [],
  );
  for (const perfil of ["alertas", "web,alertas", "*"]) {
    const problemas = conferirLeituraObservabilidade({
      appDir: raiz,
      ambiente: ambiente([["COMPOSE_PROFILES", perfil]]),
    });
    assert.equal(problemas.length, 2, perfil);
    assert.match(problemas[0], /Alertmanager.*alertmanager\.yml.*modo 600/);
    assert.match(problemas[1], /Alertmanager.*entrypoint\.sh.*modo 600/);
  }
});

it("considera COMPOSE_PROFILES do processo quando o ambiente não o declara", () => {
  const { raiz } = criarArvore();
  const configuracao = path.join(raiz, "infra/observabilidade/alertmanager/alertmanager.yml");
  fs.chmodSync(configuracao, 0o600);
  const anterior = process.env.COMPOSE_PROFILES;
  process.env.COMPOSE_PROFILES = "alertas";
  try {
    const problemas = conferirLeituraObservabilidade({ appDir: raiz, ambiente: ambiente() });
    assert.equal(problemas.length, 1);
    assert.match(problemas[0], /Alertmanager.*alertmanager\.yml/);
  } finally {
    if (anterior === undefined) delete process.env.COMPOSE_PROFILES;
    else process.env.COMPOSE_PROFILES = anterior;
  }
});

it("recusa arquivo ausente ou link simbólico no diretório do blackbox", () => {
  const { raiz } = criarArvore();
  const blackbox = path.join(raiz, "config/blackbox");
  fs.mkdirSync(blackbox, { recursive: true, mode: 0o755 });
  fs.chmodSync(blackbox, 0o755);
  fs.symlinkSync("/etc/hosts", path.join(blackbox, "ca.pem"));
  const problemas = conferirLeituraObservabilidade({
    appDir: raiz,
    ambiente: ambiente([["BLACKBOX_CONFIG_DIR", blackbox]]),
  });
  assert.equal(problemas.length, 1);
  assert.match(problemas[0], /link simbólico.*ca\.pem/);
});

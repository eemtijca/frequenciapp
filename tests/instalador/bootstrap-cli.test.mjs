// Exercita a autorização e a custódia do cache de Node sem clientes de rede ou pacotes reais.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const LAUNCHER = fileURLToPath(new URL("../../instalar.sh", import.meta.url));

function cenario(t, preparo = null) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-bootstrap-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const bin = path.join(raiz, "bin");
  const cache = path.join(raiz, "cache");
  const observacao = path.join(raiz, "pacotes");
  const observacaoTar = path.join(raiz, "tar.log");
  const observacaoNode = path.join(raiz, "node.log");
  fs.mkdirSync(bin, { mode: 0o700 });
  const ferramentas = ["dirname", "uname", "grep", "ldd", "id", "mkdir", "stat"];
  if (preparo) {
    ferramentas.push("mktemp", "mv", "rm", "chmod", "gzip", "flock");
  }
  for (const nome of ferramentas) {
    fs.symlinkSync(`/usr/bin/${nome}`, path.join(bin, nome));
  }
  fs.writeFileSync(
    path.join(bin, "apt-get"),
    '#!/bin/sh\nprintf "%s\\n" "$1" >> "$OBSERVACAO"\nexit 71\n',
    { mode: 0o700 },
  );
  if (preparo) {
    fs.writeFileSync(
      path.join(bin, "curl"),
      '#!/bin/sh\ndestino=""\nwhile [ $# -gt 0 ]; do\n' +
        '  if [ "$1" = "-o" ]; then destino="${2:-}"; shift 2; else shift; fi\n' +
        'done\n[ -n "$destino" ] && /usr/bin/cp "$ARTEFATO_NODE" "$destino"\n',
      { mode: 0o700 },
    );
    fs.writeFileSync(
      path.join(bin, "sha256sum"),
      '#!/bin/sh\nif [ -n "${SHA_FALSO:-}" ]; then\n' +
        '  printf "%s  %s\\n" "$SHA_FALSO" "${1:-}"\nelse\n exec /usr/bin/sha256sum "$@"\nfi\n',
      { mode: 0o700 },
    );
    fs.writeFileSync(
      path.join(bin, "tar"),
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$OBSERVACAO_TAR"\nexec /usr/bin/tar "$@"\n',
      { mode: 0o700 },
    );
  }
  const invocar = (args, variaveis = {}) => {
    const resultado = spawnSync("/bin/bash", [LAUNCHER, ...args], {
      cwd: raiz,
      env: {
        PATH: bin,
        HOME: raiz,
        TMPDIR: raiz,
        INSTALADOR_NODE_DIR: cache,
        INSTALADOR_PERMITIR_BOOTSTRAP: "1",
        OBSERVACAO: observacao,
        OBSERVACAO_TAR: observacaoTar,
        OBSERVACAO_NODE: observacaoNode,
        ...(preparo ? { ARTEFATO_NODE: preparo.artefato, SHA_FALSO: preparo.sha } : {}),
        ...variaveis,
      },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.ifError(resultado.error);
    return resultado;
  };
  return { bin, cache, observacao, observacaoTar, observacaoNode, invocar, raiz };
}

function plataformaNode() {
  if (process.arch === "arm64") {
    if (fs.existsSync("/lib/ld-musl-aarch64.so.1")) {
      throw new Error("O bootstrap musl arm64 não publica artefato oficial.");
    }
    return {
      nome: "linux-arm64",
      sha: "261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8",
    };
  }
  if (fs.existsSync("/lib/ld-musl-x86_64.so.1")) {
    return {
      nome: "linux-x64-musl",
      sha: "5499b663f62c72093715da98f4aea6f83427ad8bab9cf9c75f0924e0e456ce14",
    };
  }
  return {
    nome: "linux-x64",
    sha: "061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2",
  };
}

function artefatoNode(t, plataforma) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-node-artefato-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const topo = path.join(raiz, `node-v24.22.3-${plataforma}`);
  const bin = path.join(topo, "bin");
  fs.mkdirSync(bin, { recursive: true, mode: 0o755 });
  fs.writeFileSync(
    path.join(bin, "node"),
    '#!/bin/sh\nif [ "${1:-}" = "-p" ]; then printf "24.22.3\\n"; exit 0; fi\n' +
      'printf "exec:%s\\n" "$*" >> "$OBSERVACAO_NODE"\nexit 0\n',
    { mode: 0o755 },
  );
  const artefato = path.join(raiz, "node.tar.gz");
  const empacotado = spawnSync(
    "/usr/bin/tar",
    ["--owner=1234", "--group=1234", "-czf", artefato, "-C", raiz, `node-v24.22.3-${plataforma}`],
    { encoding: "utf8" },
  );
  assert.ifError(empacotado.error);
  assert.equal(empacotado.status, 0, empacotado.stderr);
  return artefato;
}

for (const args of [
  ["aplicar", "--sim", "--simular"],
  ["--aplicar", "--yes", "--dry-run"],
  ["aplicar", "--help"],
  ["-h"],
  ["aplicar", "--versao"],
  ["aplicar", "--sim", "--modo-teste"],
  ["aplicar", "--sim", "--estagio-cron=par-ativo"],
  ["aplicar", "--sim", "--config", "inexistente.json"],
  ["aplicar", "--sim", "--config", "/etc/hostname"],
  ["aplicar", "--sim", "--opcao-desconhecida"],
  ["aplicar", "--sim", "--somente-config"],
  ["aplicar", "--sim", "--autoteste"],
  ["executor", "--sim", "--habilitar-atualizacoes", "--desabilitar-atualizacoes"],
  ["manutencao", "--sim", "--desabilitar-atualizacoes", "--habilitar-atualizacoes"],
  ["--autoteste"],
  ["canal", "definir", "release", "--planejar"],
  ["canal", "definir", "release", "--sim"],
  ["canal", "definir", "release", "--tag", "v1.0.0", "--aplicar", "--sim"],
  ["atualizar", "--sim"],
  ["restaurar", "--sim"],
  ["restaurar", "--do-remoto", "--sim"],
  ["aplicar"],
  ["executor", "--aplicar", "--sim"],
  ["executor", "--simular"],
  ["manutencao", "--simular"],
]) {
  it(`não prepara Node por efeito de ${args.join(" ")}`, (t) => {
    const { cache, observacao, invocar } = cenario(t);
    const resultado = invocar(args);
    assert.equal(fs.existsSync(observacao), false, "o observador de pacotes não deve ser chamado");
    assert.equal(fs.existsSync(cache), false);
    assert.equal(resultado.status, 4, resultado.stderr);
    assert.match(resultado.stderr, /Node\.js 24 não encontrado/);
  });
}

it("prepara uma vez e reutiliza o cache custodiado com TMPDIR absoluto ou relativo", (t) => {
  const plataforma = plataformaNode();
  for (const [comando, ambiente] of [
    ["executor", {}],
    ["manutencao", { TMPDIR: "." }],
  ]) {
    const artefato = artefatoNode(t, plataforma.nome);
    const { cache, observacaoTar, observacaoNode, invocar } = cenario(t, {
      artefato,
      sha: plataforma.sha,
    });
    const args = [comando, "--sim", "--json"];
    const primeiro = invocar(args, ambiente);
    assert.equal(primeiro.status, 0, primeiro.stderr);
    assert.equal(fs.existsSync(cache), true);
    assert.equal(fs.statSync(cache).mode & 0o777, 0o700);
    const privado = path.join(cache, `v24.22.3-${plataforma.nome}`);
    assert.equal(fs.statSync(privado).uid, process.getuid());
    assert.equal(fs.statSync(privado).mode & 0o022, 0);
    assert.match(fs.readFileSync(observacaoTar, "utf8"), /--no-same-owner/);
    assert.match(
      fs.readFileSync(observacaoNode, "utf8"),
      new RegExp(`exec:.*scripts/instalador/cli\\.mjs ${comando} --sim --json`),
    );
    const segundo = invocar(args, { ...ambiente, INSTALADOR_PERMITIR_BOOTSTRAP: "0" });
    assert.equal(segundo.status, 0, segundo.stderr);
    assert.equal(fs.readFileSync(observacaoTar, "utf8").trim().split("\n").length, 1);
    assert.equal(fs.readFileSync(observacaoNode, "utf8").trim().split("\n").length, 2);
  }
});

it("não publica o runtime quando o SHA-256 do artefato diverge", (t) => {
  const plataforma = plataformaNode();
  const artefato = artefatoNode(t, plataforma.nome);
  const { cache, observacaoTar, invocar } = cenario(t, { artefato, sha: plataforma.sha });
  const resultado = invocar(["executor", "--sim"], { SHA_FALSO: "0".repeat(64) });
  assert.equal(resultado.status, 7, resultado.stderr);
  assert.match(resultado.stderr, /SHA-256 do Node\.js/);
  assert.equal(fs.existsSync(cache), false);
  assert.equal(fs.existsSync(observacaoTar), false);
});

it("recusa cache sob ancestral com link antes de publicar o runtime", (t) => {
  const plataforma = plataformaNode();
  const artefato = artefatoNode(t, plataforma.nome);
  const { raiz, observacaoNode, invocar } = cenario(t, { artefato, sha: plataforma.sha });
  const real = path.join(raiz, "real");
  const alias = path.join(raiz, "alias");
  fs.mkdirSync(real, { mode: 0o700 });
  fs.symlinkSync(real, alias);
  const resultado = invocar(["executor", "--sim"], {
    INSTALADOR_NODE_DIR: path.join(alias, "cache"),
  });
  assert.equal(resultado.status, 7, resultado.stderr);
  assert.match(resultado.stderr, /caminho do cache do Node.*custódia/);
  assert.equal(fs.existsSync(path.join(real, "cache")), false);
  assert.equal(fs.existsSync(observacaoNode), false);
});

it("confere a custódia do cache antes de sondar o Node privado", (t) => {
  const { cache, observacao, invocar } = cenario(t);
  const plataforma =
    process.arch === "arm64"
      ? "linux-arm64"
      : fs.existsSync("/lib/ld-musl-x86_64.so.1")
        ? "linux-x64-musl"
        : "linux-x64";
  const bin = path.join(cache, `v24.22.3-${plataforma}`, "bin");
  const node = path.join(bin, "node");
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    node,
    '#!/bin/sh\nif [ "${1:-}" = "-p" ]; then printf "24.22.3\\n"; else printf "sondagem\\n" > "$OBSERVACAO"; fi\n',
    { mode: 0o700 },
  );

  fs.chmodSync(bin, 0o770);
  const recusado = invocar(["--ajuda"]);
  assert.match(recusado.stderr, /Node em cache não está sob custódia/);
  assert.equal(recusado.status, 7);
  assert.equal(fs.existsSync(observacao), false);
  assert.equal(fs.statSync(bin).mode & 0o777, 0o770);

  fs.chmodSync(bin, 0o700);
  const aceito = invocar(["--ajuda"]);
  assert.equal(aceito.status, 0, aceito.stderr);
  assert.equal(fs.readFileSync(observacao, "utf8"), "sondagem\n");
});

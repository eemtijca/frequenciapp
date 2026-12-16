// Confere que a reaplicação não transfere a custódia da manutenção pela trava legada.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { caminhosOperacao } from "../../scripts/instalador/passos/contexto.mjs";
import { executar } from "../../scripts/instalador/passos/diretorios.mjs";

function preparar(t, caminhoRelativo, extras = {}) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "diretorios-instalador-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const ops = path.join(raiz, "etc/frequenciapp/ops.env");
  let trava;
  if (caminhoRelativo) {
    trava = path.join(raiz, caminhoRelativo);
    fs.mkdirSync(path.dirname(ops), { recursive: true });
    fs.writeFileSync(ops, `SERVIDOR_LOCK_DIR=${trava}\n`, { mode: 0o600 });
  }
  if (extras.ops !== undefined) {
    fs.mkdirSync(path.dirname(ops), { recursive: true });
    fs.writeFileSync(ops, extras.ops(raiz), { mode: 0o600 });
  }
  if (extras.app !== undefined) {
    const app = path.join(raiz, "etc/frequenciapp/app.env");
    fs.mkdirSync(path.dirname(app), { recursive: true });
    fs.writeFileSync(app, extras.app(raiz), { mode: 0o600 });
  }
  const chamadas = [];
  const ctx = {
    raiz,
    caminhos: caminhosOperacao(raiz),
    uid: 0,
    usuarioServico: "frequenciapp",
    modoTeste: false,
    executar(comando, args) {
      chamadas.push([comando, args]);
      if (comando === "id") return { status: 0, stdout: `${process.getuid()}\n` };
      assert.equal(comando, "chown");
      return { status: 0 };
    },
  };
  return { raiz, trava: trava ?? ctx.caminhos.lockDir, ctx, chamadas };
}

for (const [trava, protegido] of [
  ["opt/frequenciapp-executor", "opt/frequenciapp-executor"],
  ["var/lib", "var/lib/frequenciapp-manutencao"],
]) {
  test(`recusa ${trava} como trava das rotinas sem alterar a custódia`, (t) => {
    const f = preparar(t, trava);
    const alvo = path.join(f.raiz, protegido);
    fs.mkdirSync(alvo, { recursive: true, mode: 0o755 });
    fs.chmodSync(alvo, 0o755);
    const antes = fs.statSync(alvo);
    assert.throws(() => executar(f.ctx), /trava.*custódia/i);
    assert.deepEqual(f.chamadas, []);
    assert.equal(fs.statSync(alvo).ino, antes.ino);
    assert.equal(fs.statSync(alvo).mode, antes.mode);
    assert.equal(fs.existsSync(f.ctx.caminhos.logDir), false);
  });
}

test("preserva a trava legada já provisionada sem ajustar recursivamente a posse", (t) => {
  const f = preparar(t, "dados/travas-das-rotinas");
  fs.mkdirSync(f.trava, { recursive: true, mode: 0o700 });
  const arquivo = path.join(f.trava, "operacoes-sintetico.lock");
  fs.writeFileSync(arquivo, "recibo sintético\n", { mode: 0o600 });
  const antes = fs.statSync(arquivo);
  assert.equal(executar(f.ctx).estado, "concluida");
  assert.equal(
    f.chamadas.some(([comando, args]) => comando === "chown" && args.includes(f.trava)),
    false,
  );
  assert.equal(fs.statSync(arquivo).ino, antes.ino);
  assert.equal(fs.statSync(arquivo).mode, antes.mode);
  assert.equal(fs.readFileSync(arquivo, "utf8"), "recibo sintético\n");
});

test("não adota diretório de travas personalizado só porque foi declarado no ambiente", (t) => {
  const f = preparar(t, "dados/trava-por-preparar");
  assert.throws(() => executar(f.ctx), /trava.*previamente/);
  assert.equal(fs.existsSync(f.trava), false);
  assert.deepEqual(f.chamadas, []);
});

test("recusa modo incompatível da trava legada sem ajustar metadados", (t) => {
  const f = preparar(t, "dados/travas-das-rotinas");
  fs.mkdirSync(f.trava, { recursive: true, mode: 0o700 });
  fs.chmodSync(f.trava, 0o750);
  const antes = fs.statSync(f.trava);
  assert.throws(() => executar(f.ctx), /trava.*0700/);
  assert.deepEqual(f.chamadas, []);
  assert.equal(fs.statSync(f.trava).mode, antes.mode);
  assert.equal(fs.statSync(f.trava).ino, antes.ino);
});

test("recusa dono incompatível da trava legada sem ajustar metadados", (t) => {
  const f = preparar(t, "dados/travas-das-rotinas");
  fs.mkdirSync(f.trava, { recursive: true, mode: 0o700 });
  const antes = fs.statSync(f.trava);
  const executarOriginal = f.ctx.executar;
  f.ctx.executar = (comando, argumentos, opcoes) => {
    if (comando === "id") {
      f.chamadas.push([comando, argumentos]);
      return { status: 0, stdout: `${antes.uid + 1}\n`, stderr: "" };
    }
    return executarOriginal(comando, argumentos, opcoes);
  };
  assert.throws(() => executar(f.ctx), /trava.*pertencer/);
  assert.deepEqual(f.chamadas, [["id", ["-u", "--", "frequenciapp"]]]);
  assert.equal(fs.statSync(f.trava).mode, antes.mode);
  assert.equal(fs.statSync(f.trava).ino, antes.ino);
});

test("recusa trava sobre BACKUP_BANCO_DIR efetivo fora dos padrões", (t) => {
  const f = preparar(t, "dados/travas-das-rotinas ", {
    ops: (raiz) =>
      `SERVIDOR_LOCK_DIR='${raiz}/dados/travas-das-rotinas '\n` +
      `BACKUP_BANCO_DIR='${raiz}/dados/travas-das-rotinas '\n`,
  });
  fs.mkdirSync(f.trava, { recursive: true, mode: 0o700 });
  const antes = fs.statSync(f.trava);
  assert.throws(() => executar(f.ctx), /trava.*custódia/);
  assert.deepEqual(f.chamadas, []);
  assert.equal(fs.statSync(f.trava).mode, antes.mode);
  assert.equal(fs.statSync(f.trava).ino, antes.ino);
});

test("recusa trava sobre o backup derivado de BACKUP_DIR sem BACKUP_BANCO_DIR", (t) => {
  const f = preparar(t, "dados /banco", {
    ops: (raiz) => `SERVIDOR_LOCK_DIR='${raiz}/dados /banco'\n`,
    app: (raiz) => `BACKUP_DIR='${raiz}/dados '\n`,
  });
  fs.mkdirSync(f.trava, { recursive: true, mode: 0o700 });
  const antes = fs.statSync(f.trava);
  assert.throws(() => executar(f.ctx), /trava.*custódia/);
  assert.deepEqual(f.chamadas, []);
  assert.equal(fs.statSync(f.trava).mode, antes.mode);
  assert.equal(fs.statSync(f.trava).ino, antes.ino);
});

test("recusa BACKUP_DIR com componente .. antes de ajustar as áreas protegidas", (t) => {
  const f = preparar(t, "dados/rotinas", {
    app: (raiz) => `BACKUP_DIR=${raiz}/dados/../copias\n`,
  });
  fs.mkdirSync(f.trava, { recursive: true, mode: 0o700 });
  assert.throws(() => executar(f.ctx), /BACKUP_DIR.*componente/);
  assert.deepEqual(f.chamadas, []);
  assert.equal(fs.existsSync(f.ctx.caminhos.logDir), false);
});

test("recusa trava sobre área personalizada do par ativo antes de ajustar metadados", (t) => {
  const f = preparar(t, "dados/travas-das-rotinas");
  const par = path.join(f.raiz, "opt/frequenciapp-executor/atual");
  fs.mkdirSync(par, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(par, "manutencao.json"),
    `${JSON.stringify({
      diretorioBackup: f.trava,
      diretorioEstado: path.join(f.raiz, "estado-par"),
    })}\n`,
    { mode: 0o600 },
  );
  fs.mkdirSync(f.trava, { recursive: true, mode: 0o700 });
  const antes = fs.statSync(f.trava);
  assert.throws(() => executar(f.ctx), /trava.*custódia/);
  assert.deepEqual(f.chamadas, []);
  assert.equal(fs.statSync(f.trava).mode, antes.mode);
  assert.equal(fs.statSync(f.trava).ino, antes.ino);
});

test("recusa sobreposição com a trava Go personalizada fora de diretorioEstado", (t) => {
  const f = preparar(t, "dados/go-externo");
  const par = path.join(f.raiz, "opt/frequenciapp-executor/atual");
  fs.mkdirSync(par, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(par, "manutencao.json"),
    `${JSON.stringify({
      diretorioBackup: path.join(f.raiz, "backup-par"),
      diretorioEstado: path.join(f.raiz, "estado-par"),
      caminhoTrava: path.join(f.trava, "manutencao.lock"),
    })}\n`,
    { mode: 0o600 },
  );
  fs.mkdirSync(f.trava, { recursive: true, mode: 0o700 });
  const antes = fs.statSync(f.trava);
  assert.throws(() => executar(f.ctx), /trava.*custódia/);
  assert.deepEqual(f.chamadas, []);
  assert.equal(fs.statSync(f.trava).mode, antes.mode);
  assert.equal(fs.statSync(f.trava).ino, antes.ino);
});

test("preserva trava Go personalizada separada da trava legada", (t) => {
  const f = preparar(t, "dados/travas-das-rotinas");
  const par = path.join(f.raiz, "opt/frequenciapp-executor/atual");
  const goDir = path.join(f.raiz, "dados/go-externo");
  fs.mkdirSync(par, { recursive: true, mode: 0o700 });
  fs.mkdirSync(goDir, { recursive: true, mode: 0o700 });
  const goLock = path.join(goDir, "manutencao.lock");
  fs.writeFileSync(goLock, "trava sintética\n", { mode: 0o600 });
  fs.writeFileSync(
    path.join(par, "manutencao.json"),
    `${JSON.stringify({
      diretorioBackup: path.join(f.raiz, "backup-par"),
      diretorioEstado: path.join(f.raiz, "estado-par"),
      caminhoTrava: goLock,
    })}\n`,
    { mode: 0o600 },
  );
  fs.mkdirSync(f.trava, { recursive: true, mode: 0o700 });
  const antes = fs.statSync(goLock);
  assert.equal(executar(f.ctx).estado, "concluida");
  assert.equal(fs.statSync(goLock).mode, antes.mode);
  assert.equal(fs.statSync(goLock).ino, antes.ino);
});

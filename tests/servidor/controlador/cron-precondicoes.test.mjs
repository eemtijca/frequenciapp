// Exercita as pré-condições do cron Go com executor injetado em código.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { verificarPrecondicoesBackupGo } from "../../../scripts/servidor/controlador/cron.mjs";

function preparar(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "cron-precondicoes-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const estado = path.join(raiz, "estado");
  fs.mkdirSync(estado, { mode: 0o700 });
  const binario = path.join(raiz, "binario-go");
  fs.writeFileSync(binario, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(
    path.join(estado, "formato-backup.json"),
    `${JSON.stringify({ versao: 1, formato: "go", binario })}\n`,
    { mode: 0o600 },
  );
  const notificador = path.join(raiz, "notificar-falha");
  fs.writeFileSync(notificador, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return { p: { estado }, e: { BACKUP_HABILITADO: "true" }, notificador };
}

function executor(caso = {}) {
  return (argumentos) => {
    const ok = (stdout) => ({ status: 0, stdout, stderr: "", error: undefined });
    if (argumentos[0] === "show-environment") {
      return caso.sondaFalha
        ? { status: 1, stdout: "", stderr: "Failed to connect to bus", error: undefined }
        : ok("");
    }
    if (argumentos[0] === "show") {
      const nome = argumentos[1];
      if (argumentos.includes("--property=LoadState,FragmentPath")) {
        return ok(
          `${caso.carga ?? "loaded"}\n${caso.fragmento ?? "/etc/systemd/system/frequenciapp-falha@.service"}\n`,
        );
      }
      if (argumentos.includes("--property=LoadState,ActiveState")) {
        const timer = caso.timers?.[nome] ?? { carga: "loaded", atividade: "inactive" };
        return ok(`${timer.carga}\n${timer.atividade}\n`);
      }
      return ok(
        `${nome.includes("entrada") && caso.entradaNaoCarregada ? "not-found" : "loaded"}\n`,
      );
    }
    if (argumentos[0] === "is-enabled") {
      const texto = caso.habilitados?.[argumentos[1]] ?? "disabled";
      return texto === "disabled"
        ? { status: 1, stdout: "disabled\n", stderr: "", error: undefined }
        : ok(`${texto}\n`);
    }
    return ok("");
  };
}

test("aceita pré-condições completas, inclusive timer estático inativo", (t) => {
  const { p, e, notificador } = preparar(t);
  verificarPrecondicoesBackupGo(p, e, {
    executar: executor({
      timers: {
        "frequenciapp-backup-banco.timer": { carga: "not-found", atividade: "inactive" },
        "frequenciapp-manutencao-backup.timer": { carga: "loaded", atividade: "inactive" },
      },
      habilitados: { "frequenciapp-manutencao-backup.timer": "static" },
    }),
    notificadorCaminho: notificador,
  });
});

test("recusa sonda, unidade não carregada, fragmento divergente e notificador ausente", (t) => {
  const { p, e, notificador } = preparar(t);
  const base = { executar: executor(), notificadorCaminho: notificador };
  assert.throws(
    () =>
      verificarPrecondicoesBackupGo(p, e, {
        ...base,
        executar: executor({ sondaFalha: true }),
      }),
    /nada foi gravado/,
  );
  assert.throws(
    () =>
      verificarPrecondicoesBackupGo(p, e, {
        ...base,
        executar: executor({ entradaNaoCarregada: true }),
      }),
    /não está carregada/,
  );
  assert.throws(
    () =>
      verificarPrecondicoesBackupGo(p, e, {
        ...base,
        executar: executor({ fragmento: "/etc/systemd/system/outro@.service" }),
      }),
    /instância do notificador/,
  );
  assert.throws(
    () =>
      verificarPrecondicoesBackupGo(p, e, {
        ...base,
        notificadorCaminho: `${notificador}-ausente`,
      }),
    /notificador não está provisionado/,
  );
});

test("recusa timer ativo ou habilitado, aceita estático parado", (t) => {
  const { p, e, notificador } = preparar(t);
  const deps = (caso) => ({ executar: executor(caso), notificadorCaminho: notificador });
  assert.throws(
    () =>
      verificarPrecondicoesBackupGo(
        p,
        e,
        deps({
          timers: {
            "frequenciapp-backup-banco.timer": { carga: "loaded", atividade: "active" },
          },
        }),
      ),
    /continua ativo/,
  );
  assert.throws(
    () =>
      verificarPrecondicoesBackupGo(
        p,
        e,
        deps({
          habilitados: { "frequenciapp-backup-banco.timer": "enabled" },
        }),
      ),
    /continua habilitado/,
  );
  verificarPrecondicoesBackupGo(
    p,
    e,
    deps({
      habilitados: { "frequenciapp-backup-banco.timer": "static" },
    }),
  );
});

test("formato legado ou backup desabilitado não consulta o systemd", (t) => {
  const { p, e, notificador } = preparar(t);
  const falhar = () => {
    throw new Error("não deveria consultar o systemd");
  };
  verificarPrecondicoesBackupGo(
    p,
    { BACKUP_HABILITADO: "false" },
    { executar: falhar, notificadorCaminho: notificador },
  );
  fs.writeFileSync(
    path.join(p.estado, "formato-backup.json"),
    `${JSON.stringify({ versao: 1, formato: "legado" })}\n`,
    { mode: 0o600 },
  );
  verificarPrecondicoesBackupGo(p, e, { executar: falhar, notificadorCaminho: notificador });
});

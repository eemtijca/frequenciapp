// Exercita as pré-condições do cron Go com executor injetado em código.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  gerarRotinas,
  verificarBackupDoCron,
} from "../../../scripts/servidor/controlador/cron.mjs";

const cronGo =
  "30 2 * * * root /usr/bin/systemctl start --wait frequenciapp-manutencao-backup-entrada.service >>/logs/backup.log 2>&1\n";
const cronLegado = "30 2 * * * root /controlador/executar backup-banco >>/logs/backup.log 2>&1\n";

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
  return { p: { estado, prefixo: "/controlador" }, notificador };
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

test("o cron do controlador conserva horários válidos e não publica horários fora da faixa", (t) => {
  const { p } = preparar(t);
  fs.unlinkSync(path.join(p.estado, "formato-backup.json"));
  const ambiente = {
    TZ_APP: "Etc/UTC",
    CRON_FUSO_SISTEMA: "Etc/UTC",
    BACKUP_PLANILHAS_HABILITADO: "false",
  };
  assert.throws(
    () => gerarRotinas(p, { ...ambiente, BACKUP_HORARIO: "61 2 * * *" }),
    /Horário cron inválido.*BACKUP_HORARIO/,
  );
  assert.match(
    gerarRotinas(p, { ...ambiente, BACKUP_HORARIO: "17 2 * * 1-5" }).cron,
    /^17 2 \* \* 1-5 root \/controlador\/executar backup-banco\b/m,
  );
});

test("reconhece o produtor Go em horários renderizados com nomes de mês e dia", (t) => {
  const { p, notificador } = preparar(t);
  const e = {
    TZ_APP: "Etc/UTC",
    CRON_FUSO_SISTEMA: "Etc/UTC",
    BACKUP_HORARIO: "30 2 * OCT MON-FRI",
  };
  const { cron } = gerarRotinas(p, e);
  assert.match(cron, /^30 2 \* OCT MON-FRI root /m);
  assert.throws(
    () =>
      verificarBackupDoCron(p, cron, {
        executar: executor({ sondaFalha: true }),
        notificadorCaminho: notificador,
      }),
    /systemd efetivo não está acessível/,
  );
  assert.doesNotThrow(() =>
    verificarBackupDoCron(p, cron, { executar: executor(), notificadorCaminho: notificador }),
  );
});

test("aceita pré-condições completas, inclusive timer estático inativo", (t) => {
  const { p, notificador } = preparar(t);
  verificarBackupDoCron(p, cronGo, {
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
  const { p, notificador } = preparar(t);
  const base = { executar: executor(), notificadorCaminho: notificador };
  assert.throws(
    () =>
      verificarBackupDoCron(p, cronGo, {
        ...base,
        executar: executor({ sondaFalha: true }),
      }),
    /nada foi gravado/,
  );
  assert.throws(
    () =>
      verificarBackupDoCron(p, cronGo, {
        ...base,
        executar: executor({ entradaNaoCarregada: true }),
      }),
    /não está carregada/,
  );
  assert.throws(
    () =>
      verificarBackupDoCron(p, cronGo, {
        ...base,
        executar: executor({ fragmento: "/etc/systemd/system/outro@.service" }),
      }),
    /instância do notificador/,
  );
  assert.throws(
    () =>
      verificarBackupDoCron(p, cronGo, {
        ...base,
        notificadorCaminho: `${notificador}-ausente`,
      }),
    /notificador não está provisionado/,
  );
});

test("recusa timer ativo ou habilitado, aceita estático parado", (t) => {
  const { p, notificador } = preparar(t);
  const deps = (caso) => ({ executar: executor(caso), notificadorCaminho: notificador });
  assert.throws(
    () =>
      verificarBackupDoCron(
        p,
        cronGo,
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
      verificarBackupDoCron(
        p,
        cronGo,
        deps({
          habilitados: { "frequenciapp-backup-banco.timer": "enabled" },
        }),
      ),
    /continua habilitado/,
  );
  verificarBackupDoCron(
    p,
    cronGo,
    deps({
      habilitados: { "frequenciapp-backup-banco.timer": "static" },
    }),
  );
});

test("cron legado compatível ou sem backup não consulta o systemd", (t) => {
  const { p, notificador } = preparar(t);
  const falhar = () => {
    throw new Error("não deveria consultar o systemd");
  };
  const deps = { executar: falhar, notificadorCaminho: notificador };
  verificarBackupDoCron(
    p,
    `# ${cronGo}0 3 * * * root /controlador/executar backup-planilhas\n`,
    deps,
  );
  fs.writeFileSync(
    path.join(p.estado, "formato-backup.json"),
    `${JSON.stringify({ versao: 1, formato: "legado" })}\n`,
    { mode: 0o600 },
  );
  verificarBackupDoCron(p, cronLegado, deps);
});

test("recusa linhas de backup concorrentes antes da sonda", (t) => {
  const { p } = preparar(t);
  assert.throws(
    () =>
      verificarBackupDoCron(p, cronGo + cronLegado, {
        executar: () => assert.fail("sonda indevida"),
      }),
    /incompatível com o formato vigente/,
  );
});

// Guarda o contrato declarativo do chart; a renderização Helm é validada em tests/kubernetes.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const ler = (arquivo: string) => readFileSync(arquivo, "utf8");

it("mantém o backup das planilhas e retira o backup legado do banco", () => {
  const cron = ler("infra/kubernetes/frequenciapp/templates/cronjob-backup-planilhas.yaml");
  const values = ler("infra/kubernetes/frequenciapp/values.yaml");

  expect(cron).toContain("backup.spreadsheets");
  expect(cron).toContain('command: ["bash", "backup-planilhas/interno.sh"]');
  expect(values).not.toContain("backupGate:");
  expect(values).not.toContain("database:");
  expect(values).not.toContain("retentionMinimum");
  expect(values).not.toContain("remoteRetention");
  expect(values).toContain("spreadsheets:");
});

it("renderiza agenda independente, timeout próprio e fuso nos CronJobs", () => {
  const agenda = ler("infra/kubernetes/frequenciapp/templates/cronjob-agenda.yaml");
  expect(agenda).toContain("agenda.timeoutSeconds");
  expect(agenda).toContain('fail "agenda.timeoutSeconds deve ser um inteiro entre 1 e 2147483"');
  expect(agenda).toContain("AGENDA_NOTIFICACOES");
  expect(agenda).toContain("AGENDA_PLANILHAS");
  expect(agenda).toContain("AGENDA_INDICADORES");
  expect(agenda).toContain("frequenciapp.appUrl");
  expect(agenda).toContain("frequenciapp.timeZone");

  const values = ler("infra/kubernetes/frequenciapp/values.yaml");
  expect(values).toContain("notifications: true");
  expect(values).toContain("spreadsheets: true");
  expect(values).toContain("indicators: true");
  expect(values).toContain("timeoutSeconds: 300");
});

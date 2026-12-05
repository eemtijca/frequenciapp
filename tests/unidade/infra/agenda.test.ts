// Confere o contrato da agenda da imagem com os consumidores.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("propaga seletores, URL e timeout aos consumidores de Compose, Helm e Actions", () => {
  const ler = (arquivo: string) => readFileSync(arquivo, "utf8");
  for (const nome of ["AGENDA_NOTIFICACOES", "AGENDA_PLANILHAS", "AGENDA_INDICADORES"]) {
    expect(ler("scripts/servidor/agenda.sh")).toContain(`-e "${nome}=`);
    expect(ler("compose.yml")).toContain(`${nome}:`);
    expect(ler("compose.ci.yml")).toContain(`${nome}:`);
    expect(ler("infra/kubernetes/frequenciapp/templates/cronjob-agenda.yaml")).toContain(
      `"${nome}"`,
    );
  }
  for (const nome of ["AGENDA_URL", "AGENDA_TIMEOUT"]) {
    expect(ler("scripts/servidor/agenda.sh")).toContain(`-e "${nome}=`);
    expect(ler("compose.yml")).toContain(`${nome}:`);
    expect(ler("compose.ci.yml")).toContain(`${nome}:`);
    expect(ler(".env.example")).toContain(`${nome}=`);
    expect(ler("infra/servidor/servidor.env.example")).toContain(`${nome}=`);
    expect(ler("infra/kubernetes/frequenciapp/templates/cronjob-agenda.yaml")).toContain(
      `name: ${nome}`,
    );
  }
  expect(ler(".github/workflows/notificacoes.yml")).toContain("vars.NOTIFICACOES_APP_URL");
  expect(ler(".github/workflows/notificacoes.yml")).toContain("vars.AGENDA_NOTIFICACOES");
  const fila = ler(".github/workflows/fila-planilha.yml");
  expect(fila).toContain("vars.AGENDA_PLANILHAS");
  expect(fila).toContain("vars.FILA_APP_URL");
  expect(fila).toContain(
    "always() && steps.configuracao.outputs.pronta == 'true' && env.AGENDA_INDICADORES == 'true'",
  );
});

it("Compose e Helm preservam a entrada histórica que a imagem testa na compilação", () => {
  const ler = (arquivo: string) => readFileSync(arquivo, "utf8");
  const entrada = "scripts/servidor/agenda.mjs";
  const comando = `node ${entrada}`;
  expect(ler("Dockerfile")).toContain(comando);
  expect(ler("Dockerfile")).toContain("./bin/frequenciapp-agenda");
  expect(ler(".dockerignore").split("\n")).not.toContain(entrada);
  expect(ler("scripts/servidor/agenda.sh")).toContain(comando);
  expect(ler("infra/kubernetes/frequenciapp/templates/cronjob-agenda.yaml")).toContain(
    `command: ["node", "${entrada}"]`,
  );
});

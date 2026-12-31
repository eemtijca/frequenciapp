// Da permissão em Mais à publicação da proposta da coordenação, com duas turmas sintéticas.
import { expect, test, type Page } from "@playwright/test";
import { abrirConfiguracoesDaGestao } from "../../helpers/categorias-configuracoes";
import { comBanco } from "../helpers/banco";
import { salvarConfiguracoes } from "../helpers/configuracoes";
import { abrirFolhaMais, abrirNavegacao, aguardarHidratacao, trocarVisao } from "../helpers/pagina";
import type { RascunhoSemanal } from "../../../src/domain/gerador-horarios/plano";

const nome = "E2E Gerador";
const docente = "E2E Docente";
const rota = "/api/gerador-horarios";
let liberacao = false;

async function limpar() {
  await comBanco(async (banco) => {
    await banco.query(
      "delete from planejamentos_semanais where plano #>> '{professores,0,nome}' = $1",
      [docente],
    );
    await banco.query(
      "delete from turmas where serie_id in (select id from series where nome = $1)",
      [nome],
    );
    await banco.query("delete from series where nome = $1", [nome]);
  });
}

test.beforeEach(async ({ page }) => {
  await limpar();
  const configuracao = await page.request.get("/api/configuracoes");
  liberacao = (await configuracao.json()).configuracoes.geradorParaCoordenacao;
  expect(
    (
      await page.request.patch("/api/configuracoes", { data: { geradorParaCoordenacao: false } })
    ).ok(),
  ).toBeTruthy();
  const resposta = await page.request.post("/api/series", { data: { nome, ordem: 938 } });
  expect(resposta.status()).toBe(201);
  const serieId = (await resposta.json()).serie.id;
  for (const letra of ["A", "B"]) {
    expect(
      (await page.request.post("/api/turmas", { data: { serieId, nome: letra } })).status(),
    ).toBe(201);
  }
});

test.afterEach(async ({ page }) => {
  await limpar();
  await page.request.patch("/api/configuracoes", { data: { geradorParaCoordenacao: liberacao } });
});

async function abrir(page: Page) {
  await page.goto("/");
  await aguardarHidratacao(page);
  await irAoGerador(page);
}

async function irAoGerador(page: Page) {
  const barra = page.getByRole("navigation", { name: "Navegação principal", exact: true });
  if (await barra.isVisible()) {
    const folha = await abrirFolhaMais(page);
    // A folha já está aberta enquanto as seções ainda entram em sequência.
    const grupo = folha.getByRole("region", { name: "Acadêmico", exact: true });
    await expect(grupo).toHaveCSS("opacity", "1");
    await grupo.getByRole("button", { name: "Gerador de horários", exact: true }).click();
    await expect(folha).toBeHidden();
    await expect(page.locator("main").first()).toHaveAttribute("data-visao", "gerador-horarios");
  } else {
    await trocarVisao(page, "Gerador de horários", "gerador-horarios");
  }
  await expect(page.getByRole("tab", { name: "Semana" })).toBeVisible();
}

async function criarCargas(page: Page) {
  await page.getByRole("tab", { name: "Professores" }).click();
  await page.getByRole("button", { name: "Adicionar professor", exact: true }).click();
  const formulario = page.getByRole("dialog");
  await formulario.getByLabel("Nome do professor").fill(docente);
  await formulario.getByLabel("Limite semanal de aulas").fill("8");
  await formulario.getByRole("button", { name: "Bloquear sexta-feira inteira" }).click();
  await formulario
    .getByRole("button", { name: "Indisponível terça-feira das 07:20 às 08:10" })
    .click();
  await expect(formulario.getByText(/19 tempos livres/)).toBeVisible();
  await formulario.getByRole("button", { name: "Adicionar professor" }).click();
  await page.getByRole("button", { name: "Definir cargas", exact: true }).click();
  await page.getByRole("button", { name: "Adicionar carga", exact: true }).click();
  await formulario.getByLabel("Disciplina").fill("Matemática");
  await formulario.getByLabel("Aulas semanais por turma").fill("4");
  for (const letra of ["A", "B"])
    await formulario.getByRole("checkbox", { name: `${nome} ${letra}` }).check();
  await formulario.getByRole("button", { name: "Adicionar carga" }).click();
  await page.getByRole("button", { name: "Revisar grade" }).click();
}

test("a coordenação reserva, gera e salva e a administração confere e publica", async ({
  browser,
  page,
}) => {
  test.setTimeout(90000);
  const coord = await browser.newPage({
    storageState: "tests/ponta-a-ponta/.auth/coordenacao.json",
  });
  try {
    await coord.goto("/?visao=gerador-horarios");
    await expect(coord.locator("main").first()).toHaveAttribute("data-visao", "painel");
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Gestão", "gestao");
    await abrirConfiguracoesDaGestao(page);
    await page.getByLabel("Gerador de horários para a coordenação", { exact: true }).check();
    await salvarConfiguracoes(page);
    await abrir(coord);
    await criarCargas(coord);
    await coord.getByRole("button", { name: "segunda-feira às 07:20, Reservar aula" }).click();
    await coord.getByRole("dialog").getByRole("button", { name: "Fixar aula" }).click();
    const fixa = coord.getByRole("button", { name: /segunda-feira às 07:20, .*Matemática.*fixa/ });
    await expect(fixa).toBeVisible();
    await coord.getByRole("button", { name: "Recalcular", exact: true }).click();
    await expect(coord.getByText(/2 turmas · 1 professor · 8 de 8 aulas$/)).toBeVisible();
    await expect(fixa).toBeVisible();
    await coord.getByRole("radio", { name: "Por professor", exact: true }).click();
    await expect(
      coord.getByRole("button", { name: /segunda-feira às 07:20, .*Matemática.*fixa/ }),
    ).toBeVisible();
    await expect(coord.getByRole("button", { name: "Publicar grade" })).toHaveCount(0);
    await coord.getByRole("button", { name: "Baixar CSV" }).click();
    const preparo = coord.getByRole("dialog");
    await expect(preparo.getByLabel("ZIP protegido por senha")).toBeChecked();
    await preparo.getByLabel("Arquivo original sem senha").check();
    const download = coord.waitForEvent("download");
    await preparo.getByRole("button", { name: "Baixar arquivo original" }).click();
    expect((await download).suggestedFilename()).toMatch(/^horarios-.*\.csv$/);
    await coord.getByRole("button", { name: "Salvar rascunho", exact: true }).click();
    await expect(coord.getByText("Rascunho salvo", { exact: true })).toBeVisible();
    const rascunho = (await (await coord.request.get(rota)).json()) as RascunhoSemanal;
    expect(rascunho.plano.aulas).toHaveLength(8);
    expect(rascunho.plano.aulas.some((a) => a.dia === 5 || (a.dia === 2 && a.tempoId === 1))).toBe(
      false,
    );
    expect(new Set(rascunho.plano.aulas.map((a) => `${a.dia}/${a.tempoId}`)).size).toBe(8);
    await abrir(page);
    await page.getByRole("button", { name: "Publicar grade" }).click();
    const dialogo = page.getByRole("dialog");
    await dialogo.getByRole("button", { name: "Ver prévia" }).click();
    await expect(dialogo.getByText("E2E Gerador A")).toBeVisible();
    await expect(dialogo.getByText("E2E Gerador B")).toBeVisible();
    await dialogo.getByRole("button", { name: "Confirmar publicação" }).click();
    await expect(page.getByText("Grade publicada", { exact: true })).toBeVisible();
    const total = await comBanco(
      async (banco) =>
        (
          await banco.query(
            "select count(*)::int as n from horarios h join turmas t on h.turma_id = t.id join series s on t.serie_id = s.id cross join lateral jsonb_each_text(h.disciplinas) d where s.nome = $1 and h.vigente_ate is null and d.value = 'Matemática'",
            [nome],
          )
        ).rows[0]?.n,
    );
    expect(total).toBe(8);
  } finally {
    await coord.close();
  }
});

test("conserva a edição local quando outra sessão salva primeiro", async ({ page }) => {
  await abrir(page);
  await criarCargas(page);
  await page.getByRole("button", { name: "Gerar grade", exact: true }).click();
  await expect(page.getByText(/2 turmas · 1 professor · 8 de 8 aulas$/)).toBeVisible();
  const inicial = (await (await page.request.get(rota)).json()) as RascunhoSemanal;
  const atualizado = await page.request.put(rota, {
    data: {
      revisao: inicial.revisao,
      plano: {
        ...inicial.plano,
        professores: [{ id: 1, nome: docente, limiteSemanal: 4, indisponiveis: [] }],
      },
    },
  });
  expect(atualizado.ok()).toBeTruthy();
  await page.getByRole("button", { name: "Salvar rascunho", exact: true }).click();
  await expect(page.getByText(/Outra pessoa atualizou o rascunho/)).toBeVisible();
  await expect(page.getByText(/2 turmas · 1 professor · 8 de 8 aulas$/)).toBeVisible();
  await page.getByRole("button", { name: "Recarregar", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Descartar e recarregar" })
    .click();
  await expect(page.getByRole("button", { name: "Definir cargas" })).toBeVisible();
});

async function prepararDuasAulas(page: Page) {
  const inicial = (await (await page.request.get(rota)).json()) as RascunhoSemanal;
  const { turmas } = (await (await page.request.get("/api/turmas")).json()) as {
    turmas: { id: string; rotulo: string }[];
  };
  const cargas = ["A", "B"].map((letra, i) => ({
    id: i + 1,
    professorId: 1,
    disciplina: "Matemática",
    aulasSemanais: 1,
    turmaId: turmas.find((t) => t.rotulo === `${nome} ${letra}`)?.id,
  }));
  const rascunho = await page.request.put(rota, {
    data: {
      revisao: inicial.revisao,
      plano: {
        ...inicial.plano,
        professores: [
          { id: 1, nome: docente, limiteSemanal: 2, indisponiveis: [{ dia: 1, tempoId: 3 }] },
        ],
        cargas,
        aulas: cargas.map((c) => ({ dia: 1, tempoId: c.id, cargaId: c.id, fixa: false })),
      },
    },
  });
  expect(rascunho.ok()).toBeTruthy();
  return (await rascunho.json()) as RascunhoSemanal;
}

test("impede mover para um bloqueio ou outra turma do professor e baixa o horário ajustado", async ({
  page,
}) => {
  await prepararDuasAulas(page);
  await abrir(page);
  await page.getByRole("button", { name: /segunda-feira às 07:20, .*Matemática/ }).click();
  const edicao = page.getByRole("dialog");
  const mover = async (tempo: number) => {
    await edicao.getByRole("combobox", { name: /Tempo de destino/ }).click();
    await page.getByRole("option", { name: new RegExp(`^${tempo}ª aula`) }).click();
    await edicao.getByRole("button", { name: "Mover aula" }).click();
  };
  await mover(2);
  await expect(edicao.getByText(/professor já tem outra aula/)).toBeVisible();
  await mover(3);
  await expect(edicao.getByText(/professor está indisponível/)).toBeVisible();
  await mover(4);
  await expect(
    page.getByRole("button", { name: /segunda-feira às 10:10, .*Matemática/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Baixar CSV" }).click();
  const senha = "E2E Horários da semana 2026!";
  await edicao.getByLabel("Senha do ZIP", { exact: true }).fill(senha);
  await edicao.getByLabel("Confirmar senha do ZIP").fill(senha);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    edicao.getByRole("button", { name: "Baixar ZIP protegido" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("frequenciapp-horarios.zip");
  expect(await download.failure()).toBeNull();
});

test("a retirada da permissão protege o rascunho mesmo com a tela ainda aberta", async ({
  browser,
  page,
}) => {
  const habilitar = async (geradorParaCoordenacao: boolean) => {
    expect(
      (await page.request.patch("/api/configuracoes", { data: { geradorParaCoordenacao } })).ok(),
    ).toBeTruthy();
  };
  await habilitar(true);
  const coord = await browser.newPage({
    storageState: "tests/ponta-a-ponta/.auth/coordenacao.json",
  });
  try {
    await abrir(coord);
    await criarCargas(coord);
    await habilitar(false);
    const [recusa] = await Promise.all([
      coord.waitForResponse((r) => r.url().endsWith(rota) && r.request().method() === "PUT"),
      coord.getByRole("button", { name: "Salvar rascunho", exact: true }).click(),
    ]);
    expect(recusa.status()).toBe(403);
    await expect(coord.locator("main").first()).toHaveAttribute("data-visao", "painel");
    await expect(coord.getByRole("tab", { name: "Semana" })).toHaveCount(0);
    const atual = (await (await page.request.get(rota)).json()) as RascunhoSemanal;
    expect(atual.revisao).toBe(0);
  } finally {
    await coord.close();
  }
});

test("um cálculo demorado conserva a revisão de origem ao sair da tela e voltar", async ({
  page,
}) => {
  const original = await prepararDuasAulas(page);
  // Mantém o cálculo real no worker, mas controla quando ele recebe a proposta.
  await page.addInitScript(() => {
    const enviar = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...argumentos: unknown[]) {
      const [mensagem] = argumentos;
      const entregar = () => Reflect.apply(enviar, this, argumentos);
      if (mensagem && typeof mensagem === "object" && "plano" in mensagem)
        window.addEventListener("iniciar-calculo-de-teste", entregar, { once: true });
      else entregar();
    };
  });
  await abrir(page);
  await page.getByRole("button", { name: "Recalcular", exact: true }).click();
  await expect(page.getByRole("button", { name: "Cancelar cálculo" })).toBeVisible();
  await page.getByRole("button", { name: "Atualizar tela", exact: true }).first().click();
  await expect(page.getByText(/Aguarde ou cancele o cálculo antes de atualizar/)).toBeVisible();
  await trocarVisao(page, "Painel", "painel");
  const outra = await page.request.put(rota, {
    data: {
      revisao: original.revisao,
      plano: {
        ...original.plano,
        cargas: original.plano.cargas.map((carga) => ({ ...carga, disciplina: "Física" })),
      },
    },
  });
  expect(outra.ok()).toBeTruthy();
  await irAoGerador(page);
  await expect(
    page.getByRole("button", { name: /segunda-feira às 07:20, .*Física/ }),
  ).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("iniciar-calculo-de-teste")));
  await expect(page.getByText(/Outra pessoa atualizou o rascunho/)).toBeVisible();
  const salvar = page.getByRole("button", { name: "Salvar rascunho", exact: true });
  await expect(salvar).toBeDisabled();
  await page.getByRole("tab", { name: "Semana" }).click();
  await page.getByRole("button", { name: "sábado", exact: true }).click();
  await expect(salvar).toBeDisabled();
  await page.getByRole("button", { name: "Recarregar", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Descartar e recarregar" })
    .click();
  await page.getByRole("tab", { name: "Grade" }).click();
  await expect(
    page.getByRole("button", { name: /segunda-feira às 07:20, .*Física/ }),
  ).toBeVisible();
  expect(await (await page.request.get(rota)).json()).toEqual(await outra.json());
});

test.describe("alteração da disponibilidade por formulário", () => {
  test.use({ serviceWorkers: "block" });

  test("pede confirmação antes de retirar uma aula fixa e permite desistir", async ({ page }) => {
    const { revisao, plano } = await prepararDuasAulas(page);
    const email = "docente-fixa@escola.exemplo";
    const inicial = {
      ...plano,
      professores: plano.professores.map((p) => ({ ...p, email })),
      aulas: plano.aulas.map((a) => ({ ...a, fixa: a.tempoId === 1 })),
    };
    const salvamento = await page.request.put(rota, { data: { revisao, plano: inicial } });
    expect(salvamento.ok()).toBeTruthy();
    const origem = { arquivo: "E2E Disponibilidade", aba: "Respostas" };
    await page.route(`**${rota}/formulario`, (r) =>
      r.fulfill({ json: { origem, conectado: true } }),
    );
    await page.route(`**${rota}/formulario/respostas`, (r) =>
      r.fulfill({
        json: {
          origem,
          respostas: [{ linha: 2, email, indisponiveis: [{ dia: 1, tempoId: 1 }] }],
        },
      }),
    );
    await abrir(page);
    await page.getByRole("tab", { name: "Professores" }).click();
    await page.getByRole("button", { name: "Importar respostas" }).click();
    const conferir = page.getByRole("button", { name: "Conferir respostas" });
    const aplicar = page.getByRole("button", { name: "Aplicar ao rascunho" });
    const revisaoDaGrade = page.getByRole("alertdialog", { name: "Revisar alteração" });
    await conferir.click();
    await aplicar.click();
    await expect(revisaoDaGrade).toContainText("1 aula fixa");
    await revisaoDaGrade.getByRole("button", { name: "Cancelar" }).click();
    const salvar = page.getByRole("button", { name: "Salvar rascunho", exact: true });
    await expect(salvar).toHaveCount(0);
    await conferir.click();
    await aplicar.click();
    await revisaoDaGrade.getByRole("button", { name: "Aplicar alteração" }).click();
    await (await abrirNavegacao(page)).getByRole("button", { name: "Painel", exact: true }).click();
    const aviso = page.getByRole("alertdialog", {
      name: "Há alterações não salvas no Gerador de horários",
      exact: true,
    });
    await aviso.getByRole("button", { name: "Continuar aqui", exact: true }).click();
    await expect(aviso).toBeHidden();
    await salvar.click();
    await expect(salvar).toBeHidden();
    const salvo = (await (await page.request.get(rota)).json()) as RascunhoSemanal;
    expect(salvo.plano.aulas).toEqual(inicial.aulas.filter((a) => !a.fixa));
    expect(salvo.plano.cargas).toEqual(inicial.cargas);
    expect(salvo.plano.professores[0]?.indisponiveis).toEqual([{ dia: 1, tempoId: 1 }]);
  });
});

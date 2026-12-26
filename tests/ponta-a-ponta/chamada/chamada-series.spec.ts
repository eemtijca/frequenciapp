// Painel Turmas com séries recolhíveis, progresso e bloqueios de edição.
// Gestão mantém a seleção de origem recolhível. Dados sintéticos.
import { abrirConfiguracoesDaGestao } from "../../helpers/categorias-configuracoes";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { diaDaSemanaIso, diaSeguinte, rotuloData, rotuloDataCurta } from "@/domain/frequencia";
import { diaDeChamada, hojeEDomingo } from "../helpers/dia";
import { comBanco } from "../helpers/banco";
import { definirOrigem, lerOrigem, type ConfiguracaoOrigem } from "../helpers/configuracoes";
import {
  abrirDiaSeResumo,
  aguardarHidratacao,
  conferirEsqueletoDaVisao,
  confirmarSalvarChamada,
  desbloquearChamada,
  liberarSabadoSeNecessario,
  salvarChamada,
  trocarVisao,
} from "../helpers/pagina";

// As leituras interceptadas passam pelo navegador; a cobertura do worker é separada.
test.use({ serviceWorkers: "block" });

const series = ["Faixa Um E2E Serie", "Faixa Dois E2E Serie", "Faixa Tres E2E Serie"];
let inicial: ConfiguracaoOrigem;
const turmasDoProgresso = new Map<string, string>();

function diaAtual(): string {
  return diaDeChamada();
}

async function abrirChamada(page: Page): Promise<Locator> {
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Chamada", "chamada");
  return page.getByRole("region", { name: "Fazer chamada", exact: true });
}

async function abrirPrimeiraSerie(secao: Locator): Promise<Locator> {
  const grupo = secao.getByRole("group", { name: "Turma atual", exact: true });
  const gatilho = grupo.getByRole("button", { name: "Turmas", exact: true });
  if ((await gatilho.getAttribute("aria-expanded")) !== "true") await gatilho.click();
  const serie = grupo.getByRole("button", { name: series[0] ?? "", exact: true });
  if ((await serie.getAttribute("aria-expanded")) !== "true") await serie.click();
  return grupo;
}

async function salvarPelaApi(page: Page, turma: string, revisao = 0): Promise<void> {
  const dia = diaAtual();
  const resposta = await page.request.post("/api/frequencias", {
    data: {
      dia,
      turmaId: turmasDoProgresso.get(turma),
      revisao,
      faltas: [],
      ...(diaDaSemanaIso(dia) === 6 ? { sabadoLetivo: true } : {}),
    },
  });
  expect(resposta.ok()).toBe(true);
}

async function limpar(): Promise<void> {
  await comBanco(async (cliente) => {
    await cliente.query(
      "delete from frequencias where turma_id in (select id from turmas where serie_id in (select id from series where nome = any($1)))",
      [series],
    );
    await cliente.query("delete from alunos where nome like 'E2E Serie %'");
    await cliente.query(
      "delete from turmas where serie_id in (select id from series where nome = any($1))",
      [series],
    );
    await cliente.query("delete from series where nome = any($1)", [series]);
  });
}

test.beforeAll(async () => {
  const criadoEm = `${diaDeChamada()}T12:00:00Z`;
  inicial = await lerOrigem();
  await limpar();
  await comBanco(async (cliente) => {
    for (const [indice, nome] of series.entries()) {
      const serie = await cliente.query<{ id: string }>(
        "insert into series (nome, ordem) values ($1, $2) returning id",
        [nome, 80 + indice],
      );
      for (const turma of ["A", "B"]) {
        const criada = await cliente.query<{ id: string }>(
          "insert into turmas (serie_id, nome, criado_em) values ($1, $2, $3) returning id",
          [serie.rows[0]?.id, turma, criadoEm],
        );
        await cliente.query(
          "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, criado_em) values ($1, $2, $2, 1, true, $3)",
          [`E2E Serie ${indice + 1}${turma}`, criada.rows[0]?.id, criadoEm],
        );
        await cliente.query(
          "insert into horarios (turma_id, ordem, inicio, fim, dias_semana) values ($1, 1, '07:00', '07:50', $2)",
          [criada.rows[0]?.id, [1, 2, 3, 4, 5, 6, 7]],
        );
        if (indice === 0) turmasDoProgresso.set(turma, criada.rows[0]?.id ?? "");
      }
    }
    await cliente.query(
      "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, desistente_em, criado_em) values ('E2E Serie 1B Extra Um', $1, $1, 2, true, null, $2), ('E2E Serie 1B Extra Dois', $1, $1, 3, true, null, $2), ('E2E Serie 1B Desistente', $1, $1, 4, true, '2020-01-01', $2)",
      [turmasDoProgresso.get("B"), criadoEm],
    );
    const neutras = await cliente.query<{ id: string; nome: string }>(
      "insert into turmas (serie_id, nome, criado_em) select id, unnest(array['C', 'D']), $2::timestamptz from series where nome = $1 returning id, nome",
      [series[0], criadoEm],
    );
    for (const turma of neutras.rows) turmasDoProgresso.set(turma.nome, turma.id);
    await cliente.query(
      "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, desistente_em, criado_em) values ('E2E Serie 1D Desistente', $1, $1, 1, true, '2020-01-01', $2)",
      [turmasDoProgresso.get("D"), criadoEm],
    );
  });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("theme", "system"));
  await comBanco(async (cliente) => {
    await cliente.query(
      "delete from frequencias where turma_id in (select id from turmas where serie_id in (select id from series where nome = any($1)))",
      [series],
    );
  });
});

test.afterAll(async () => {
  await definirOrigem(inicial);
  await limpar();
});

test("Chamada: Turmas recolhe todo o painel e cada série contém suas turmas", async ({
  page,
  isMobile,
}) => {
  const secao = await abrirChamada(page);
  const grupo = secao.getByRole("group", { name: "Turma atual", exact: true });
  const gatilho = grupo.getByRole("button", { name: "Turmas", exact: true });
  const segunda = grupo.getByRole("button", { name: series[1] ?? "", exact: true });
  const turmaA = grupo.getByRole("button", { name: "Faixa Dois E2E Serie A", exact: true });
  const turmaB = grupo.getByRole("button", { name: "Faixa Dois E2E Serie B", exact: true });
  await expect(gatilho).toHaveAttribute("aria-expanded", "false");
  await expect(segunda).toBeHidden();
  await gatilho.click();
  await segunda.click();
  await expect(segunda).toHaveAttribute("aria-expanded", "true");
  await expect(turmaA).toHaveAttribute("aria-pressed", "true");
  const bloco = segunda.locator("..");
  await expect(
    bloco.getByRole("button", { name: "Faixa Dois E2E Serie B", exact: true }),
  ).toBeVisible();
  if (isMobile) await turmaB.click();
  else {
    await expect(turmaB).toBeEnabled();
    await turmaB.focus();
    await page.keyboard.press("Enter");
  }
  await expect(turmaB).toHaveAttribute("aria-pressed", "true");
  await segunda.click();
  await expect(turmaB).toBeHidden();
  await segunda.click();
  await expect(turmaB).toHaveAttribute("aria-pressed", "true");
  await gatilho.click();
  await expect(segunda).toBeHidden();
  await expect(turmaB).toBeHidden();
  await gatilho.focus();
  await page.keyboard.press("Space");
  await expect(turmaB).toHaveAttribute("aria-pressed", "true");
  await turmaB.focus();
  await page.keyboard.press("Escape");
  await expect(gatilho).toBeFocused();
  await expect(turmaB).toBeHidden();
  await page.keyboard.press("Enter");
  await expect(turmaB).toBeVisible();
  await expect(page.getByText("E2E Serie 2B", { exact: true }).first()).toBeVisible();
});

test("Chamada: painel compacto e barra cabem em telas pequenas e ampliadas", async ({
  page,
}, testInfo) => {
  const secao = await abrirChamada(page);
  const grupo = await abrirPrimeiraSerie(secao);
  const gatilho = grupo.getByRole("button", { name: "Turmas", exact: true });
  for (const largura of [320, 360, 768, 1280]) {
    await page.setViewportSize({ width: largura, height: 800 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ),
    ).toBe(false);
    const caixa = await gatilho.boundingBox();
    expect(caixa?.height).toBeGreaterThanOrEqual(44);
    expect(caixa?.height).toBeLessThanOrEqual(64);
    expect((caixa?.x ?? 0) + (caixa?.width ?? 0)).toBeLessThanOrEqual(largura);
    // Como na referência, a barra de cobertura fica acima do seletor, fora do gatilho.
    await expect(grupo.locator("[data-cobertura] [data-progresso]")).toHaveAttribute(
      "data-progresso",
      "0",
    );
    for (const nome of series)
      await expect(grupo.getByRole("button", { name: nome, exact: true })).toBeVisible();
    const serie = grupo.getByRole("button", { name: series[0] ?? "", exact: true });
    const bloco = serie.locator("..");
    const caixas = [];
    for (const [nome, situacao] of [
      ["A", "Pendente"],
      ["B", "Pendente"],
      ["C", "Sem alunos"],
      ["D", "Sem alunos"],
    ] as const) {
      const turma = bloco.getByRole("button", { name: `Faixa Um E2E Serie ${nome}`, exact: true });
      await expect(turma.getByText(situacao, { exact: true })).toBeVisible();
      await expect(turma.locator("[data-progresso]")).toHaveCount(situacao === "Pendente" ? 1 : 0);
      const cartao = await turma.boundingBox();
      if (!cartao) throw new Error(`Cartão da turma ${nome} sem posição.`);
      expect(cartao.height).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
      expect(cartao.x + cartao.width).toBeLessThanOrEqual(largura);
      await expect(turma.locator('[aria-hidden="true"]').filter({ hasText: /%/ })).toHaveCount(0);
      caixas.push(cartao);
    }
    // Cartões iguais e alinhados à borda do seletor, com pelo menos duas colunas em toda largura.
    const [primeiro, segundo] = caixas;
    if (!caixa || !primeiro || !segundo) throw new Error("Seletor sem posição.");
    for (const cartao of caixas) {
      expect(Math.abs(cartao.width - primeiro.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(cartao.height - primeiro.height)).toBeLessThanOrEqual(1);
    }
    expect(Math.abs(primeiro.x - caixa.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(segundo.y - primeiro.y)).toBeLessThanOrEqual(1);
    await testInfo.attach(`Turmas agrupadas ${largura}px`, {
      body: await grupo.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  }
});

test("Chamada: progresso por série acompanha o salvamento e muda com a data", async ({
  page,
}, testInfo) => {
  const secao = await abrirChamada(page);
  const grupo = await abrirPrimeiraSerie(secao);
  const serie = grupo.getByRole("button", { name: series[0] ?? "", exact: true });
  const turmaA = grupo.getByRole("button", { name: "Faixa Um E2E Serie A", exact: true });
  const turmaB = grupo.getByRole("button", { name: "Faixa Um E2E Serie B", exact: true });
  const percentual = serie.locator(':scope > span[aria-hidden="true"]').nth(1);

  await expect(serie).toHaveAttribute("data-situacao", "pendente");
  await expect(turmaA).toHaveAttribute("data-situacao", "pendente");
  await expect(turmaB).toHaveAttribute("data-situacao", "pendente");
  await expect(percentual).toHaveText("0%");
  for (const nome of ["C", "D"]) {
    const neutra = grupo.getByRole("button", { name: `Faixa Um E2E Serie ${nome}`, exact: true });
    await expect(neutra).toHaveAttribute("data-situacao", "sem-alunos");
    await expect(neutra.locator("[data-progresso]")).toHaveCount(0);
    await expect(neutra.locator('[aria-hidden="true"]').filter({ hasText: /%/ })).toHaveCount(0);
  }
  await expect(turmaB).toHaveAccessibleDescription(/3 alunos.*pendente/i);

  await liberarSabadoSeNecessario(secao);
  await salvarChamada(secao);
  await expect(turmaA).toHaveAttribute("data-situacao", "concluida");
  await expect(serie).toHaveAttribute("data-situacao", "pendente");
  await expect(percentual).toHaveText("25%");
  await expect(serie.getByText("25%", { exact: true })).toBeVisible();
  await expect(turmaA.locator("[data-progresso]")).toHaveAttribute("data-progresso", "100");
  const corPendente = await turmaB
    .locator("[data-progresso]")
    .evaluate((sinal) => getComputedStyle(sinal).color);
  await expect
    .poll(() =>
      turmaA.locator("[data-progresso]").evaluate((sinal) => getComputedStyle(sinal).color),
    )
    .not.toBe(corPendente);
  await expect(turmaB.locator("[data-progresso]")).toHaveAttribute("data-progresso", "0");
  // Registra os dois temas na largura de cada projeto, sem incluir dados reais.
  for (const tema of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
    await testInfo.attach(`Seletores com barras ${tema}`, {
      body: await grupo.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  }

  await turmaB.click();
  await liberarSabadoSeNecessario(secao);
  await expect(secao.getByRole("button", { name: "Salvar", exact: true })).toBeEnabled();
  await salvarChamada(secao);
  await expect(turmaB).toHaveAttribute("data-situacao", "concluida");
  await expect(serie).toHaveAttribute("data-situacao", "concluida");
  await expect(percentual).toHaveText("100%");
  await expect(turmaB.locator("[data-progresso]")).toHaveAttribute("data-progresso", "100");
  await testInfo.attach("Barras com chamadas concluídas", {
    body: await grupo.screenshot({ animations: "disabled" }),
    contentType: "image/png",
  });

  // O domingo é uma parada de resumo, não uma chamada pendente. Feriados
  // também não têm chamada: confira seu estado e procure um dia anterior livre.
  let dia = diaDeChamada();
  const seletorDia = secao.locator("#dia-frequencia");
  const anterior = secao.getByRole("button", { name: "Dia anterior", exact: true });
  await expect(seletorDia).toHaveAttribute(
    "aria-label",
    new RegExp(`^Data da chamada: ${rotuloData(dia)}(,|$)`),
  );
  let encontrouDiaSemFeriado = false;
  for (let passos = 0; passos < 31; passos += 1) {
    dia = diaSeguinte(dia, -1);
    await anterior.click();
    if (diaDaSemanaIso(dia) === 7) {
      await expect(seletorDia).toHaveAttribute(
        "aria-label",
        `Resumo da semana: ${rotuloDataCurta(diaSeguinte(dia, -6))} a ${rotuloDataCurta(diaSeguinte(dia, -1))}`,
      );
      await expect(
        secao.getByRole("region", { name: "Resumo da semana", exact: true }),
      ).toBeVisible();
      for (const botao of [serie, turmaA, turmaB]) {
        await expect(botao).toHaveAttribute("data-situacao", "semana");
        await expect(botao.locator("[data-progresso]")).toHaveCount(0);
      }
      await expect(percentual).toHaveText("-");
      await expect(serie.getByText(/%/)).toHaveCount(0);
      await seletorDia.click();
      const calendario = page.getByRole("dialog", { name: "Resumo da semana", exact: true });
      await expect(calendario.locator(`button[data-dia="${dia}"]`)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await calendario.getByRole("button", { name: "Fechar", exact: true }).click();
      continue;
    }
    await expect(seletorDia).toHaveAttribute(
      "aria-label",
      new RegExp(`^Data da chamada: ${rotuloData(dia)}(,|$)`),
    );
    await expect.poll(() => serie.getAttribute("data-situacao")).toMatch(/^(pendente|feriado)$/);
    if ((await serie.getAttribute("data-situacao")) === "feriado") {
      await expect(turmaA).toHaveAttribute("data-situacao", "feriado");
      await expect(turmaB).toHaveAttribute("data-situacao", "feriado");
      await expect(percentual).toHaveText("-");
      await expect(serie.getByText(/%/)).toHaveCount(0);
      continue;
    }
    encontrouDiaSemFeriado = true;
    break;
  }
  expect(encontrouDiaSemFeriado, "Nenhum dia anterior sem feriado encontrado em 31 dias").toBe(
    true,
  );
  await expect(turmaA).toHaveAttribute("data-situacao", "pendente");
  await expect(turmaB).toHaveAttribute("data-situacao", "pendente");
  await expect(percentual).toHaveText("0%");
  await expect(serie.getByText("100%", { exact: true })).toHaveCount(0);
  await secao.getByRole("button", { name: "Voltar para hoje", exact: true }).click();
  await abrirDiaSeResumo(page);
  await expect(serie).toHaveAttribute("data-situacao", "concluida");
});

test("Chamada: rascunho e conflito deixam somente a turma alterada pendente", async ({ page }) => {
  await salvarPelaApi(page, "A");
  await salvarPelaApi(page, "B");
  let secao = await abrirChamada(page);
  let grupo = await abrirPrimeiraSerie(secao);
  const serie = () => grupo.getByRole("button", { name: series[0] ?? "", exact: true });
  const turmaA = () => grupo.getByRole("button", { name: "Faixa Um E2E Serie A", exact: true });
  const turmaB = () => grupo.getByRole("button", { name: "Faixa Um E2E Serie B", exact: true });
  await expect(serie()).toHaveAttribute("data-situacao", "concluida");
  await desbloquearChamada(secao);
  await secao.getByRole("button", { name: /^E2E Serie 1A:/ }).click();
  await expect(turmaA()).toHaveAttribute("data-situacao", "pendente");
  await expect(turmaB()).toHaveAttribute("data-situacao", "concluida");
  await expect(turmaA().locator("[data-progresso]")).toHaveAttribute("data-progresso", "0");
  await expect(turmaB().locator("[data-progresso]")).toHaveAttribute("data-progresso", "100");
  await expect(serie().getByText("75%", { exact: true })).toBeVisible();
  await expect(turmaB()).toBeDisabled();
  await expect(grupo.getByRole("button", { name: series[1] ?? "", exact: true })).toBeDisabled();
  const gatilho = grupo.getByRole("button", { name: "Turmas", exact: true });
  await gatilho.click();
  await gatilho.click();
  await expect(turmaA()).toHaveAttribute("data-situacao", "pendente");
  await expect(secao.getByRole("button", { name: "Dia anterior", exact: true })).toBeDisabled();
  await expect
    .poll(() =>
      page.evaluate(
        (id) => Object.keys(sessionStorage).some((chave) => chave.endsWith(`:${id}`)),
        turmasDoProgresso.get("A"),
      ),
    )
    .toBe(true);
  // Um rascunho recuperado mantém a pendência até ser salvo ou descartado.
  await page.reload();
  await aguardarHidratacao(page);
  await trocarVisao(page, "Chamada", "chamada");
  secao = page.getByRole("region", { name: "Fazer chamada", exact: true });
  // Aguarda o aviso antes de tocar no cabeçalho; o aviso expira sozinho.
  const aviso = page.getByText("Rascunho recuperado. Desbloqueie a chamada, confira e salve.", {
    exact: true,
  });
  await expect(aviso).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(aviso).toHaveCount(0, { timeout: 12_000 });
  grupo = await abrirPrimeiraSerie(secao);
  await expect(turmaA()).toHaveAttribute("data-situacao", "pendente");
  await expect(turmaB()).toHaveAttribute("data-situacao", "concluida");
  await desbloquearChamada(secao);

  // Outra pessoa salva uma revisão posterior, enquanto o rascunho continua local.
  await salvarPelaApi(page, "A", 1);
  await confirmarSalvarChamada(secao);
  const recarregar = secao.getByRole("button", { name: "Recarregar versão salva", exact: true });
  await expect(recarregar).toBeVisible();
  await expect(turmaA()).toHaveAttribute("data-situacao", "pendente");
  await expect(turmaB()).toHaveAttribute("data-situacao", "concluida");
  await expect(turmaB()).toBeDisabled();
  // O ponteiro sobre o aviso pausa sua duração; aguarda a saída antes do toque.
  await page.mouse.move(0, 0);
  await expect(page.locator(".Toastify__toast")).toHaveCount(0, { timeout: 15_000 });
  await recarregar.evaluate((elemento) => elemento.scrollIntoView({ block: "center" }));
  await recarregar.click();
  await expect(serie()).toHaveAttribute("data-situacao", "concluida");
  await expect(serie().getByText("100%", { exact: true })).toBeVisible();
});

for (const falha of ["QuotaExceededError", "SecurityError"]) {
  test(`Chamada: ${falha} preserva rascunho anterior após recarregar`, async ({ page }) => {
    await salvarPelaApi(page, "A");
    let secao = await abrirChamada(page);
    const grupo = await abrirPrimeiraSerie(secao);
    await grupo.getByRole("button", { name: "Faixa Um E2E Serie A", exact: true }).click();
    await desbloquearChamada(secao);
    const aluno = secao.getByRole("button", { name: /^E2E Serie 1A:/ });
    await aluno.click();
    await expect(aluno).toHaveAttribute("aria-pressed", "true");
    const turmaId = turmasDoProgresso.get("A") ?? "";
    const lerCopia = () =>
      page.evaluate((id) => {
        const chave = Object.keys(sessionStorage).find(
          (k) => k.startsWith("frequencia:rascunho:") && k.endsWith(`:${id}`),
        );
        return chave ? sessionStorage.getItem(chave) : null;
      }, turmaId);
    await expect.poll(lerCopia).toContain('"faltas":[{');
    const anterior = await lerCopia();
    await page.evaluate((nome) => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (chave: string, valor: string) {
        if (this === sessionStorage && chave.startsWith("frequencia:rascunho:"))
          throw new DOMException("Falha sintética", nome);
        original.call(this, chave, valor);
      };
    }, falha);
    await aluno.click();
    await expect(aluno).toHaveAttribute("aria-pressed", "false");
    await expect(
      page.getByText(/As alterações mais recentes estão apenas nesta aba/),
    ).toBeVisible();
    expect(await lerCopia()).toBe(anterior);
    await page.reload();
    await aguardarHidratacao(page);
    await trocarVisao(page, "Chamada", "chamada");
    secao = page.getByRole("region", { name: "Fazer chamada", exact: true });
    await expect(
      page.getByText("Rascunho recuperado. Desbloqueie a chamada, confira e salve.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(secao.getByRole("button", { name: /^E2E Serie 1A:/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
}

test("Chamada: carregamento e falha de leitura mostram estado neutro até a recuperação", async ({
  page,
}) => {
  await page.goto("/");
  await aguardarHidratacao(page);
  const domingo = hojeEDomingo();
  const secao = page.getByRole("region", { name: "Fazer chamada", exact: true });
  const conteudo = page.locator('main#conteudo[data-visao="chamada"]');
  const pager = conteudo.locator('[data-pager="principal"]');
  const turmas = secao.getByRole("button", { name: "Turmas", exact: true });
  if (domingo) {
    await trocarVisao(page, "Chamada", "chamada", { manterResumo: true });
    await expect(
      secao.getByRole("region", { name: "Resumo da semana", exact: true }),
    ).toBeVisible();
  }

  let liberarLeitura: (() => void) | undefined;
  const leituraPendente = new Promise<void>((resolver) => {
    liberarLeitura = resolver;
  });
  let falhar = true;
  let consultas = 0;
  const caminho = `**/api/frequencias?dia=${diaDeChamada()}`;
  await page.route(caminho, async (rota) => {
    consultas += 1;
    await leituraPendente;
    await rota.fulfill(
      falhar
        ? { status: 503, json: { error: "Não foi possível carregar a frequência." } }
        : { json: { frequencias: [] } },
    );
  });
  try {
    if (domingo) {
      // A visão já abriu no resumo. Ir ao sábado carrega a lista, não a tela inteira.
      await secao.getByRole("button", { name: /^Dia anterior/ }).click();
    } else {
      await trocarVisao(page, "Chamada", "chamada");
    }
    await expect.poll(() => consultas).toBeGreaterThan(0);
    if (domingo) {
      await expect(pager).not.toHaveAttribute("inert");
      const espera = secao.getByRole("status").filter({ hasText: "Carregando chamada..." });
      await expect(espera).toBeVisible();
      await expect(espera.getByText("Carregando chamada...", { exact: true })).toHaveCSS(
        "clip-path",
        "inset(50%)",
      );
      await expect(secao.getByRole("list", { name: "Alunos da chamada" })).toHaveCount(0);
      await expect(secao.getByRole("button", { name: "Salvar", exact: true })).toBeDisabled();
    } else {
      await expect(pager).toHaveAttribute("aria-busy", "true");
      await expect(pager).toHaveAttribute("inert", "");
      await conferirEsqueletoDaVisao(conteudo);
      await expect(turmas).toHaveCount(0);
    }
    // A taxa geral aparece no bloco Cobertura do dia, só no desktop, e na descrição do
    // seletor em qualquer largura. Na espera e na falha, o bloco mostra um traço.
    const desktop = (page.viewportSize()?.width ?? 0) >= TOKENS_LAYOUT.breakpoints.lg;
    const grupoNaEspera = pager.locator('[role="group"][aria-label="Turma atual"]');
    const taxaVisivel = (grupo: Locator, texto: string) =>
      grupo.getByText(texto, { exact: true }).filter({ visible: true });
    const botaoNaEspera = grupoNaEspera.locator('button[aria-label="Turmas"]');
    await expect(botaoNaEspera).toHaveAttribute("data-situacao", "carregando");
    await expect(grupoNaEspera.locator("[data-cobertura] [data-progresso]")).toHaveCount(0);
    await expect(taxaVisivel(grupoNaEspera, "-")).toHaveCount(desktop ? 1 : 0);
    liberarLeitura?.();
    await expect(turmas).toHaveAttribute("data-situacao", "indisponivel");
    const grupo = secao.getByRole("group", { name: "Turma atual", exact: true });
    await expect(grupo.locator("[data-cobertura] [data-progresso]")).toHaveCount(0);
    await expect(taxaVisivel(grupo, "-")).toHaveCount(desktop ? 1 : 0);
    await expect(turmas).not.toHaveAccessibleDescription(/%/);
    const consultasAntesDaTentativa = consultas;
    falhar = false;
    await secao.getByRole("button", { name: "Tentar novamente", exact: true }).click();
    await expect(turmas).toHaveAttribute("data-situacao", "pendente");
    await expect(taxaVisivel(grupo, "0%")).toHaveCount(desktop ? 1 : 0);
    await expect(turmas).toHaveAccessibleDescription(/Progresso geral do dia: 0%/);
    expect(consultas).toBeGreaterThan(consultasAntesDaTentativa);
  } finally {
    liberarLeitura?.();
  }
});

test("Gestão: as turmas específicas da origem ficam numa seção recolhível", async ({ page }) => {
  await definirOrigem({
    origemNaChamada: true,
    origemNaChamadaSerieIds: [],
    origemNaChamadaTurmaIds: [],
  });
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Gestão", "gestao");
  await abrirConfiguracoesDaGestao(page);
  const secao = page.locator('[data-secao="config-origem-turmas"]');
  const gatilho = secao.getByRole("button", { name: /Turmas específicas/ });
  const caixa = page.getByRole("checkbox", {
    name: "Mostrar origem na turma Faixa Um E2E Serie A",
  });

  await expect(gatilho).toHaveAttribute("aria-expanded", "false");
  await expect(caixa).toHaveCount(0);
  await gatilho.click();
  await expect(gatilho).toHaveAttribute("aria-expanded", "true");
  await expect(caixa).toBeVisible();
  await gatilho.click();
  await expect(caixa).toHaveCount(0);
});

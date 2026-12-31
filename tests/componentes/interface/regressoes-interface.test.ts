// Confere datas, avisos, Sobre e marcações nas superfícies reais, sem banco.
import { expect as verificar, type Browser, type Locator } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { medirAreaToque } from "../../apoio/area-toque";
import { abrirChromium } from "../../apoio/navegador";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";

let servidor: ServidorFixture;
let navegador: Browser;
beforeAll(async () => {
  servidor = await criarServidorFixture("tests/componentes/interface/navegacao-data.html");
  navegador = await abrirChromium();
});
afterAll(async () => {
  await navegador?.close();
  await servidor?.fechar();
});

const pagina = (width = 390, colorScheme: "light" | "dark" = "light") =>
  navegador.newPage({
    viewport: { width, height: 844 },
    colorScheme,
    hasTouch: true,
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });

/** O alvo de 48 px passa da pintura do controle, que pode ter 44 px. */
async function conferirAlvoDeToque(controle: Locator) {
  const alcance = await controle.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [-23, 23].map((delta) =>
      el.contains(document.elementFromPoint(x + width / 2, y + height / 2 + delta)),
    );
  });
  expect(alcance).toEqual([true, true]);
}

it.each([
  ["Um dia", "light", 320],
  ["Uma semana de aula", "dark", 390],
  ["Período personalizado", "light", 390],
  ["Período personalizado", "dark", 640],
] as const)("a Grade mantém as datas utilizáveis em %s, %s, %i px", async (modo, tema, width) => {
  const page = await pagina(width, tema);
  try {
    await page.goto(`${servidor.url}?tela=grade&tema=${tema}`);
    const seletor = page.getByRole("combobox", { name: "Período da consulta" });
    await seletor.tap();
    await page.getByRole("option", { name: modo, exact: true }).tap();
    await verificar(page.getByRole("listbox", { includeHidden: true })).not.toBeAttached();
    const nomes = {
      "Um dia": ["Data"],
      "Uma semana de aula": ["Data da semana"],
      "Período personalizado": ["De", "Até"],
    }[modo];
    const campoDe = (nome: string) => page.getByRole("button", { name: new RegExp(`^${nome}:`) });
    const campo = await seletor.boundingBox();
    if (!campo) throw new Error("Campo de consulta ausente");
    for (const nome of nomes) {
      const controle = campoDe(nome);
      const medida = await controle.boundingBox();
      expect(medida?.width).toBeGreaterThanOrEqual(
        width < TOKENS_LAYOUT.breakpoints.sm ? campo.width - 1 : 180,
      );
      expect(medida?.height).toBeGreaterThanOrEqual(44);
      expect(medida?.height).toBeLessThanOrEqual(60);
      await controle.tap();
      const painel = page.getByRole("dialog", { name: nome, exact: true });
      await verificar(painel.getByRole("button", { name: /^1 de novembro/ })).toBeFocused();
      await page.keyboard.press("Escape");
      await verificar(painel).not.toBeAttached();
      await verificar(controle).toBeFocused();
    }
    const [primeiro = ""] = nomes;
    await campoDe(primeiro).tap();
    const painel = page.getByRole("dialog", { name: primeiro, exact: true });
    await painel.getByRole("button", { name: "Mês anterior" }).tap();
    await painel.getByRole("button", { name: /^31 de outubro/ }).tap();
    await verificar(campoDe(primeiro)).toHaveAccessibleName(/31\/10/);
  } finally {
    await page.close();
  }
});

it.each([
  [320, "light"],
  [320, "dark"],
  [390, "light"],
  [390, "dark"],
] as const)("a Chamada alinha turma, data e lista a %i px em %s", async (largura, tema) => {
  const page = await pagina(largura, tema);
  try {
    await page.route("**/api/**", (rota) =>
      rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } }),
    );
    await page.goto(`${servidor.url}?tela=chamada-seletores&tema=${tema}`);
    const turma = page.getByRole("button", { name: "Turma da chamada: 1º ano A", exact: true });
    const data = page.getByRole("button", { name: /^Data da chamada:/ });
    const lista = page.getByRole("region", { name: "Alunos", exact: true });
    await verificar(data).toHaveText("Hoje, 25 nov");
    await verificar(data).toHaveAccessibleName(/25\/11\/2026, quarta-feira$/);
    await verificar(lista.getByRole("listitem")).toHaveCount(1);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const [a, b, c] = await Promise.all([turma, data, lista].map((alvo) => alvo.boundingBox()));
    if (!a || !b || !c) throw new Error("Controles da chamada sem geometria");
    // Os dois campos dividem a linha e acompanham as bordas do cartão.
    expect(a.y).toBeCloseTo(b.y, 0);
    expect(a.width).toBeCloseTo(b.width, 0);
    expect(a.x).toBeCloseTo(c.x, 0);
    expect(b.x + b.width).toBeCloseTo(c.x + c.width, 0);
    for (const campo of [turma, data]) await conferirAlvoDeToque(campo);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(largura);
  } finally {
    await page.close();
  }
});

it("o calendário limitado abre no primeiro dia permitido e respeita os limites", async () => {
  const page = await pagina();
  try {
    await page.goto(`${servidor.url}?tela=calendario-limitado`);
    const gatilho = page.getByRole("button", { name: /^Data limitada:/ });
    await gatilho.press("Enter");
    const calendario = page.getByRole("dialog", { name: "Data limitada" });
    await verificar(calendario.getByRole("button", { name: /^2 de novembro/ })).toBeFocused({
      timeout: 1800,
    });
    for (const nome of ["Mês anterior", "Mês seguinte", "Hoje"]) {
      await verificar(calendario.getByRole("button", { name: nome, exact: true })).toBeDisabled();
    }
    await page.keyboard.press("PageUp");
    await verificar(calendario.getByRole("button", { name: /^2 de novembro/ })).toBeFocused();
    await page.keyboard.press("PageDown");
    await verificar(calendario.getByRole("button", { name: /^25 de novembro/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await verificar(gatilho).toBeFocused();
  } finally {
    await page.close();
  }
});

async function conferirAvisoComAcao(aviso: Locator, nome: string) {
  await verificar(aviso).toBeVisible();
  const fechar = aviso.getByRole("button", { name: "Fechar aviso" });
  const acao = aviso.getByRole("button", { name: nome, exact: true });
  for (const botao of [fechar, acao]) {
    const toque = await medirAreaToque(botao);
    expect(toque.height).toBeGreaterThanOrEqual(48);
    expect(toque.width).toBeGreaterThanOrEqual(48);
  }
  expect(
    await aviso.evaluate(
      (el) => el.querySelectorAll("[aria-live], [role=alert], [role=status]").length,
    ),
  ).toBe(0);
  const geometria = await aviso.evaluate((el) => {
    const mensagem =
      el.querySelector(".MuiAlert-message") ?? el.querySelector("p")?.parentElement ?? undefined;
    const icone = el.querySelector(".aviso-selo, [data-simbolo]")?.getBoundingClientRect();
    const fechar = el.querySelector('button[aria-label="Fechar aviso"]')?.getBoundingClientRect();
    const botoes = [...el.querySelectorAll("button")];
    const acao =
      mensagem?.querySelector("button")?.getBoundingClientRect() ??
      botoes.find((b) => b.getAttribute("aria-label") !== "Fechar aviso")?.getBoundingClientRect();
    if (!mensagem || !icone || !fechar || !acao) throw new Error("Partes do aviso ausentes");
    const texto = document.createTreeWalker(mensagem, NodeFilter.SHOW_TEXT);
    const linhas: DOMRect[] = [];
    while (texto.nextNode()) {
      if (
        !texto.currentNode.textContent?.trim() ||
        texto.currentNode.parentElement?.closest("button") ||
        texto.currentNode.parentElement?.closest("[data-simbolo]")
      )
        continue;
      const trecho = document.createRange();
      trecho.selectNodeContents(texto.currentNode);
      linhas.push(...trecho.getClientRects());
    }
    if (linhas.length === 0) throw new Error("Texto do aviso ausente");
    const topo = Math.min(...linhas.map(({ top }) => top));
    const base = Math.max(...linhas.map(({ bottom }) => bottom));
    const centro = (topo + base) / 2;
    return {
      desvio: Math.max(
        Math.abs(icone.y + icone.height / 2 - centro),
        Math.abs(fechar.y + fechar.height / 2 - centro),
      ),
      acaoAbaixo: acao.top >= base,
    };
  });
  expect(geometria.acaoAbaixo).toBe(true);
  expect(geometria.desvio).toBeLessThanOrEqual(2);
}

it.each(["light", "dark"] as const)("toast alinha ícone, texto e ações em %s", async (tema) => {
  const page = await pagina(320, tema);
  try {
    await page.goto(`${servidor.url}?tela=avisos-sobre&tema=${tema}`);
    await page.getByRole("button", { name: "Mostrar aviso" }).click();
    const aviso = page.getByRole("status").filter({ hasText: "Entrada confirmada." });
    await verificar(aviso).toBeVisible();
    const deslocamentos = await aviso.evaluate((el) => {
      const centro = (seletor: string) => {
        const caixa = el.querySelector(seletor)?.getBoundingClientRect();
        if (!caixa?.height) throw new Error(`Elemento do aviso ausente: ${seletor}`);
        return caixa.y + caixa.height / 2;
      };
      const texto = centro("p");
      return [Math.abs(centro(".aviso-selo") - texto), Math.abs(centro("button") - texto)];
    });
    expect(Math.max(...deslocamentos)).toBeLessThanOrEqual(1);
    await aviso.getByRole("button", { name: "Fechar aviso" }).click();
    // Na fixture, o conteúdo do toast vive em raiz React separada e o clique não o desanexa aqui;
    // a saída real é coberta nos testes de ponta a ponta.
    await page.getByRole("button", { name: "Mostrar erro" }).click();
    const erro = page.getByRole("alert");
    await verificar(erro).toHaveCount(1);
    await verificar(erro).toHaveAttribute("role", "alert");
    await conferirAvisoComAcao(erro, "Tentar novamente");
    await erro.getByRole("button", { name: "Tentar novamente" }).tap();
    // Mesma limitação da fixture para toasts: a saída é coberta de ponta a ponta.
    await verificar(page.getByRole("status").filter({ hasText: "Carregado." })).toBeVisible();
  } finally {
    await page.close();
  }
});

it.each([
  [390, "light"],
  [1280, "dark"],
] as const)("Sobre mantém folga e links sem fios a %i px (%s)", async (width, tema) => {
  const page = await pagina(width, tema);
  try {
    await page.goto(`${servidor.url}?tela=avisos-sobre&tema=${tema}`);
    const gatilho = page.getByRole("button", { name: "Sobre", exact: true });
    await gatilho.press("Enter");
    const dialogo = page.getByRole("dialog", { name: "Sobre o FrequenciApp" });
    await expect
      .poll(
        () =>
          dialogo.evaluate((el) => {
            const cabecalho = el.querySelector("h2")?.parentElement?.getBoundingClientRect();
            const primeiro = el.querySelector("section")?.getBoundingClientRect();
            if (!cabecalho || !primeiro) throw new Error("Cabeçalho ou cartão ausente");
            return primeiro.top - cabecalho.bottom;
          }),
        { timeout: 1500 },
      )
      .toBeGreaterThanOrEqual(width < TOKENS_LAYOUT.breakpoints.sm ? 16 : 24);
    const links = dialogo.getByRole("link");
    await verificar(links).toHaveCount(5);
    expect(
      await links.evaluateAll((elementos) =>
        elementos.map((el) => getComputedStyle(el, "::before").content),
      ),
    ).toEqual(Array(5).fill("none"));
    const politica = dialogo.getByRole("link", { name: "Como os dados são tratados" });
    await verificar(politica).toHaveAttribute("href", "/privacidade");
    await politica.press("Tab");
    await verificar(dialogo.getByRole("link", { name: "Repositório no GitHub" })).toBeFocused();
    await page.keyboard.press("Escape");
    await verificar(gatilho).toBeFocused();
  } finally {
    await page.close();
  }
});

it.each([
  ["Fechar aviso", "light"],
  ["Atualizar", "dark"],
] as const)("aviso da PWA mantém a ação %s e o alinhamento em %s", async (acao, tema) => {
  const page = await pagina(320, tema);
  try {
    await page.addInitScript(() => {
      const worker = Object.assign(new EventTarget(), {
        state: "installed",
        postMessage: (dado: { tipo: string }) =>
          document.body.setAttribute("data-worker", dado.tipo),
      });
      const anterior = Object.assign(new EventTarget(), { state: "activated" });
      const registro = Object.assign(new EventTarget(), { installing: worker });
      Object.defineProperty(navigator, "serviceWorker", {
        value: Object.assign(new EventTarget(), {
          controller: anterior,
          register: async () => {
            setTimeout(() => {
              registro.dispatchEvent(new Event("updatefound"));
              worker.dispatchEvent(new Event("statechange"));
            }, 0);
            return registro;
          },
        }),
      });
    });
    await page.goto(`${servidor.url}?tela=aviso-pwa&tema=${tema}`);
    const aviso = page.getByRole("status").filter({ hasText: "Versão nova do aplicativo" });
    await verificar(aviso).toHaveCount(1);
    await conferirAvisoComAcao(aviso, "Atualizar");
    await aviso.getByRole("button", { name: acao, exact: true }).tap();
    await verificar(aviso).not.toBeAttached();
    expect(await page.locator("body").getAttribute("data-worker")).toBe(
      acao === "Atualizar" ? "pular-espera" : null,
    );
  } finally {
    await page.close();
  }
});

it("não anuncia a primeira instalação e avisa sobre uma atualização na mesma aba", async () => {
  const page = await pagina(320, "light");
  try {
    await page.addInitScript(() => {
      type WorkerFalso = EventTarget & {
        state: string;
        postMessage: (dado: { tipo: string }) => void;
      };
      const criarWorker = (): WorkerFalso =>
        Object.assign(new EventTarget(), {
          state: "installing",
          postMessage: (dado: { tipo: string }) => {
            document.body.setAttribute("data-worker", dado.tipo);
          },
        });
      const primeiro = criarWorker();
      const segundo = criarWorker();
      const registro = Object.assign(new EventTarget(), {
        installing: null as WorkerFalso | null,
        active: null as WorkerFalso | null,
      });
      const servico = Object.assign(new EventTarget(), {
        controller: null as WorkerFalso | null,
        registrou: false,
        register: async () => {
          servico.registrou = true;
          return registro;
        },
      });
      Object.defineProperty(navigator, "serviceWorker", { value: servico });
      Object.defineProperty(window, "pwaTeste", {
        value: {
          get registrou() {
            return servico.registrou;
          },
          iniciarPrimeiraInstalacao() {
            registro.installing = primeiro;
            registro.dispatchEvent(new Event("updatefound"));
            // No WebKit, a ativação pode definir o controlador antes de "installed".
            servico.controller = primeiro;
            registro.active = primeiro;
            primeiro.state = "installed";
            primeiro.dispatchEvent(new Event("statechange"));
            servico.dispatchEvent(new Event("controllerchange"));
          },
          iniciarAtualizacao() {
            registro.installing = segundo;
            registro.dispatchEvent(new Event("updatefound"));
            segundo.state = "installed";
            segundo.dispatchEvent(new Event("statechange"));
          },
        },
      });
    });
    await page.goto(`${servidor.url}?tela=aviso-pwa&tema=light`);
    await page.waitForFunction(
      () => (window as unknown as { pwaTeste: { registrou: boolean } }).pwaTeste.registrou,
    );
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    const controle = (metodo: "iniciarPrimeiraInstalacao" | "iniciarAtualizacao") =>
      page.evaluate((nome) => {
        const alvo = window as unknown as {
          pwaTeste: Record<string, (() => void) | boolean>;
        };
        (alvo.pwaTeste[nome] as () => void)();
      }, metodo);
    const aviso = page.getByRole("status").filter({ hasText: "Versão nova do aplicativo" });

    await controle("iniciarPrimeiraInstalacao");
    await verificar(aviso).toHaveCount(0);

    await controle("iniciarAtualizacao");
    await verificar(aviso).toHaveCount(1);
    await conferirAvisoComAcao(aviso, "Atualizar");
    await aviso.getByRole("button", { name: "Atualizar", exact: true }).tap();
    await verificar(aviso).not.toBeAttached();
    expect(await page.locator("body").getAttribute("data-worker")).toBe("pular-espera");
  } finally {
    await page.close();
  }
});

it("a Chamada marca a falta pelo nome ou pelo F, e só o P devolve a presença", async () => {
  const page = await pagina();
  try {
    await page.route("**/api/**", (rota) =>
      rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } }),
    );
    await page.goto(`${servidor.url}?tela=chamada-marcas`);
    const nome = page.getByRole("button", { name: /^Aluno teste:/ });
    const presente = page.getByRole("button", { name: "Presente: Aluno teste" });
    const falta = page.getByRole("button", { name: "Falta: Aluno teste" });
    const justificada = page.getByRole("button", { name: "Falta justificada: Aluno teste" });
    const motivo = page.getByRole("combobox", { name: "Justificativa da falta de Aluno teste" });
    const listaDeMotivos = page.getByRole("listbox", { includeHidden: true });
    const escolher = async (opcao: string) => {
      await motivo.tap();
      await page.getByRole("option", { name: opcao }).tap();
      await verificar(listaDeMotivos).not.toBeAttached();
    };

    await verificar(page.locator("[data-numero]")).toHaveText("01");
    await verificar(page.getByRole("button", { name: "FJ" })).toHaveCount(0);
    for (const botao of [presente, falta]) await conferirAlvoDeToque(botao);

    await nome.getByText("Aluno teste", { exact: true }).tap();
    await verificar(falta).toHaveAttribute("aria-pressed", "true");
    // A justificativa é opcional: o campo aparece abaixo do aluno, sem abrir as opções.
    await verificar(motivo).toHaveText("Sem justificativa");
    await page.waitForTimeout(300);
    await verificar(listaDeMotivos).not.toBeAttached();
    // O toque repetido recolhe o campo e mantém a falta.
    await nome.press("Space");
    await verificar(motivo).toHaveCount(0);
    await verificar(nome).toHaveAttribute("aria-pressed", "true");
    await verificar(nome).toContainText("Sem justificativa");
    await falta.tap();
    await escolher("Atestado");
    await verificar(justificada).toHaveAttribute("aria-pressed", "true");
    await verificar(nome).toHaveAccessibleName(/: falta justificada, Atestado\./);
    await justificada.tap();
    await verificar(motivo).toHaveCount(0);
    await verificar(nome).toContainText("Atestado");
    await justificada.tap();
    await escolher("Sem justificativa");
    await verificar(falta).toHaveAttribute("aria-pressed", "true");

    await escolher("Atestado");
    await presente.tap();
    await verificar(presente).toHaveAttribute("aria-pressed", "true");
    await verificar(motivo).toHaveCount(0);
    // Uma falta nova não herda a justificativa da que foi desfeita.
    await falta.tap();
    await verificar(motivo).toHaveText("Sem justificativa");
  } finally {
    await page.close();
  }
});

it("o Resumo reúne os filtros da lista e fechá-lo volta a mostrar todos", async () => {
  const page = await pagina();
  try {
    await page.route("**/api/**", (rota) =>
      rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } }),
    );
    await page.goto(`${servidor.url}?tela=chamada-seletores`);
    const lista = page.getByRole("region", { name: "Alunos", exact: true });
    const alunos = lista.getByRole("listitem");
    const resumo = lista.getByRole("button", { name: "Resumo", exact: true });
    const filtros = lista.getByRole("group", { name: "Mostrar na lista" });
    const filtro = (nome: RegExp) => filtros.getByRole("button", { name: nome });
    await verificar(lista.getByText("1 presente", { exact: true })).toBeVisible();
    await verificar(alunos).toHaveCount(1);
    await verificar(filtros).toHaveCount(0);
    // Com o seletor de turma na tela, o título fica só para o leitor de tela.
    const titulo = page.getByRole("heading", { name: "1º ano A", exact: true });
    expect((await titulo.boundingBox())?.height).toBeLessThanOrEqual(1);

    await resumo.tap();
    await verificar(resumo).toHaveAttribute("aria-expanded", "true");
    await verificar(filtros.getByRole("button")).toHaveCount(4);
    await verificar(filtro(/Faltas/)).toHaveAttribute("aria-pressed", "true");
    await verificar(lista.getByText("Ninguém faltou.", { exact: true })).toBeVisible();
    await filtro(/Presentes/).tap();
    // A falta tira o aluno do filtro Presentes, e nenhuma lista fica aberta.
    await page.getByRole("button", { name: "Falta: Aluno teste" }).tap();
    await verificar(alunos).toHaveCount(0);
    await verificar(lista.getByText("Nenhum presente.", { exact: true })).toBeVisible();
    await verificar(page.getByRole("listbox")).toHaveCount(0);
    await verificar(lista.getByText("0 presentes, 1 falta", { exact: true })).toBeVisible();
    await filtro(/Faltas/).tap();
    await verificar(alunos).toHaveCount(1);
    await filtro(/Justificadas/).tap();
    await verificar(lista.getByText("Nenhuma falta justificada.")).toBeVisible();
    await resumo.tap();
    await verificar(filtros).toHaveCount(0);
    await verificar(alunos).toHaveCount(1);
  } finally {
    await page.close();
  }
});

it.each(["chamada-meio-dia", "chamada-dois-turnos"])(
  "a lista representa o dia inteiro em %s",
  async (tela) => {
    const page = await pagina();
    try {
      await page.route("**/api/**", (rota) =>
        rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } }),
      );
      await page.goto(`${servidor.url}?tela=${tela}`);
      await verificar(page.getByRole("heading", { name: "1º ano A", exact: true })).toBeVisible();
      await verificar(page.locator("[data-marcar-falta]")).toHaveCount(1);
    } finally {
      await page.close();
    }
  },
);

const registroSeduc = {
  id: "registro",
  alunoId: "aluno",
  alunoNome: "Aluno sintético",
  dia: "2026-11-25",
  turmaId: "turma",
  turmaNome: "1º ano A",
  registradoSeduc: false,
  registradoSeducEm: null,
  registradoSeducPorNome: null,
  revisao: 1,
  criadoEm: "2026-11-25T12:00:00Z",
  atualizadoEm: "2026-11-25T12:00:00Z",
  turno: null,
  aulas: [1],
  observacao: null,
};

it("o Painel conta só registros elegíveis da Parcial e encaminha o dia escolhido", async () => {
  const page = await pagina();
  try {
    await page.route("**/api/**", (rota) => {
      const url = new URL(rota.request().url());
      const dia = url.searchParams.get("dia");
      const integral = { ...registroSeduc, id: "integral", alunoId: "a", tipo: "DIA_INTEIRO", dia };
      const saida = {
        ...registroSeduc,
        id: "saida",
        alunoId: "b",
        tipo: "SAIDA",
        dia,
        horario: "09:30",
        assinatura: "sintetica",
        aulasConferiveis: true,
        revisaoSeduc: 0,
      };
      const chamada = {
        ...registroSeduc,
        tipo: "CHAMADA",
        dia,
        descricao: "Frequência diária",
        justificativas: [],
        revisaoSeduc: 0,
      };
      if (url.pathname === "/api/frequencias-personalizadas") {
        return rota.fulfill({
          json: {
            registros:
              dia === "2026-11-24"
                ? [integral, saida]
                : [
                    integral,
                    saida,
                    { ...chamada, id: "presente", alunoId: "c", marca: "P" },
                    { ...chamada, id: "falta-parcial", alunoId: "d", marca: "S" },
                    { ...registroSeduc, id: "ajuste", alunoId: "e", tipo: "AULAS", dia },
                    {
                      ...chamada,
                      id: "confirmado",
                      alunoId: "f",
                      marca: "FJ",
                      registradoSeduc: true,
                    },
                  ],
          },
        });
      }
      if (url.pathname === "/api/frequencias-parciais") {
        return rota.fulfill({ json: { registros: [integral] } });
      }
      return rota.fulfill({ json: { frequencias: [], saidas: [] } });
    });
    await page.goto(`${servidor.url}?tela=painel-diario`);
    const cartao = page.getByRole("region", { name: "Pendências", exact: true });
    const enviar = cartao.getByRole("button", { name: /para enviar à Seduc/ });
    const semana = page.getByRole("group", { name: "Dia da semana" });
    const dias = page.getByRole("status", { name: "Dias encaminhados à Parcial" });
    await verificar(enviar).toHaveText("3 registros para enviar à SeducChamada Parcial");
    await enviar.tap();
    await verificar(dias).toHaveText("2026-11-25");
    await semana.getByRole("button", { name: /^terça, 24 de novembro/i }).tap();
    await verificar(enviar).toHaveText("1 registro para enviar à SeducChamada Parcial de 24/11");
    await enviar.tap();
    await verificar(dias).toHaveText("2026-11-25, 2026-11-24");
    await semana.getByRole("button", { name: /^quarta, 25 de novembro/i }).tap();
    await verificar(enviar).toContainText("3 registros");
    await enviar.tap();
    await verificar(dias).toHaveText("2026-11-25, 2026-11-24, 2026-11-25");
  } finally {
    await page.close();
  }
});

it.each([false, true])(
  "o Painel não estima pendências sem leitura canônica (consulta: %s)",
  async (somenteConsulta) => {
    const page = await pagina();
    try {
      const consultas: string[] = [];
      await page.route("**/api/**", (rota) => {
        const caminho = new URL(rota.request().url()).pathname;
        if (caminho === "/api/frequencias-personalizadas") {
          consultas.push(caminho);
          return rota.fulfill({ status: 403, json: { error: "Leitura indisponível." } });
        }
        if (caminho === "/api/frequencias-parciais") {
          consultas.push(caminho);
          return rota.fulfill({ json: { registros: [{ ...registroSeduc, tipo: "AULAS" }] } });
        }
        return rota.fulfill({ json: { frequencias: [], saidas: [] } });
      });
      const resposta = somenteConsulta
        ? null
        : page.waitForResponse(
            (r) => new URL(r.url()).pathname === "/api/frequencias-personalizadas",
          );
      await page.goto(`${servidor.url}?tela=painel-diario${somenteConsulta ? "&consulta" : ""}`);
      await resposta;
      await verificar(page.getByRole("region", { name: "Quarta-feira (hoje)" })).toBeVisible();
      await verificar(page.getByRole("region", { name: "Pendências" })).toHaveCount(0);
      expect(consultas).toEqual(somenteConsulta ? [] : ["/api/frequencias-personalizadas"]);
    } finally {
      await page.close();
    }
  },
);

it.each(["2026-11", "2026-10"])(
  "o Painel distingue carregamento e erro com o mês %s já lido",
  async (mes) => {
    const page = await pagina();
    let liberar = () => {};
    const leitura = new Promise<void>((resolver) => {
      liberar = resolver;
    });
    try {
      await page.route("**/api/**", async (rota) => {
        const url = new URL(rota.request().url());
        if (url.pathname === "/api/frequencias" && url.searchParams.get("de") === "2026-11-23") {
          await leitura;
          return rota.fulfill({ status: 503, json: { error: "Leitura indisponível." } });
        }
        return rota.fulfill({ json: { registros: [], frequencias: [], saidas: [] } });
      });
      await page.goto(`${servidor.url}?tela=painel-diario&mes=${mes}`);
      const painel = page.getByRole("region", { name: "Painel de frequência" });
      const hoje = painel.getByRole("region", { name: "Quarta-feira (hoje)" });
      const carregando = painel.getByText("Carregando a semana...");
      await verificar(painel).toHaveAttribute("aria-busy", "true");
      // As chamadas do mês corrente, já lidas pelo aplicativo, respondem antes da semana.
      const lido = mes === "2026-11";
      await verificar(hoje).toHaveCount(lido ? 1 : 0);
      await verificar(carregando).toHaveCount(lido ? 0 : 1);
      liberar();
      await verificar(painel.getByRole("alert")).toContainText("Leitura indisponível.");
      await verificar(painel).toHaveAttribute("aria-busy", "false");
      // A falha não vira "nenhuma chamada" nem deixa a tela carregando para sempre.
      await verificar(hoje).toHaveCount(lido ? 1 : 0);
      await verificar(carregando).toHaveCount(0);
      await verificar(painel.getByText("Nenhuma chamada salva")).toHaveCount(lido ? 1 : 0);
    } finally {
      liberar();
      await page.close();
    }
  },
);

async function medirContraste(marca: Locator) {
  return marca.evaluate(async (el) => {
    // A atualização do estado é confirmada antes de esperar a pintura e a transição.
    await new Promise<void>((resolver) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolver()));
    });
    await Promise.all(el.getAnimations().map((animacao) => animacao.finished));
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("Canvas indisponível");
    const lum = (...cores: string[]) => {
      ctx.clearRect(0, 0, 1, 1);
      for (const cor of cores) {
        ctx.fillStyle = cor;
        ctx.fillRect(0, 0, 1, 1);
      }
      return Array.from(ctx.getImageData(0, 0, 1, 1).data)
        .slice(0, 3)
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((total, v, i) => total + v * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);
    };
    const razao = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const { color, backgroundColor, borderTopColor, borderTopWidth, borderTopStyle } =
      getComputedStyle(el);
    const fundos: string[] = [];
    for (let pai = el.parentElement; pai; pai = pai.parentElement) {
      fundos.unshift(getComputedStyle(pai).backgroundColor);
    }
    const trilho = lum(...fundos);
    const fundo = lum(...fundos, backgroundColor);
    return {
      texto: razao(lum(color), fundo),
      superficie: razao(trilho, fundo),
      contorno:
        parseFloat(borderTopWidth) >= 1 && borderTopStyle === "solid"
          ? razao(trilho, lum(...fundos, backgroundColor, borderTopColor))
          : 1,
    };
  });
}

it.each(["light", "dark"] as const)(
  "a largura da Chamada não muda entre a semana e a lista do dia (%s)",
  async (tema) => {
    const page = await pagina(390, tema);
    const gravacoes: string[] = [];
    try {
      const fontes = process.env.FONTES_LARGURA_SEMANA;
      if (fontes) {
        for (const fonte of ["instrument", "wix"]) {
          await page.route(`**/fonte-semana-${fonte}.woff2`, (rota) =>
            rota.fulfill({ path: `${fontes}/${fonte}.woff2`, contentType: "font/woff2" }),
          );
        }
      }
      const frequencias = [11, 12].map((dia) => ({
        dia: `2026-12-${dia}`,
        turmaId: "turma",
        revisao: 1,
        atualizadoEm: "2026-12-13T10:00:00Z",
        atualizadoPorNome: "Conta sintética",
        alunos: ["aluno"],
        faltas: [],
      }));
      await page.route("**/api/**", (rota) => {
        const pedido = rota.request();
        if (pedido.method() !== "GET") gravacoes.push(pedido.method());
        const url = new URL(pedido.url());
        const dia = url.searchParams.get("dia");
        return rota.fulfill({
          json: {
            frequencias:
              url.pathname === "/api/frequencias"
                ? frequencias.filter((registro) => dia === null || registro.dia === dia)
                : [],
            alertas: [],
            registros: [],
            saidas: [],
            entradas: [],
            resumo: null,
          },
        });
      });
      await page.goto(`${servidor.url}?tela=chamada-largura-semana&tema=${tema}`);
      if (fontes) {
        await page.addStyleTag({
          content: `
            @font-face { font-family: InstrumentQA; src: url('/fonte-semana-instrument.woff2'); font-weight: 400 700; }
            @font-face { font-family: WixQA; src: url('/fonte-semana-wix.woff2'); font-weight: 600 700; }
            html { --font-instrument: InstrumentQA; --font-wix: WixQA; }
          `,
        });
        for (const fonte of ["400 14px InstrumentQA", "600 18px WixQA"]) {
          expect(
            await page.evaluate(async (css) => (await document.fonts.load(css))[0]?.status, fonte),
          ).toBe("loaded");
        }
      }
      const chamada = page.getByRole("region", { name: "Fazer chamada", exact: true });
      const resumo = chamada.getByRole("region", { name: "Resumo da semana", exact: true });
      await verificar(resumo).toHaveAttribute("aria-busy", "false");
      await verificar(resumo.getByText("Somente leitura", { exact: true })).toBeVisible();
      await verificar(resumo.getByText("2 presentes", { exact: true })).toBeVisible();
      const lista = chamada.getByRole("region", { name: "Alunos", exact: true });
      const campoDaData = (rotulo: RegExp) => chamada.getByRole("button", { name: rotulo });
      async function bordas(alvo: Locator) {
        const caixa = await alvo.boundingBox();
        if (!caixa) throw new Error("Cartão da Chamada ausente");
        return { esquerda: caixa.x, direita: caixa.x + caixa.width, largura: caixa.width };
      }
      const larguras = [320, 390, 768, 1024, 1440];
      const pasta = process.env.CAPTURAS_LARGURA_SEMANA;
      const medir = async (conteudo: Locator, data: RegExp, modo: "semana" | "dia") => {
        const medidas = new Map<
          number,
          { cartao: Awaited<ReturnType<typeof bordas>>; data: Awaited<ReturnType<typeof bordas>> }
        >();
        for (const largura of larguras) {
          await page.setViewportSize({ width: largura, height: 844 });
          await verificar(conteudo).toBeVisible();
          medidas.set(largura, {
            cartao: await bordas(conteudo),
            data: await bordas(campoDaData(data)),
          });
          expect
            .soft(await page.evaluate(() => document.documentElement.scrollWidth))
            .toBe(largura);
          if (pasta && [320, 390, 1024, 1440].includes(largura)) {
            await page.screenshot({ path: `${pasta}/${modo}-${tema}-${largura}.png` });
          }
        }
        return medidas;
      };
      const semanal = await medir(resumo, /^Resumo da semana:/, "semana");
      await page.setViewportSize({ width: 390, height: 844 });
      await campoDaData(/^Resumo da semana:/).tap();
      const calendario = page.getByRole("dialog", { name: "Resumo da semana", exact: true });
      await calendario.locator('[data-dia="2026-12-12"]').tap();
      await verificar(lista.getByText("Aluno teste", { exact: true })).toBeVisible();
      const diario = await medir(lista, /^Data da chamada:/, "dia");
      await page.setViewportSize({ width: 390, height: 844 });
      await campoDaData(/^Data da chamada:/).tap();
      await page
        .getByRole("dialog", { name: "Data da chamada", exact: true })
        .getByRole("button", { name: "Hoje", exact: true })
        .tap();
      await verificar(resumo).toHaveAttribute("aria-busy", "false");
      await verificar(lista).toHaveCount(0);
      expect(gravacoes).toEqual([]);
      for (const largura of larguras) {
        const semana = semanal.get(largura);
        const dia = diario.get(largura);
        if (!semana || !dia) throw new Error(`Medições ausentes a ${largura} px`);
        for (const alvo of ["cartao", "data"] as const) {
          for (const borda of ["esquerda", "direita"] as const) {
            expect
              .soft(semana[alvo][borda], `${alvo}: ${borda} a ${largura} px`)
              .toBeCloseTo(dia[alvo][borda], 0);
          }
        }
        if (largura < TOKENS_LAYOUT.breakpoints.lg) {
          expect
            .soft(semana.cartao.largura, `largura útil a ${largura} px`)
            .toBe(largura - (largura < TOKENS_LAYOUT.breakpoints.sm ? 32 : 48));
        }
      }
    } finally {
      await page.close();
    }
  },
);

it.each(["light", "dark"] as const)("a barra de salvar cabe na tela (%s)", async (tema) => {
  const fontes = process.env.FONTES_SALVAR;
  async function abrir(largura: number) {
    const page = await pagina(largura, tema);
    const gravacoes: string[] = [];
    await page.route("**/api/**", (rota) => {
      const pedido = rota.request();
      if (pedido.method() !== "GET") gravacoes.push(pedido.method());
      return rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } });
    });
    await page.goto(`${servidor.url}?tela=chamada-marcas&tema=${tema}`);
    if (fontes) {
      await page.route("**/fonte-salvar-instrument.woff2", (rota) =>
        rota.fulfill({ path: `${fontes}/instrument.woff2`, contentType: "font/woff2" }),
      );
      await page.addStyleTag({
        content: `
          @font-face { font-family: InstrumentQA; src: url('/fonte-salvar-instrument.woff2'); font-weight: 400 700; }
          html { --font-instrument: InstrumentQA; }
        `,
      });
      expect(
        await page.evaluate(
          async () => (await document.fonts.load("600 13px InstrumentQA"))[0]?.status,
        ),
      ).toBe("loaded");
    }
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    return { page, gravacoes };
  }

  for (const largura of [320, 390, 1440]) {
    const { page } = await abrir(largura);
    try {
      const barra = page.locator('footer[aria-label="Barra de salvamento"]');
      const salvar = barra.getByRole("button", { name: "Salvar chamada", exact: true });
      await verificar(barra).toBeVisible();
      await verificar(salvar).toBeVisible();
      await verificar(salvar).toBeEnabled();
      const caixa = await salvar.boundingBox();
      const situacao = await barra
        .getByText("Chamada não iniciada", { exact: true })
        .evaluate((el) => {
          const texto = document.createRange();
          texto.selectNodeContents(el);
          return texto.getBoundingClientRect().toJSON() as DOMRect;
        });
      if (!caixa) throw new Error("Barra de salvamento ausente");
      expect.soft(caixa.height, `altura visível a ${largura} px`).toBe(44);
      expect.soft(caixa.x + caixa.width).toBeLessThanOrEqual(largura);
      expect.soft(situacao.right, `situação a ${largura} px`).toBeLessThanOrEqual(caixa.x);
      // Uma linha só, com o rótulo inteiro.
      expect.soft(await salvar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    } finally {
      await page.close();
    }
  }

  const { page, gravacoes } = await abrir(390);
  try {
    const barra = page.locator('footer[aria-label="Barra de salvamento"]');
    const salvar = barra.getByRole("button", { name: "Salvar chamada", exact: true });
    await page.getByRole("button", { name: "Falta: Aluno teste", exact: true }).tap();
    await verificar(barra.getByRole("button", { name: "Descartar", exact: true })).toBeVisible();
    const pasta = process.env.CAPTURAS_SALVAR;
    if (pasta) {
      await page.mouse.move(0, 0);
      await barra.screenshot({ path: `${pasta}/chamada-${tema}.png` });
    }
    await conferirAlvoDeToque(salvar);
    const alvo = await salvar.boundingBox();
    if (!alvo) throw new Error("Salvar não está visível");
    // O ponto fica fora da pintura de 44 px, mas dentro do alvo de 48 px.
    await page.touchscreen.tap(alvo.x + alvo.width / 2, alvo.y + alvo.height / 2 + 23);
    const revisao = page.getByRole("alertdialog", { name: "Salvar a chamada?", exact: true });
    await verificar(revisao).toBeVisible();
    await page.keyboard.press("Escape");
    await verificar(revisao).toBeHidden();
    await verificar(salvar).toBeFocused();
    expect(gravacoes).toEqual([]);
  } finally {
    await page.close();
  }
});

it.each(["light", "dark"] as const)(
  "a Chamada distingue P selecionado do trilho em %s",
  async (tema) => {
    const page = await pagina(390, tema);
    try {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.route("**/api/**", (rota) =>
        rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } }),
      );
      await page.goto(`${servidor.url}?tela=chamada-marcas&tema=${tema}`);
      const presente = page.getByRole("button", { name: "Presente: Aluno teste", exact: true });
      await verificar(presente).toHaveAttribute("aria-pressed", "true");
      const marcado = await medirContraste(presente);
      expect(marcado.texto).toBeGreaterThanOrEqual(4.5);
      expect(Math.max(marcado.superficie, marcado.contorno)).toBeGreaterThanOrEqual(3);
      await page.getByRole("button", { name: "Falta: Aluno teste", exact: true }).click();
      await verificar(presente).toHaveAttribute("aria-pressed", "false");
      const desmarcado = await medirContraste(presente);
      expect(Math.max(desmarcado.superficie, desmarcado.contorno)).toBeLessThan(3);
    } finally {
      await page.close();
    }
  },
);

it.each(["light", "dark"] as const)(
  "a Chamada salva mostra a marca com contraste em %s",
  async (tema) => {
    const page = await pagina(390, tema);
    try {
      await page.route("**/api/**", (rota) =>
        rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } }),
      );
      await page.route("**/api/frequencias?dia=2026-11-25", (rota) =>
        rota.fulfill({
          json: {
            frequencias: [
              {
                dia: "2026-11-25",
                turmaId: "turma",
                revisao: 1,
                atualizadoEm: "2026-11-25T12:00:00Z",
                atualizadoPorNome: "Conta sintética",
                faltas: [],
                alunos: ["aluno"],
              },
            ],
          },
        }),
      );
      await page.goto(`${servidor.url}?tela=chamada-marcas&tema=${tema}`);
      await verificar(page.getByRole("button", { name: "Editar", exact: true })).toBeVisible();
      await verificar(
        page.getByRole("button", { name: /^Aluno teste: presente\.$/ }),
      ).toBeDisabled();
      await verificar(page.getByRole("button", { name: /^(Presente|Falta):/ })).toHaveCount(0);
      const marca = page.getByTitle("Presente", { exact: true });
      await verificar(marca).toHaveText("P");
      expect((await medirContraste(marca)).texto).toBeGreaterThanOrEqual(4.5);
    } finally {
      await page.close();
    }
  },
);

it.each(["light", "dark"] as const)(
  "a Chamada destaca F e FJ com contraste em %s",
  async (tema) => {
    const page = await pagina(390, tema);
    try {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.route("**/api/**", (rota) =>
        rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } }),
      );
      await page.goto(`${servidor.url}?tela=chamada-marcas&tema=${tema}`);
      await page
        .getByRole("button", { name: /^Aluno teste:.*marcar falta/ })
        .click({ timeout: 3000 });
      const conferirMarca = async (estado: "F" | "FJ") => {
        const marca = page.getByRole("button", {
          name: estado === "F" ? /^Falta:/ : /^Falta justificada:/,
        });
        await verificar(marca).toBeVisible();
        await verificar(marca).toHaveAttribute("aria-pressed", "true");
        const { texto, superficie } = await medirContraste(marca);
        expect(texto).toBeGreaterThanOrEqual(4.5);
        expect(superficie).toBeGreaterThanOrEqual(3);
      };
      await conferirMarca("F");
      await page.getByRole("combobox", { name: "Justificativa da falta de Aluno teste" }).click();
      await page.getByRole("option", { name: "Atestado" }).click();
      await verificar(
        page.getByRole("button", { name: /^Aluno teste: falta justificada/ }),
      ).toHaveAttribute("aria-pressed", "true");
      await conferirMarca("FJ");
      await verificar(page.getByRole("button", { name: /^Falta justificada:/ })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    } finally {
      await page.close();
    }
  },
);

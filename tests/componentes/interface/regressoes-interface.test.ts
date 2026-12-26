// Confere datas, avisos, Sobre e marcações nas superfícies reais, sem banco.
import { expect as verificar, type Browser, type Locator } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { TOKENS_LAYOUT } from "@/theme/layout";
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
    const inicial = page.getByRole("button", { name: /^Data inicial da consulta:/ });
    const final = page.getByRole("button", { name: /^Data final da consulta:/ });
    const controles = modo === "Período personalizado" ? [inicial, final] : [inicial];
    const campo = await seletor.boundingBox();
    if (!campo) throw new Error("Campo de consulta ausente");
    for (const controle of controles) {
      const medida = await controle.boundingBox();
      expect(medida?.width).toBeGreaterThanOrEqual(
        width < TOKENS_LAYOUT.breakpoints.sm ? campo.width - 1 : 180,
      );
      expect(medida?.height).toBeGreaterThanOrEqual(44);
      expect(medida?.height).toBeLessThanOrEqual(60);
      await controle.tap();
      const painel = page.getByRole("dialog", { name: /Data (inicial|final) da consulta/ });
      await verificar(painel.getByRole("button", { name: /^1 de novembro/ })).toBeFocused();
      await page.keyboard.press("Escape");
      await verificar(painel).not.toBeAttached();
      await verificar(controle).toBeFocused();
    }
    await inicial.tap();
    const painel = page.getByRole("dialog", { name: "Data inicial da consulta" });
    await painel.getByRole("button", { name: "Mês anterior" }).tap();
    await painel.getByRole("button", { name: /^31 de outubro/ }).tap();
    await verificar(inicial).toHaveAccessibleName(/31\/10/);
  } finally {
    await page.close();
  }
});

it.each([
  [320, "light"],
  [320, "dark"],
  [390, "light"],
  [390, "dark"],
] as const)("a Chamada alinha os seletores a %i px em %s", async (largura, tema) => {
  const page = await pagina(largura, tema);
  try {
    const dia = "2026-11-25";
    await page.route("**/api/**", (rota) => {
      const url = new URL(rota.request().url());
      const frequencias =
        url.pathname === "/api/frequencias" && url.searchParams.get("dia") === dia
          ? [
              {
                dia,
                turmaId: "turma",
                revisao: 1,
                atualizadoEm: "2026-11-25T12:00:00Z",
                atualizadoPorNome: "Conta sintética",
                faltas: [],
                alunos: ["aluno"],
              },
            ]
          : [];
      return rota.fulfill({ json: { frequencias, alertas: [], resumo: null } });
    });
    await page.goto(`${servidor.url}?tela=chamada-seletores&tema=${tema}`);
    const grupo = page.getByRole("group", { name: "Turma atual", exact: true });
    const turma = grupo.getByRole("button", { name: "Turmas", exact: true });
    const data = page.getByRole("button", { name: /^Data da chamada:/ });
    const seguinte = page.getByRole("button", { name: "Dia seguinte", exact: true });
    const anterior = page.getByRole("button", { name: "Dia anterior", exact: true });
    const conferir = async (percentual: string) => {
      // O percentual segue na descrição; ao lado do seletor não há mais selo.
      await verificar(turma).toHaveAccessibleDescription(
        new RegExp(`Progresso geral do dia: ${percentual},`),
      );
      await verificar(
        grupo.getByText(percentual, { exact: true }).filter({ visible: true }),
      ).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const [a, b, c, d] = await Promise.all(
        [turma, data, anterior, seguinte].map((alvo) => alvo.boundingBox()),
      );
      if (!a || !b || !c || !d) throw new Error("Controles da chamada sem geometria");
      // O seletor vai da borda da seta anterior à borda da seta seguinte.
      expect(Math.abs(a.x - c.x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(a.x + a.width - d.x - d.width)).toBeLessThanOrEqual(0.5);
      for (const caixa of [a, b, d]) expect(caixa.height).toBeGreaterThanOrEqual(48);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(largura);
    };
    await conferir("100%");
    await anterior.tap();
    await verificar(data).toHaveAccessibleName(/24\/11\/2026/);
    await conferir("0%");
    await seguinte.tap();
    await verificar(data).toHaveAccessibleName(/25\/11\/2026/);
    await conferir("100%");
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
    const caixa = await botao.boundingBox();
    expect(caixa?.height).toBeGreaterThanOrEqual(48);
    expect(caixa?.width).toBeGreaterThanOrEqual(48);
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
            const cabecalho = el.querySelector(".MuiDialogTitle-root")?.getBoundingClientRect();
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

it("a Chamada alterna a falta por toque na faixa e no nome, sem apagar FJ", async () => {
  const page = await pagina();
  try {
    await page.route("**/api/**", (rota) =>
      rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } }),
    );
    await page.goto(`${servidor.url}?tela=chamada-marcas`);
    const nome = page.getByRole("button", { name: /^Aluno teste:/ });
    const textoNome = nome.getByText("Aluno teste", { exact: true });
    const presente = page.getByRole("button", { name: "Presente: Aluno teste" });
    const falta = page.getByRole("button", { name: "Falta: Aluno teste" });
    const justificada = page.getByRole("button", { name: "Falta justificada: Aluno teste" });
    const motivo = page.getByRole("combobox", { name: "Justificativa da falta de Aluno teste" });
    const faixa = page.locator("[data-faixa-toque]");
    const tocarMargem = async () => {
      await faixa.scrollIntoViewIfNeeded();
      const caixa = await faixa.boundingBox();
      if (!caixa) throw new Error("Faixa de marcação ausente");
      await page.touchscreen.tap(caixa.x + 3, caixa.y + caixa.height / 2);
    };
    const tocarNome = async () => {
      await textoNome.scrollIntoViewIfNeeded();
      const caixa = await textoNome.boundingBox();
      if (!caixa) throw new Error("Nome do aluno ausente");
      await page.touchscreen.tap(caixa.x + caixa.width / 2, caixa.y + caixa.height / 2);
    };

    await verificar(nome).toBeEnabled();
    await tocarMargem();
    await verificar(falta).toHaveAttribute("aria-pressed", "true");
    await tocarNome();
    await verificar(presente).toHaveAttribute("aria-pressed", "true");
    await nome.press("Space");
    await verificar(falta).toHaveAttribute("aria-pressed", "true");
    await verificar(page.locator("[data-numero]")).toHaveText("01");
    await verificar(page.getByRole("button", { name: "FJ" })).toHaveCount(0);
    await motivo.tap();
    await page.getByRole("option", { name: "Atestado" }).tap();
    await verificar(page.getByRole("listbox", { includeHidden: true })).not.toBeAttached();
    await verificar(justificada).toHaveAttribute("aria-pressed", "true");

    await tocarMargem();
    await tocarNome();
    await verificar(justificada).toHaveAttribute("aria-pressed", "true");
    await verificar(motivo).toHaveText("Atestado");
    // A letra F leva ao campo sem abrir a lista; "Sem justificativa" devolve a falta comum.
    await justificada.tap();
    await verificar(motivo).toBeFocused();
    await verificar(page.getByRole("listbox")).toHaveCount(0);
    await motivo.tap();
    await page.getByRole("option", { name: "Sem justificativa" }).tap();
    await verificar(page.getByRole("listbox", { includeHidden: true })).not.toBeAttached();
    await verificar(falta).toHaveAttribute("aria-pressed", "true");
    await presente.tap();
    await verificar(presente).toHaveAttribute("aria-pressed", "true");
    // De presente, a letra F só marca a falta; a justificativa espera no campo abaixo.
    await falta.tap();
    await verificar(falta).toHaveAttribute("aria-pressed", "true");
    await verificar(motivo).toBeVisible();
    await page.waitForTimeout(300);
    await verificar(page.getByRole("listbox", { includeHidden: true })).not.toBeAttached();
    await presente.tap();
    await verificar(presente).toHaveAttribute("aria-pressed", "true");
  } finally {
    await page.close();
  }
});

it("o Resumo reúne os filtros da lista, sem o título repetido quando há seletor de turmas", async () => {
  const page = await pagina();
  try {
    await page.route("**/api/**", (rota) =>
      rota.fulfill({ json: { frequencias: [], alertas: [], resumo: null } }),
    );
    await page.goto(`${servidor.url}?tela=chamada-seletores`);
    const falta = page.getByRole("button", { name: "Falta: Aluno teste" });
    await verificar(falta).toBeEnabled();
    await verificar(page.getByText(/Dia inteiro|exibidos?|começam presentes/)).toHaveCount(0);
    await verificar(page.getByRole("button", { name: /Todos|Faltas/ })).toHaveCount(0);
    const titulo = page.getByRole("heading", { name: "1º ano A", exact: true });
    expect((await titulo.boundingBox())?.height).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: /^Resumo (de hoje|do dia)$/ }).tap();
    const filtros = page.getByRole("group", { name: "Filtrar alunos" });
    const todos = filtros.getByRole("button", { name: /Todos/ });
    const faltas = filtros.getByRole("button", { name: /Faltas/ });
    await verificar(filtros.getByRole("button")).toHaveCount(4);
    await verificar(todos).toHaveAttribute("aria-pressed", "true");
    await filtros.getByRole("button", { name: /Presentes/ }).tap();
    await verificar(page.getByText("Somente presentes", { exact: true })).toBeVisible();
    // A falta tira o aluno do filtro Presentes, e nenhuma lista fica aberta.
    await falta.tap();
    await verificar(page.locator("[data-marcar-falta]")).toHaveCount(0);
    await verificar(page.getByRole("listbox")).toHaveCount(0);
    await faltas.tap();
    await verificar(falta).toHaveAttribute("aria-pressed", "true");
    await todos.tap();
    await verificar(todos).toHaveAttribute("aria-pressed", "true");
    await verificar(page.getByRole("button", { name: "Ver todos", exact: true })).toHaveCount(0);
    if (process.env.CAPTURAS_RESUMO)
      await page.screenshot({ path: `${process.env.CAPTURAS_RESUMO}/resumo.png` });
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

it("o Painel conta só registros elegíveis da Parcial e encaminha o dia do cartão", async () => {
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
    const cartao = page.getByRole("region", { name: "Pendências na Seduc" });
    const revisar = cartao.getByRole("button", { name: /Revisar pendências/ });
    const dias = page.getByRole("status", { name: "Dias encaminhados à Parcial" });
    await verificar(cartao.getByText("3", { exact: true })).toBeVisible();
    await revisar.tap();
    await verificar(dias).toHaveText("2026-11-25");
    await page.getByRole("button", { name: "Dia anterior" }).tap();
    await verificar(cartao.getByText("1", { exact: true })).toBeVisible();
    await revisar.tap();
    await verificar(dias).toHaveText("2026-11-25, 2026-11-24");
    await page.getByRole("button", { name: "Dia seguinte" }).tap();
    await verificar(cartao.getByText("3", { exact: true })).toBeVisible();
    await revisar.tap();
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
      await verificar(
        page.getByText("Nenhum aluno ausente registrado em 25/11/2026"),
      ).toBeVisible();
      await verificar(page.getByRole("region", { name: "Pendências na Seduc" })).toHaveCount(0);
      expect(consultas).toEqual(somenteConsulta ? [] : ["/api/frequencias-personalizadas"]);
    } finally {
      await page.close();
    }
  },
);

it.each(["2026-11", "2026-10"])(
  "o Painel distingue carregamento, erro e vazio em %s",
  async (mes) => {
    const page = await pagina();
    let liberar = () => {};
    const leitura = new Promise<void>((resolver) => {
      liberar = resolver;
    });
    try {
      await page.route("**/api/**", async (rota) => {
        const url = new URL(rota.request().url());
        if (url.pathname === "/api/frequencias" && url.searchParams.get("dia") === "2026-11-25") {
          await leitura;
          return rota.fulfill({ status: 503, json: { error: "Leitura indisponível." } });
        }
        return rota.fulfill({ json: { registros: [], frequencias: [], saidas: [] } });
      });
      await page.goto(`${servidor.url}?tela=painel-diario&mes=${mes}`);
      const graficos = page.getByRole("region", { name: "Gráficos do painel" });
      await verificar(
        graficos.getByText("Consultando alunos ausentes...", { exact: true }),
      ).toBeVisible();
      await verificar(graficos.getByText(/\b0 alunos ausentes|Nenhum aluno ausente/)).toHaveCount(
        0,
      );
      liberar();
      await verificar(
        graficos.getByText("Não foi possível consultar os alunos ausentes."),
      ).toBeVisible();
      await verificar(graficos.getByText(/\b0 alunos ausentes|Nenhum aluno ausente/)).toHaveCount(
        0,
      );
      await verificar(graficos.getByText("Nenhuma chamada salva neste dia")).toHaveCount(0);
      await page.getByRole("button", { name: "Dia anterior" }).tap();
      await verificar(
        graficos.getByText("Nenhum aluno ausente registrado em 24/11/2026"),
      ).toBeVisible();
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
      const lista = chamada.getByRole("list", { name: "Alunos da chamada", exact: true });
      // Medir as bordas pintadas dos cartões, não o recuo interno da lista ou do seletor.
      const cartaoDaData = (rotulo: RegExp) =>
        chamada
          .getByRole("button", { name: rotulo })
          .locator(
            "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' MuiPaper-root ')][1]",
          );
      const cartaoDaLista = lista.locator(
        "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' MuiPaper-root ')][1]",
      );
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
            data: await bordas(cartaoDaData(data)),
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
      await chamada.getByRole("button", { name: "Dia anterior", exact: true }).tap();
      await verificar(lista.getByText("Aluno teste", { exact: true })).toBeVisible();
      const diario = await medir(cartaoDaLista, /^Data da chamada:/, "dia");
      await page.setViewportSize({ width: 390, height: 844 });
      await chamada.getByRole("button", { name: "Voltar para hoje", exact: true }).tap();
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

it.each(["light", "dark"] as const)("Salvar retangular na Chamada (%s)", async (tema) => {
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
      const salvar = barra.getByRole("button", { name: "Salvar", exact: true });
      await verificar(barra).toBeVisible();
      await verificar(salvar).toBeVisible();
      await verificar(salvar).toBeEnabled();
      const caixa = await salvar.boundingBox();
      const rodape = await barra.boundingBox();
      if (!caixa || !rodape) throw new Error("Barra de salvamento ausente");
      expect
        .soft(caixa.width / caixa.height, `proporção a ${largura} px`)
        .toBeGreaterThanOrEqual(2);
      expect.soft(caixa.height, `altura visível a ${largura} px`).toBe(44);
      expect.soft(caixa.x + caixa.width).toBeLessThanOrEqual(largura);
      if (largura >= 1024) expect.soft(caixa.width).toBeCloseTo(rodape.width, 0);
      else expect.soft(caixa.width).toBe(96);
      const { fonte, raio } = await salvar.evaluate((botao) => {
        const estilo = getComputedStyle(botao);
        return { fonte: estilo.fontSize, raio: estilo.borderTopLeftRadius };
      });
      expect.soft(fonte, `fonte a ${largura} px`).toBe("13px");
      expect.soft(raio).toBe("12px");
    } finally {
      await page.close();
    }
  }

  const { page, gravacoes } = await abrir(390);
  try {
    const barra = page.locator('footer[aria-label="Barra de salvamento"]');
    const salvar = barra.getByRole("button", { name: "Salvar", exact: true });
    await page.getByRole("button", { name: "Falta: Aluno teste", exact: true }).tap();
    await verificar(barra.getByRole("button", { name: "Descartar", exact: true })).toBeVisible();
    const pasta = process.env.CAPTURAS_SALVAR;
    if (pasta) {
      await page.mouse.move(0, 0);
      await barra.screenshot({ path: `${pasta}/chamada-${tema}.png` });
    }
    const alcance = await salvar.evaluate((botao) => {
      const { x, y, width, height } = botao.getBoundingClientRect();
      return [-23, 23].map((delta) =>
        botao.contains(document.elementFromPoint(x + width / 2, y + height / 2 + delta)),
      );
    });
    expect(alcance).toEqual([true, true]);
    const alvo = await salvar.boundingBox();
    if (!alvo) throw new Error("Salvar não está visível");
    // O ponto fica fora da pintura de 44 px, mas dentro do alvo de 48 px.
    await page.touchscreen.tap(alvo.x + alvo.width / 2, alvo.y + alvo.height / 2 + 23);
    const revisao = page.getByRole("alertdialog", { name: "Salvar chamada?", exact: true });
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
  "a Chamada distingue P com a edição bloqueada em %s",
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
      await verificar(page.getByRole("button", { name: /^Desbloquear chamada/ })).toBeVisible();
      const presente = page.getByRole("button", { name: "Presente: Aluno teste", exact: true });
      await verificar(presente).toBeDisabled();
      await verificar(presente).toHaveAttribute("aria-pressed", "true");
      const marcado = await medirContraste(presente);
      expect(marcado.texto).toBeGreaterThanOrEqual(4.5);
      expect(Math.max(marcado.superficie, marcado.contorno)).toBeGreaterThanOrEqual(3);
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

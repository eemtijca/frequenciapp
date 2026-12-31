// Verifica a janela de turmas da Chamada: situação do dia, escolha, foco, medidas e cores forçadas.
import { expect, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { afterAll, beforeAll, it } from "vitest";
import { abrirChromium } from "../../apoio/navegador";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";

let servidor: ServidorFixture;
let browser: Browser;
beforeAll(async () => {
  servidor = await criarServidorFixture("tests/componentes/interface/seletor-turma.html");
  browser = await abrirChromium();
});
afterAll(async () => {
  await browser?.close();
  await servidor?.fechar();
});

async function comJanela(
  consulta: string,
  opcoes: BrowserContextOptions,
  acao: (partes: ReturnType<typeof partesDe>) => Promise<void>,
) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ...opcoes });
  try {
    await page.goto(`${servidor.url}?${consulta}`);
    await acao(partesDe(page));
  } finally {
    await page.close();
  }
}

function partesDe(page: Page) {
  const janela = page.getByRole("dialog", { name: "Escolher a turma" });
  return {
    page,
    janela,
    campo: page.getByRole("button", { name: /^Turma da chamada:/ }),
    escolhida: page.getByLabel("Turma escolhida"),
    turma: (nome: string | RegExp) => janela.getByRole("button", { name: nome }),
  };
}

it("reúne as turmas por série, com a situação do dia, e fecha ao escolher", async () => {
  await comJanela("", {}, async ({ campo, janela, turma, escolhida }) => {
    await expect(campo).toHaveAccessibleName("Turma da chamada: 1º ano A");
    await expect(campo).toHaveAttribute("aria-expanded", "false");
    await campo.click();
    await expect(campo).toHaveAttribute("aria-expanded", "true");
    await expect(janela).toHaveAccessibleDescription("Hoje, 11 nov");
    // Cada escola tem as suas séries, e cada série o seu número de turmas.
    for (const [serie, quantas, salvas] of [
      ["1ª série", 3, "1 de 3 salvas"],
      ["2ª série", 5, "1 de 5 salvas"],
      ["Berçário", 1, ""],
    ] as const) {
      const grupo = janela.getByRole("group", { name: `Turmas de ${serie}`, exact: true });
      await expect(grupo.getByRole("button")).toHaveCount(quantas);
      await expect(grupo.getByText(/^\d+ de \d+ salvas?$/)).toHaveText(salvas ? [salvas] : []);
    }
    await expect(turma("1º ano A: Salva")).toHaveAttribute("aria-pressed", "true");
    await expect(turma("1º ano A: Salva")).toBeFocused();
    await expect(turma("Berçário Única: Sem alunos")).toBeEnabled();
    await turma("2º ano B: Pendente").click();
    await expect(janela).toBeHidden();
    await expect(escolhida).toHaveText("2º ano-B");
    await expect(campo).toHaveAccessibleName("Turma da chamada: 2º ano B");
    await expect(campo).toBeFocused();
  });
});

it("Escape ou a própria turma fecham sem trocar e devolvem o foco ao campo", async () => {
  await comJanela("", {}, async ({ page, campo, janela, turma, escolhida }) => {
    for (const fechar of [
      () => page.keyboard.press("Escape"),
      () => turma("1º ano A: Salva").press("Enter"),
    ]) {
      await campo.press("Enter");
      await expect(janela).toBeVisible();
      await fechar();
      await expect(janela).toBeHidden();
      await expect(campo).toBeFocused();
      await expect(escolhida).toHaveText("1º ano-A");
    }
  });
});

it("não cobra chamada sem aula prevista nem inventa situação antes da leitura", async () => {
  await comJanela("feriado", {}, async ({ campo, janela, turma }) => {
    await campo.click();
    await expect(turma("1º ano A: Salva")).toBeVisible();
    await expect(turma(/^1º ano B$/)).toBeVisible();
    await expect(janela.getByText(/Pendente|\d+ de \d+/)).toHaveCount(0);
  });
  await comJanela("sem-leitura", {}, async ({ campo, janela, turma }) => {
    await campo.click();
    await expect(turma(/^1º ano A$/)).toHaveAttribute("aria-pressed", "true");
    await expect(janela.getByText(/Salva|Pendente|Sem alunos|\d+ de \d+/)).toHaveCount(0);
  });
  await comJanela("salvando", {}, async ({ campo }) => {
    await expect(campo).toBeDisabled();
  });
});

it.each([320, 390, 1280])("mantém alvos de toque e cabe na tela a %i px", async (width) => {
  await comJanela("", { viewport: { width, height: 700 } }, async ({ page, campo, janela }) => {
    expect((await campo.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await campo.click();
    for (const botao of await janela.getByRole("group").getByRole("button").all()) {
      const caixa = await botao.boundingBox();
      expect(caixa?.width).toBeGreaterThanOrEqual(48);
      expect(caixa?.height).toBeGreaterThanOrEqual(48);
    }
    expect(await janela.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
});

it("distingue a turma escolhida pela borda em cores forçadas", async () => {
  await comJanela("", { forcedColors: "active" }, async ({ campo, turma }) => {
    await campo.click();
    const borda = (nome: string) =>
      turma(nome).evaluate((el) => getComputedStyle(el).borderTopColor);
    expect(await borda("1º ano A: Salva")).not.toBe(await borda("1º ano B: Pendente"));
  });
});

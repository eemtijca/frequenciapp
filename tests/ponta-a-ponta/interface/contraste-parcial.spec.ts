// Verifica a visibilidade da ação de registro na Chamada Parcial.
import { expect, test } from "@playwright/test";
import { medirAreaToque } from "../../apoio/area-toque";
import { contraste, type Rgb } from "../../helpers/cor";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { aguardarHidratacao, trocarVisao } from "../helpers/pagina";

test.beforeAll(criarMassaE2E);
test.afterAll(limparMassaE2E);

test("a ação Registrar se destaca da linha clara do aluno", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("theme", "system"));
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Chamada Parcial", "chamada-parcial");
  await page.locator("#parcial-turma").click();
  await page.getByRole("option", { name: "E2E Ano A", exact: true }).click();
  const botao = page.getByRole("button", {
    name: "Registrar frequência parcial de E2E Aluno Um",
    exact: true,
  });
  await expect(botao).toBeVisible();
  await page.mouse.move(389, 843);
  const cores = await botao.evaluate((no) => {
    const linha = no.closest("li");
    if (!linha) throw new Error("Linha de aluno não encontrada.");
    const tela = document.createElement("canvas");
    tela.width = tela.height = 1;
    const desenho = tela.getContext("2d");
    if (!desenho) throw new Error("Não foi possível analisar as cores.");
    const cor = (valor: string) => {
      desenho.clearRect(0, 0, 1, 1);
      desenho.fillStyle = valor;
      desenho.fillRect(0, 0, 1, 1);
      return Array.from(desenho.getImageData(0, 0, 1, 1).data);
    };
    const compor = (valor: string, base: number[]) => {
      desenho.clearRect(0, 0, 1, 1);
      desenho.fillStyle = `rgb(${base[0] ?? 0} ${base[1] ?? 0} ${base[2] ?? 0})`;
      desenho.fillRect(0, 0, 1, 1);
      desenho.fillStyle = valor;
      desenho.fillRect(0, 0, 1, 1);
      return Array.from(desenho.getImageData(0, 0, 1, 1).data);
    };
    const css = getComputedStyle(no);
    // Compõe os fundos ancestrais: transparente não é preto.
    const camadas: string[] = [];
    for (let atual: Element | null = no; atual; atual = atual.parentElement) {
      camadas.unshift(getComputedStyle(atual).backgroundColor);
    }
    desenho.clearRect(0, 0, 1, 1);
    desenho.fillStyle = "white";
    desenho.fillRect(0, 0, 1, 1);
    for (const camada of camadas) {
      desenho.fillStyle = camada;
      desenho.fillRect(0, 0, 1, 1);
    }
    const superficieComposta = Array.from(desenho.getImageData(0, 0, 1, 1).data);
    return {
      fundo: cor(css.backgroundColor),
      fundoComposto: compor(css.backgroundColor, superficieComposta),
      texto: cor(css.color),
      borda: compor(css.borderColor, superficieComposta),
      larguraBorda: css.borderTopWidth,
      superficie: superficieComposta,
    };
  });
  const rgb = (cor: number[]): Rgb => [
    (cor[0] ?? 0) / 255,
    (cor[1] ?? 0) / 255,
    (cor[2] ?? 0) / 255,
  ];
  const textoFundo = contraste(rgb(cores.texto), rgb(cores.fundoComposto));
  await info.attach("medidas", {
    body: JSON.stringify({ cores, textoFundo }),
    contentType: "application/json",
  });
  await page.screenshot({ path: info.outputPath("parcial-claro.png"), animations: "disabled" });
  expect(cores.fundo[3]).toBe(255);
  expect(textoFundo).toBeGreaterThanOrEqual(4.5);
  expect(cores.larguraBorda).toBe("1px");
  expect(contraste(rgb(cores.borda), rgb(cores.superficie))).toBeGreaterThanOrEqual(1.3);
  await botao.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a ação preserva o tema escuro e funciona com teclado", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("theme", "system"));
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Chamada Parcial", "chamada-parcial");
  await page.locator("#parcial-turma").click();
  await page.getByRole("option", { name: "E2E Ano A", exact: true }).click();
  const botao = page.getByRole("button", {
    name: "Registrar frequência parcial de E2E Aluno Um",
    exact: true,
  });
  await expect(botao).toBeEnabled();
  await page.mouse.move(389, 843);
  await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", "dark");
  const fundoComposto = (elemento: Element) => {
    const camadas: string[] = [];
    for (let atual: Element | null = elemento; atual; atual = atual.parentElement)
      camadas.unshift(getComputedStyle(atual).backgroundColor);
    const tela = document.createElement("canvas");
    tela.width = tela.height = 1;
    const desenho = tela.getContext("2d");
    if (!desenho) throw new Error("Não foi possível analisar as cores.");
    for (const camada of camadas) {
      desenho.fillStyle = camada;
      desenho.fillRect(0, 0, 1, 1);
    }
    return Array.from(desenho.getImageData(0, 0, 1, 1).data);
  };
  const anterior = page.getByRole("button", {
    name: "Dia anterior da chamada parcial",
    exact: true,
  });
  // A seta tem fundo transparente sobre o painel; compare a cor efetivamente visível.
  expect(await botao.evaluate(fundoComposto)).toEqual(await anterior.evaluate(fundoComposto));
  const estilo = await botao.evaluate((no) => {
    const css = getComputedStyle(no);
    return {
      fundo: css.backgroundColor,
      larguraBorda: css.borderTopWidth,
    };
  });
  expect(estilo.fundo).not.toBe("rgba(0, 0, 0, 0)");
  expect(estilo.larguraBorda).toBe("1px");
  // O botão pequeno mede 36 px; a área de toque continua com 48 px.
  const area = await medirAreaToque(botao);
  expect(Math.min(area.width, area.height)).toBeGreaterThanOrEqual(48);
  expect(area.recebeToque).toBe(true);
  await page.keyboard.press("Tab");
  await botao.focus();
  await expect(botao).toBeFocused();
  expect(
    await botao.evaluate((no) => {
      const css = getComputedStyle(no);
      return css.outlineStyle !== "none" || css.boxShadow !== "none";
    }),
  ).toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.screenshot({ path: info.outputPath("parcial-escuro.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
});

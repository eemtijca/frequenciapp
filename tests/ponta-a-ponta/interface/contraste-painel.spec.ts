// Disposição dos indicadores, contraste, foco de teclado e área de toque dos controles do Painel.
import { expect, test, type Locator } from "@playwright/test";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { medirAreaToque } from "../../apoio/area-toque";
import { contraste, type Rgb } from "../../helpers/cor";
import { abrirDiaSeResumo, aguardarHidratacao } from "../helpers/pagina";

/** Cores do controle e da superfície atrás dele, com as transparências já compostas. */
async function medirCores(controle: Locator) {
  const medida = await controle.evaluate((no) => {
    const desenho = document.createElement("canvas").getContext("2d");
    if (!desenho) throw new Error("Canvas indisponível.");
    const pintar = (...cores: string[]) => {
      desenho.fillStyle = "white";
      desenho.fillRect(0, 0, 1, 1);
      for (const cor of cores) {
        desenho.fillStyle = cor;
        desenho.fillRect(0, 0, 1, 1);
      }
      return Array.from(desenho.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const camadas: string[] = [];
    for (let pai = no.parentElement; pai; pai = pai.parentElement)
      camadas.unshift(getComputedStyle(pai).backgroundColor);
    const estilo = getComputedStyle(no);
    return {
      atras: pintar(...camadas),
      fundo: pintar(...camadas, estilo.backgroundColor),
      fio: pintar(...camadas, estilo.backgroundColor, estilo.borderTopColor),
      texto: pintar(...camadas, estilo.backgroundColor, estilo.color),
    };
  });
  const rgb = (canais: number[]) => canais.map((canal) => canal / 255) as Rgb;
  return {
    atras: rgb(medida.atras),
    fundo: rgb(medida.fundo),
    fio: rgb(medida.fio),
    texto: rgb(medida.texto),
  };
}

test("os cartões de indicadores empilham no celular e ficam lado a lado com respiro", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await aguardarHidratacao(page);
  const periodo = page.getByRole("button", { name: /^(Dia do painel|Resumo da semana):/ });
  await expect(periodo).toBeVisible();
  if ((await periodo.getAttribute("aria-label"))?.startsWith("Resumo da semana")) {
    await page.getByRole("button", { name: "Dia anterior", exact: true }).click();
  }
  const resumo = page.getByRole("group", { name: "Resumo do dia", exact: true });
  const cobertura = page.getByRole("group", { name: "Cobertura do dia", exact: true });
  await expect(resumo).toBeVisible();
  await expect(cobertura).toBeVisible();

  for (const largura of [320, 390, 768, 904, 905, 1440]) {
    await page.setViewportSize({ width: largura, height: 900 });
    const celular = largura < 600;
    await expect
      .poll(async () => {
        const [a, b] = await Promise.all([resumo.boundingBox(), cobertura.boundingBox()]);
        if (!a || !b) return "indefinido";
        if (celular) {
          if (Math.abs(a.x - b.x) > 1 || b.y <= a.y) return "não empilhados";
          if (b.y - (a.y + a.height) < 15) return "espaçamento insuficiente";
          if (Math.abs(a.width - b.width) > 2) return "larguras diferentes";
          return "empilhados";
        }
        if (Math.abs(a.y - b.y) >= 1 || b.x <= a.x) return "não estão lado a lado";
        if (b.x - (a.x + a.width) < 15) return "espaçamento insuficiente";
        if (Math.abs(a.width - b.width) > 2) return "larguras diferentes";
        return "lado a lado";
      })
      .toBe(celular ? "empilhados" : "lado a lado");
  }
});

for (const tema of ["light", "dark"] as const) {
  test(`os controles do Painel são legíveis e alcançáveis em ${tema}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: tema, reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("theme", "system"));
    await page.goto("/");
    await aguardarHidratacao(page);
    await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
    await abrirDiaSeResumo(page);
    const anterior = page.getByRole("button", { name: "Dia anterior", exact: true });
    const seguinte = page.getByRole("button", { name: "Dia seguinte", exact: true });
    const resumo = page.getByRole("button", { name: /^Resumo da semana:/ });
    // Um dia atrás, as duas setas respondem. Na segunda-feira, esse dia é o domingo do resumo.
    await anterior.click();
    await expect(seguinte).toBeEnabled();
    if (await resumo.isVisible()) await anterior.click();
    await page.mouse.move(389, 843);

    const datas = [anterior, page.getByRole("button", { name: /^Dia do painel:/ }), seguinte];
    for (const controle of [
      ...datas,
      page.getByRole("button", { name: "Próximo gráfico", exact: true }),
    ]) {
      const cores = await medirCores(controle);
      expect(contraste(cores.texto, cores.fundo)).toBeGreaterThanOrEqual(4.5);
      await controle.scrollIntoViewIfNeeded();
      const area = await medirAreaToque(controle);
      expect(Math.min(area.width, area.height)).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
    }

    // O Tab marca a entrada por teclado, e o contorno aparece de um controle ao seguinte.
    await page.keyboard.press("Tab");
    await anterior.focus();
    for (const controle of datas) {
      await expect(controle).toBeFocused();
      await expect(controle).toHaveCSS("outline-style", "solid");
      await expect(controle).toHaveCSS("outline-width", `${TOKENS_LAYOUT.controle.foco}px`);
      await page.keyboard.press("Tab");
    }
  });
}

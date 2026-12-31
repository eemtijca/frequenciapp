// Contraste, foco de teclado e área de toque dos controles do Painel nos dois temas.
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

for (const tema of ["light", "dark"] as const) {
  test(`os controles do Painel são legíveis e alcançáveis em ${tema}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: tema, reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("theme", "system"));
    await page.goto("/");
    await aguardarHidratacao(page);
    await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
    await abrirDiaSeResumo(page);
    await page.mouse.move(389, 843);

    const calendario = page.getByRole("button", { name: /^Escolher outro dia:/ });
    const modos = page.getByRole("group", { name: "Ver por dia ou por semana", exact: true });
    const dias = page.getByRole("group", { name: "Dia da semana", exact: true });
    await expect(dias.getByRole("button", { pressed: true })).toHaveCount(1);
    // Estes são menores que o alvo de toque, que passa da borda sem ser coberto pelo vizinho.
    const pequenos = [calendario, ...(await modos.getByRole("button").all())];
    for (const controle of pequenos)
      expect((await medirAreaToque(controle)).recebeToque).toBe(true);
    const controles = [...pequenos, ...(await dias.getByRole("button", { disabled: false }).all())];
    for (const controle of controles) {
      const cores = await medirCores(controle);
      expect(contraste(cores.texto, cores.fundo)).toBeGreaterThanOrEqual(4.5);
      const area = await medirAreaToque(controle);
      expect(Math.min(area.width, area.height)).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
    }

    // A opção ligada se distingue pelo fio no trilho e pelo preenchimento nos dias.
    const modo = await medirCores(modos.getByRole("button", { name: "Dia", pressed: true }));
    expect(contraste(modo.fio, modo.atras)).toBeGreaterThanOrEqual(3);
    const dia = await medirCores(dias.getByRole("button", { pressed: true }));
    expect(contraste(dia.fundo, dia.atras)).toBeGreaterThanOrEqual(3);

    // O Tab marca a entrada por teclado, e o contorno aparece de um controle ao seguinte.
    await page.keyboard.press("Tab");
    await calendario.focus();
    for (const controle of controles) {
      await expect(controle).toBeFocused();
      await expect(controle).toHaveCSS("outline-style", "solid");
      await expect(controle).toHaveCSS("outline-width", `${TOKENS_LAYOUT.controle.foco}px`);
      await page.keyboard.press("Tab");
    }
  });
}

// Entrada e saída: mensagem clara para credenciais erradas e sessão válida.
import { expect, test, type Page } from "@playwright/test";
import { ADMIN_E2E } from "../helpers/banco";
import { entrar } from "../helpers/auth";
import { abrirMenuConta, abrirNavegacao, aguardarHidratacao } from "../helpers/pagina";

// Sem estado de sessão: este arquivo testa a tela de entrada.
test.use({ storageState: { cookies: [], origins: [] } });

/** Sai da conta pela barra lateral do desktop ou pelo menu do celular. */
async function sairDaConta(page: Page): Promise<void> {
  const navegacao = await abrirNavegacao(page);
  const conta = await abrirMenuConta(page, navegacao);
  await conta.getByRole("menuitem", { name: "Sair da conta", exact: true }).click();
  await expect(page.getByRole("button", { name: "Entrar no sistema" })).toBeVisible({
    timeout: 25_000,
  });
}

test.describe("autenticação", () => {
  test("recusa credenciais erradas com mensagem clara", async ({ page }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    await page.getByLabel("E-mail").fill(ADMIN_E2E.email);
    await page.getByLabel("Senha", { exact: true }).fill("senha-errada-123");
    await page.getByRole("button", { name: "Entrar no sistema" }).click();
    await expect(page.getByText("E-mail, identificador ou senha incorretos.")).toBeVisible();
  });

  test("entra na frequência e sai da conta", async ({ page }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    await page.getByLabel("E-mail").fill(ADMIN_E2E.email);
    await page.getByLabel("Senha", { exact: true }).fill(ADMIN_E2E.senha);
    await page.getByRole("button", { name: "Entrar no sistema" }).click();
    await expect(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeVisible();
    await expect(page.getByText("Entrada confirmada.", { exact: true })).toBeVisible();
    const ativa = await page.request.get("/api/auth/sessao");
    expect(ativa.ok()).toBe(true);
    expect(await ativa.json()).toMatchObject({ usuario: { papel: "ADMIN" } });

    await sairDaConta(page);
    await expect(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toHaveCount(0);
    await expect(page.getByText("Sessão encerrada.", { exact: true })).toBeVisible();
    const encerrada = await page.request.get("/api/auth/sessao");
    expect(encerrada.ok()).toBe(true);
    expect(await encerrada.json()).toMatchObject({ usuario: null });
  });

  test("mantém a sessão e o e-mail quando pede para lembrar", async ({ page }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    const manter = page.getByRole("checkbox", { name: /Manter conectado neste dispositivo/ });
    await expect(manter).toBeChecked();
    await page.getByLabel("E-mail").fill(ADMIN_E2E.email);
    await page.getByLabel("Senha", { exact: true }).fill(ADMIN_E2E.senha);
    await page.getByRole("button", { name: "Entrar no sistema" }).click();
    await expect(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeVisible();

    const salvo = await page.evaluate(() => window.localStorage.getItem("frequenciapp:email"));
    expect(salvo).toBe(ADMIN_E2E.email);
    const cookie = (await page.context().cookies()).find(
      (item) => item.name === "frequenciapp_sessao",
    );
    expect(cookie?.expires ?? 0).toBeGreaterThan(0);

    // Ao sair e voltar, o e-mail lembrado já vem preenchido.
    await sairDaConta(page);
    await page.goto("/");
    await aguardarHidratacao(page);
    await expect(page.getByLabel("E-mail")).toHaveValue(ADMIN_E2E.email);
  });

  test("sem lembrar, usa cookie de sessão e esquece o e-mail", async ({ page }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    await page.getByRole("checkbox", { name: /Manter conectado/ }).uncheck();
    await page.getByLabel("E-mail").fill(ADMIN_E2E.email);
    await page.getByLabel("Senha", { exact: true }).fill(ADMIN_E2E.senha);
    await page.getByRole("button", { name: "Entrar no sistema" }).click();
    await expect(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeVisible();

    const salvo = await page.evaluate(() => window.localStorage.getItem("frequenciapp:email"));
    expect(salvo).toBeNull();
    const cookie = (await page.context().cookies()).find(
      (item) => item.name === "frequenciapp_sessao",
    );
    expect(cookie?.expires).toBe(-1);
  });

  test("a entrada mostra os três destaques no desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    const lateral = page.locator("aside");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "A frequência da escola em um só lugar.",
    );
    for (const titulo of [
      "Chamada em poucos toques",
      "Resumo diário e semanal",
      "Rascunho local sem internet",
    ]) {
      await expect(
        lateral.getByRole("heading", { name: titulo, level: 2, exact: true }),
      ).toBeVisible();
    }
  });

  test("no celular os destaques da entrada ficam ocultos", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator("aside")).toBeHidden();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "A frequência da escola em um só lugar.",
    );
    await expect(page.getByRole("region", { name: "Acessar painel", exact: true })).toBeVisible();
    await expect(page.getByText("Chamada em poucos toques", { exact: true })).toBeHidden();
  });

  test("a política de privacidade abre sem sessão", async ({ page }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    await page.getByRole("link", { name: "Política de privacidade", exact: true }).click();
    await expect(page).toHaveURL(/\/privacidade$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Política de privacidade" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Integração com o Google" })).toBeVisible();
    await expect(page.getByText("https://www.googleapis.com/auth/drive.file")).toBeVisible();
    await page.goto("/politica-de-privacidade");
    await expect(page).toHaveURL(/\/privacidade$/);
  });

  test("o Sobre abre como folha no celular e devolve o foco", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    const abrir = page.getByRole("button", { name: "Sobre", exact: true });
    await abrir.click();

    const sobre = page.getByRole("dialog", { name: "Sobre o FrequenciApp" });
    await expect(sobre).toBeVisible();
    await expect(
      sobre.getByRole("heading", { name: "Privacidade e LGPD", exact: true }),
    ).toBeVisible();
    await expect(sobre.getByRole("heading", { name: "Projeto", exact: true })).toBeVisible();
    await expect(sobre.getByRole("heading", { name: "Licença", exact: true })).toBeVisible();
    await expect(sobre.getByRole("link", { name: "Como os dados são tratados" })).toBeVisible();
    await expect(
      sobre.getByRole("link", { name: "Repositório no GitHub", exact: true }),
    ).toBeVisible();
    await expect(sobre.getByRole("link", { name: "Emanuel Lázaro", exact: true })).toBeVisible();
    await expect(sobre.getByRole("link", { name: "Ler a licença", exact: true })).toBeVisible();
    await expect(sobre.getByText(/^Versão \d+\.\d+\.\d+$/)).toBeVisible();

    const estilo = await sobre.evaluate((elemento) => {
      const calculado = getComputedStyle(elemento);
      return { posicao: calculado.position, inferior: calculado.bottom };
    });
    expect(estilo.posicao).toBe("fixed");
    expect(Number.parseFloat(estilo.inferior)).toBeLessThanOrEqual(1);

    await page.setViewportSize({ width: 320, height: 720 });
    await expect(sobre).toBeVisible();
    expect(
      await sobre.evaluate((elemento) => elemento.scrollWidth <= elemento.clientWidth + 1),
    ).toBe(true);

    await page.keyboard.press("Escape");
    await expect(sobre).toBeHidden();
    await expect(abrir).toBeFocused();
  });

  test("campos de senha mostram e ocultam", async ({ page }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    const senha = page.locator("#senha");
    await expect(senha).toHaveAttribute("type", "password");
    await senha.fill("segredo-visivel");
    await page.getByRole("button", { name: "Mostrar senha" }).click();
    await expect(senha).toHaveAttribute("type", "text");
    await expect(senha).toHaveValue("segredo-visivel");
    await page.getByRole("button", { name: "Ocultar senha" }).click();
    await expect(senha).toHaveAttribute("type", "password");

    // Na troca de senha, os três campos também alternam.
    await entrar(page, ADMIN_E2E.email, ADMIN_E2E.senha);
    const navegacao = await abrirNavegacao(page);
    const conta = await abrirMenuConta(page, navegacao);
    await conta.getByRole("menuitem", { name: "Trocar senha", exact: true }).click();
    for (const id of ["senha-atual", "senha-nova", "senha-confirmacao"]) {
      const campo = page.locator(`#${id}`);
      await expect(campo).toHaveAttribute("type", "password");
      await campo.locator("xpath=..").getByRole("button", { name: "Mostrar senha" }).click();
      await expect(campo).toHaveAttribute("type", "text");
    }
  });
});

// Telas de estado: página 404 e aviso de sessão expirada na entrada.
import { expect, test } from "@playwright/test";
import { abrirDiaSeResumo, aguardarHidratacao } from "../helpers/pagina";

test.describe("telas de estado", () => {
  // A consulta interceptada deve passar pelo navegador; o worker tem suíte própria.
  test.use({ serviceWorkers: "block" });

  test("a rota desconhecida mostra a página 404 com volta ao início", async ({ page }) => {
    await page.goto("/rota-que-nao-existe");
    await expect(page.getByRole("heading", { name: "Página não encontrada" })).toBeVisible();
    await expect(page.getByText("Erro 404")).toBeVisible();
    await page.getByRole("link", { name: "Ir para o início" }).click();
    await expect(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeVisible();
  });

  test("a sessão expirada durante a leitura do Painel avisa na tela de entrada", async ({
    page,
  }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    await abrirDiaSeResumo(page);
    await expect(page.getByRole("group", { name: "Resumo do dia", exact: true })).toBeVisible();

    // A sessão vale até a consulta sair do navegador; só então o cookie some e o servidor recusa.
    // Sem o cookie, outra consulta da atualização também pode ser recusada, até antes desta.
    const recusa = page.waitForResponse(
      (resposta) =>
        resposta.status() === 401 && new URL(resposta.url()).pathname === "/api/frequencias",
    );
    await page.route(
      (url) => url.pathname === "/api/frequencias" && url.searchParams.has("de"),
      async (rota) => {
        await page.context().clearCookies({ name: "frequenciapp_sessao" });
        const cabecalhos = { ...rota.request().headers(), cookie: "" };
        await rota.fulfill({ response: await rota.fetch({ headers: cabecalhos }) });
      },
      { times: 1 },
    );
    await page.getByRole("banner").getByRole("button", { name: "Atualizar tela" }).click();
    await recusa;

    await expect(page.getByRole("button", { name: "Entrar no sistema" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("Sessão expirada")).toBeVisible();
    await expect(page.getByText("Por segurança, entre novamente para continuar.")).toBeVisible();
  });
});

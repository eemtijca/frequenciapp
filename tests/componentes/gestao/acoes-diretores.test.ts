// Verifica emissão e reemissão de palavra-chave pelo menu de Diretores no navegador.
import { chromium, expect as expectTela } from "@playwright/test";
import { expect, it } from "vitest";
import type { DiretorDTO } from "@/domain/diretores";
import { criarServidorFixture } from "../../apoio/vite";

it("emite direto, bloqueia uma emissão repetida e pede confirmação para gerar de novo", async () => {
  const servidor = await criarServidorFixture("tests/componentes/gestao/acoes-cadastros.html");
  const pausa = Promise.withResolvers<void>();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    let diretor: DiretorDTO = {
      id: "dora",
      nome: "Dora Teste",
      identificador: "dora.teste",
      ativo: true,
      estado: "sem_palavra",
      emitidaEm: null,
      expiraEm: null,
      primeiroUsoEm: null,
      revogadaEm: null,
      motivoRevogacao: null,
      turmas: [],
    };
    const emissoes: unknown[] = [];
    await page.route("**/api/diretores", (rota) =>
      rota.fulfill({ json: { diretores: [diretor] } }),
    );
    await page.route("**/api/diretores/dora/palavra-chave", async (rota) => {
      const pedido = rota.request();
      emissoes.push({ metodo: pedido.method(), corpo: pedido.postDataJSON() });
      await pausa.promise;
      diretor = { ...diretor, estado: "emitida", expiraEm: "2035-01-31T12:00:00.000Z" };
      await rota.fulfill({ json: { diretor, palavraChave: "abcd-efgh-ijkl" } });
    });
    await page.goto(`${servidor.url}?aba=diretores`);
    const nomeAcoes = "Ações de Dora Teste";
    const gatilho = page.getByRole("button", { name: nomeAcoes, exact: true });
    const menu = page.getByRole("menu", { name: nomeAcoes, exact: true });
    await gatilho.click();
    await menu.getByRole("menuitem", { name: "Gerar palavra-chave", exact: true }).click();
    await expect.poll(() => emissoes).toEqual([{ metodo: "POST", corpo: {} }]);
    await expectTela(page.getByRole("alertdialog")).toHaveCount(0);
    await expectTela(gatilho).toBeFocused();
    await expectTela(gatilho).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Enter");
    await expectTela(
      menu.getByRole("menuitem", { name: "Gerar palavra-chave", exact: true }),
    ).toBeDisabled();
    await expectTela(menu.getByRole("menuitem", { name: "Editar", exact: true })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expectTela(gatilho).toBeFocused();
    pausa.resolve();
    const palavra = page.getByRole("dialog", { name: "Palavra-chave de Dora Teste" });
    await expectTela(palavra.getByText("abcd-efgh-ijkl", { exact: true })).toBeVisible();
    await palavra.getByRole("button", { name: "Já entreguei" }).click();
    await expectTela(palavra).toHaveCount(0);
    await expectTela(gatilho).toBeFocused();
    await expectTela(page.getByText("Aguardando primeiro acesso", { exact: true })).toBeVisible();

    await page.keyboard.press("Enter");
    await expectTela(menu.getByRole("menuitem", { name: "Revogar palavra-chave" })).toBeEnabled();
    await menu.getByRole("menuitem", { name: "Gerar nova palavra-chave", exact: true }).click();
    const confirmar = page.getByRole("alertdialog", {
      name: "Gerar nova palavra-chave para Dora Teste?",
    });
    await confirmar.getByRole("button", { name: "Cancelar" }).click();
    await expectTela(gatilho).toBeFocused();
    expect(emissoes).toHaveLength(1);
  } finally {
    pausa.resolve();
    try {
      await browser?.close();
    } finally {
      await servidor.fechar();
    }
  }
});

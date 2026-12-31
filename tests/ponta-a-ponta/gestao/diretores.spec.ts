// Diretores de turma: cadastro na Gestão com turma, palavra-chave mostrada
// uma única vez, revogação com motivo, parâmetros de acesso e a visão só de
// leitura do diretor, que entra pelo identificador e troca a palavra.
import {
  abrirConfiguracoesDaGestao,
  selecionarCadastroGestao,
} from "../../helpers/categorias-configuracoes";
import { expect, test, type Locator } from "@playwright/test";
import { rotuloData } from "@/domain/frequencia";
import { diaCorrente, diaDeChamada } from "../helpers/dia";
import {
  comBanco,
  criarMassaE2E,
  limparMassaE2E,
  restaurarParametrosAcessoE2E,
} from "../helpers/banco";
import { aguardarHidratacao, trocarVisao } from "../helpers/pagina";
import { selecionarAcaoConfiguracoes, salvarConfiguracoes } from "../helpers/configuracoes";

async function abrirAcoesDiretor(linha: Locator, nome: string) {
  const rotulo = `Ações de ${nome}`;
  await linha.getByRole("button", { name: rotulo, exact: true }).click();
  return linha.page().getByRole("menu", { name: rotulo, exact: true });
}

test.describe("diretores de turma na Gestão", () => {
  test.beforeAll(async () => {
    await criarMassaE2E();
  });

  test.afterAll(async () => {
    await limparMassaE2E();
    await restaurarParametrosAcessoE2E();
  });

  test("escolhe a data de início pelo seletor em popover, inteiro na tela do celular", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Gestão", "gestao");
    await selecionarCadastroGestao(page, "Diretores");
    await page
      .getByRole("button", { name: /Novo diretor|Cadastrar diretor/ })
      .first()
      .click();
    const formulario = page.getByRole("dialog");
    const gatilho = formulario.getByRole("button", {
      name: `Data de início do acompanhamento: ${rotuloData(diaCorrente())}`,
    });
    await expect(gatilho).toBeVisible();
    await gatilho.click();
    const painel = page.getByRole("dialog", { name: "Data de início do acompanhamento" });
    await expect(painel).toBeVisible();
    const caixa = await painel.boundingBox();
    expect(caixa?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((caixa?.x ?? 0) + (caixa?.width ?? 0)).toBeLessThanOrEqual(360);
    await painel.getByRole("button", { name: "Mês anterior" }).click();
    await painel.getByRole("button", { name: /^10 de / }).click();
    await expect(
      formulario.getByRole("button", {
        name: /^Data de início do acompanhamento: 10\/\d{2}\/\d{4}/,
      }),
    ).toBeVisible();
    await expect(formulario.getByRole("button", { name: "Cadastrar" })).toBeVisible();
  });

  test("cadastra, gera a palavra-chave uma vez e revoga com motivo", async ({ page }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Gestão", "gestao");
    await selecionarCadastroGestao(page, "Diretores");

    await page
      .getByRole("button", { name: /Novo diretor|Cadastrar diretor/ })
      .first()
      .click();
    const formulario = page.getByRole("dialog");
    await formulario.getByLabel("Nome").fill("E2E Diretora");
    await formulario.getByLabel("Identificador de acesso").fill("e2e@errado");
    await expect(formulario.getByText(/Use letras minúsculas/)).toBeVisible();
    await formulario.getByLabel("Identificador de acesso").fill("e2e-diretora");
    await formulario.getByLabel("E2E Ano A").check();
    await formulario.getByRole("button", { name: "Cadastrar" }).click();
    await expect(page.getByText("Diretor cadastrado.")).toBeVisible();

    const item = page.locator('[data-diretor="e2e-diretora"]');
    await expect(item.getByText("Sem palavra-chave")).toBeVisible();
    await expect(item.getByText("E2E Ano A")).toBeVisible();

    const menu = await abrirAcoesDiretor(item, "E2E Diretora");
    await expect(menu.getByRole("menuitem", { name: "Revogar palavra-chave" })).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "Gerar palavra-chave", exact: true }).click();
    const palavra = page.locator("[data-palavra-chave]");
    await expect(palavra).toHaveText(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    await page.getByRole("button", { name: "Já entreguei" }).click();
    await expect(palavra).toHaveCount(0);
    await expect(item.getByText("Aguardando primeiro acesso")).toBeVisible();

    await abrirAcoesDiretor(item, "E2E Diretora");
    await menu.getByRole("menuitem", { name: "Revogar palavra-chave", exact: true }).click();
    const revogar = page.getByRole("dialog", { name: /Revogar a palavra-chave/ });
    await expect(revogar.getByRole("button", { name: "Revogar", exact: true })).toBeDisabled();
    await revogar.getByLabel("Motivo").fill("Teste de ponta a ponta");
    await revogar.getByRole("button", { name: "Revogar", exact: true }).click();
    await expect(page.getByText("Palavra-chave revogada.")).toBeVisible();
    await expect(item.getByText("Revogada", { exact: true })).toBeVisible();
    await expect(item.getByText("Motivo: Teste de ponta a ponta", { exact: true })).toBeVisible();
  });

  test("desativa e reativa o diretor, bloqueando a palavra-chave enquanto desativado", async ({
    page,
  }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Gestão", "gestao");
    await selecionarCadastroGestao(page, "Diretores");
    await page
      .getByRole("button", { name: /Novo diretor|Cadastrar diretor/ })
      .first()
      .click();
    const formulario = page.getByRole("dialog");
    await formulario.getByLabel("Nome").fill("E2E Desativar");
    await formulario.getByLabel("Identificador de acesso").fill("e2e-desativar");
    await formulario.getByRole("button", { name: "Cadastrar" }).click();
    await expect(page.getByText("Diretor cadastrado.")).toBeVisible();

    const item = page.locator('[data-diretor="e2e-desativar"]');
    await expect(item.getByText("desativado")).toHaveCount(0);
    const menu = await abrirAcoesDiretor(item, "E2E Desativar");
    await menu.getByRole("menuitem", { name: "Desativar", exact: true }).click();
    await expect(page.getByText("Diretor desativado.")).toBeVisible();
    await expect(item.getByText("desativado")).toBeVisible();
    await abrirAcoesDiretor(item, "E2E Desativar");
    const gerar = menu.getByRole("menuitem", { name: "Gerar palavra-chave", exact: true });
    await expect(gerar).toBeDisabled();

    await menu.getByRole("menuitem", { name: "Reativar", exact: true }).click();
    await expect(page.getByText("Diretor reativado.")).toBeVisible();
    await expect(item.getByText("desativado")).toHaveCount(0);
    await abrirAcoesDiretor(item, "E2E Desativar");
    await expect(gerar).toBeEnabled();
  });

  test("ajusta os parâmetros de acesso em Configurações", async ({ page }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Gestão", "gestao");
    await abrirConfiguracoesDaGestao(page);
    await selecionarAcaoConfiguracoes(page, "Acesso e avisos", "Diretores");
    const secao = page.locator('[data-secao="config-acesso-diretores"]');
    await expect(
      secao.getByRole("heading", { name: "Acesso dos diretores de turma", exact: true }),
    ).toBeVisible();
    const validade = secao.getByLabel("Validade da palavra-chave");
    await expect(validade).toHaveValue("90");
    await validade.fill("30");
    await expect(secao.getByLabel("Faltas", { exact: true })).toBeDisabled();
    await salvarConfiguracoes(page);
    await expect(page.getByText("Configurações salvas.")).toBeVisible();
    await expect(secao.getByText("Palavra por 30 dias")).toBeVisible();
  });

  test("o diretor entra pelo identificador e só lê a própria turma", async ({ page, browser }) => {
    const baseURL = test.info().project.use.baseURL ?? "http://localhost:3000";
    // Chamada de hoje com falta do primeiro aluno, pela sessão da administração.
    const dia = diaDeChamada();
    const { turmaId, alunoId } = await comBanco(async (cliente) => {
      const linha = await cliente.query<{ turma_id: string; id: string }>(
        "select turma_id, id from alunos where nome = 'E2E Aluno Um'",
      );
      return { turmaId: linha.rows[0]?.turma_id ?? "", alunoId: linha.rows[0]?.id ?? "" };
    });
    const chamada = await page.request.post("/api/frequencias", {
      headers: { Origin: baseURL },
      data: { dia, turmaId, faltas: [alunoId], revisao: 0 },
    });
    expect(chamada.status()).toBe(200);

    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Gestão", "gestao");
    await selecionarCadastroGestao(page, "Diretores");
    await page
      .getByRole("button", { name: /Novo diretor|Cadastrar diretor/ })
      .first()
      .click();
    const formulario = page.getByRole("dialog");
    await formulario.getByLabel("Nome").fill("E2E Leitor");
    await formulario.getByLabel("Identificador de acesso").fill("e2e-leitor");
    await formulario.getByLabel("E2E Ano A").check();
    await formulario.getByRole("button", { name: "Cadastrar" }).click();
    const item = page.locator('[data-diretor="e2e-leitor"]');
    const menu = await abrirAcoesDiretor(item, "E2E Leitor");
    await menu.getByRole("menuitem", { name: "Gerar palavra-chave", exact: true }).click();
    const palavra = (await page.locator("[data-palavra-chave]").textContent()) ?? "";
    expect(palavra).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    await page.getByRole("button", { name: "Já entreguei" }).click();

    // O vínculo começa hoje; o teste recua o início para o dia da chamada,
    // para que as estatísticas do diretor contem a falta registrada.
    await comBanco(async (cliente) => {
      await cliente.query(
        "update vinculos_diretor set inicio = least(inicio, $1::date) where turma_id = $2",
        [dia, turmaId],
      );
    });

    const contexto = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
      serviceWorkers: "block",
    });
    const diretor = await contexto.newPage();
    await diretor.goto("/");
    await aguardarHidratacao(diretor, "form button");
    await diretor.getByLabel("E-mail ou identificador").fill("E2E-Leitor");
    await diretor.getByLabel("Senha", { exact: true }).fill(palavra);
    await diretor.getByRole("button", { name: "Entrar no sistema" }).click();

    const troca = diretor.getByRole("dialog");
    await expect(troca.getByRole("heading", { name: "Crie sua palavra-chave" })).toBeVisible();
    await expect(diretor.locator("header").getByText("Ainda não atualizado")).toBeVisible();
    await expect(
      diretor.getByText("Crie sua palavra-chave para ver as estatísticas."),
    ).toBeVisible();
    await troca.getByLabel("Palavra-chave recebida", { exact: true }).fill(palavra);
    await troca.getByLabel("Nova palavra-chave", { exact: true }).fill("LeitorE2E2026");
    await troca.getByLabel("Confirmar nova palavra-chave", { exact: true }).fill("LeitorE2E2026");
    await troca.getByRole("button", { name: "Salvar e continuar" }).click();

    await expect(diretor.getByRole("heading", { name: "Minhas turmas" })).toBeVisible();
    // Os comandos do diretor também dispensam fundos repetidos em ambos os temas.
    for (const tema of ["Claro", "Escuro"]) {
      await diretor.getByRole("button", { name: "Aparência", exact: true }).click();
      await diretor.getByRole("menuitemradio", { name: tema, exact: true }).click();
      await diretor.keyboard.press("Escape");
      for (const largura of [390, 1280]) {
        await diretor.setViewportSize({ width: largura, height: 844 });
        await diretor.mouse.move(largura - 1, 843);
        for (const nome of [
          /^Atualizar tela$/,
          /^Aparência$/,
          /^Configurar notificações$/,
          /^Sobre$/,
          /^Trocar minha palavra-chave$/,
          /^Sair da conta$/,
        ]) {
          const botao = diretor.getByRole("banner").getByRole("button", { name: nome });
          await expect(botao).toBeVisible();
          await expect(botao).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
          const caixa = await botao.boundingBox();
          expect(caixa?.width).toBeGreaterThanOrEqual(44);
          expect(caixa?.height).toBeGreaterThanOrEqual(44);
        }
      }
    }
    await expect(diretor.locator('[data-visao="diretor"]')).toBeVisible();
    await expect(diretor.getByText("E2E Ano A").first()).toBeVisible();
    // No primeiro dia do mês, um domingo consulta a chamada do mês anterior.
    if (dia.slice(0, 7) !== diaCorrente().slice(0, 7)) {
      await diretor.getByRole("button", { name: "Mês anterior", exact: true }).click();
    }
    await expect(diretor.getByRole("heading", { name: "Ausência por aluno" })).toBeVisible();
    await expect(diretor.getByRole("img", { name: /1 de 2 alcançam o limite/ })).toBeVisible();

    await diretor.getByRole("button", { name: "Tabela" }).click();
    const tabela = diretor.getByRole("table");
    await expect(tabela.getByRole("rowheader", { name: /E2E Aluno Um/ })).toContainText("em risco");
    await expect(tabela.getByRole("columnheader", { name: "Justificadas" })).toHaveCount(0);

    // A marca de atualização só avança depois da leitura bem-sucedida.
    const marca = diretor.getByRole("banner").getByText(/^Atualizado /);
    const lida = new RegExp(`${/às \d{2}:\d{2}$/.exec(await marca.innerText())?.[0] ?? "às"}$`);
    await diretor.clock.setFixedTime(new Date("2035-01-02T15:30:00.000Z"));
    let liberarFalha: () => void = () => {};
    let solicitada = false;
    const aguardando = new Promise<void>((resolve) => {
      liberarFalha = resolve;
    });
    await diretor.route("**/api/diretor/estatisticas?*", async (rota) => {
      solicitada = true;
      await aguardando;
      await rota.fulfill({ status: 500, json: { error: "Falha sintética." } });
    });
    await diretor.getByRole("button", { name: "Atualizar tela" }).click();
    await expect.poll(() => solicitada).toBe(true);
    await expect(marca).toHaveText(lida);
    liberarFalha();
    await expect(diretor.getByText("Falha sintética.")).toBeVisible();
    await expect(marca).toHaveText(lida);
    await diretor.unroute("**/api/diretor/estatisticas?*");
    await diretor.clock.setFixedTime(new Date("2035-01-02T15:31:00.000Z"));
    await diretor.getByRole("button", { name: "Atualizar tela" }).click();
    await expect(marca).toHaveText("Atualizado às 12:31");

    // Nada de navegação da equipe nem de edição.
    await expect(diretor.getByRole("navigation", { name: "Seções do aplicativo" })).toHaveCount(0);
    await expect(diretor.getByRole("button", { name: /^(Salvar|Registrar)/ })).toHaveCount(0);
    await contexto.close();
  });
});

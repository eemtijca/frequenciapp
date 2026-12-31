// Saídas da Grade, janela Preparar download e leitura do arquivo entregue.
import { readFile } from "node:fs/promises";
import { expect, type Download, type Locator, type Page } from "@playwright/test";
import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js";

type SaidaDaGrade = "Folha mensal" | "Relatório da grade" | "Arquivo CSV" | "Planilha da escola";

/** Abre a janela Exportar da Grade e marca a saída, sem continuar. */
export async function escolherSaidaDaGrade(page: Page, saida: SaidaDaGrade): Promise<Locator> {
  const grade = page.getByRole("region", { name: "Grade de frequência", exact: true });
  await grade.getByRole("button", { name: "Exportar", exact: true }).click();
  const janela = page.getByRole("dialog", { name: /^Exportar / });
  await janela.getByRole("radio", { name: new RegExp(`^${saida}`) }).check();
  return janela;
}

/** Segue da janela Exportar para a seguinte: a da senha ou a prévia do envio. */
export async function continuarExportacao(janela: Locator): Promise<Locator> {
  await janela.getByRole("button", { name: "Continuar", exact: true }).click();
  const seguinte = janela.page().getByRole("dialog", { name: /^(Preparar download$|Enviar )/ });
  await expect(seguinte).toBeVisible();
  return seguinte;
}

export async function exportarDaGrade(page: Page, saida: SaidaDaGrade): Promise<Locator> {
  return continuarExportacao(await escolherSaidaDaGrade(page, saida));
}

export async function preencherSenhaDoZip(dialogo: Locator, senha: string): Promise<void> {
  await dialogo.getByLabel("Senha do ZIP", { exact: true }).fill(senha);
  await dialogo.getByLabel("Confirmar senha do ZIP").fill(senha);
}

export async function baixarZipProtegido(dialogo: Locator, senha: string): Promise<Download> {
  await preencherSenhaDoZip(dialogo, senha);
  const [download] = await Promise.all([
    dialogo.page().waitForEvent("download"),
    dialogo.getByRole("button", { name: "Baixar ZIP protegido" }).click(),
  ]);
  return download;
}

/** Escolhe o arquivo original, sem ZIP nem senha. */
export async function baixarOriginal(dialogo: Locator): Promise<Download> {
  await dialogo.getByLabel("Arquivo original sem senha").check();
  const [download] = await Promise.all([
    dialogo.page().waitForEvent("download"),
    dialogo.getByRole("button", { name: "Baixar arquivo original" }).click(),
  ]);
  return download;
}

/** Arquivos do ZIP por nome: todos com AES-256, sem nome de aluno legível de fora. */
export async function lerZipProtegido(
  download: Download,
  senha: string,
): Promise<Map<string, Buffer>> {
  const bytes = await readFile(await download.path());
  expect(bytes.includes(Buffer.from("E2E Aluno"))).toBe(false);
  const leitor = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    const arquivos = new Map<string, Buffer>();
    for (const entrada of await leitor.getEntries()) {
      if (entrada.directory) throw new Error("Pasta inesperada no ZIP.");
      expect(entrada.extraFieldAES?.strength).toBe(3);
      await expect(
        entrada.arrayBuffer({ password: `${senha} errada`, checkSignature: true }),
      ).rejects.toThrow();
      const conteudo = await entrada.arrayBuffer({ password: senha, checkSignature: true });
      arquivos.set(entrada.filename, Buffer.from(conteudo));
    }
    return arquivos;
  } finally {
    await leitor.close();
  }
}

// Avisos MUI: fila curta, substituição por id, expiração e remoção.
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  DURACOES_AVISO,
  LIMITE_AVISOS,
  limparAvisos,
  obterAvisos,
  publicarAviso,
  publicarAvisoPublico,
  removerAviso,
} from "@/components/ui/mui/avisos";

describe("fila de avisos", () => {
  beforeEach(() => {
    limparAvisos();
  });

  it("recusa aviso privado sem sessão e preserva o aviso público", () => {
    publicarAviso({ severidade: "error", titulo: "Resultado privado" }, null);
    publicarAvisoPublico({ severidade: "info", titulo: "Aviso público" });
    expect(obterAvisos().map((aviso) => aviso.titulo)).toEqual(["Aviso público"]);
  });

  it("mantém no máximo três avisos e descarta o mais antigo", () => {
    publicarAvisoPublico({ severidade: "success", titulo: "Primeiro" });
    publicarAvisoPublico({ severidade: "info", titulo: "Segundo" });
    publicarAvisoPublico({ severidade: "error", titulo: "Terceiro" });
    expect(obterAvisos().map((aviso) => aviso.titulo)).toEqual(["Primeiro", "Segundo", "Terceiro"]);

    publicarAvisoPublico({ severidade: "success", titulo: "Quarto" });
    expect(obterAvisos()).toHaveLength(LIMITE_AVISOS);
    expect(obterAvisos().map((aviso) => aviso.titulo)).toEqual(["Segundo", "Terceiro", "Quarto"]);
  });

  it("substitui o aviso repetido pelo id e o move para o fim da fila", () => {
    publicarAvisoPublico({ id: "salvar", severidade: "info", titulo: "Salvando" });
    publicarAvisoPublico({ id: "outro", severidade: "success", titulo: "Outro" });
    publicarAvisoPublico({ id: "salvar", severidade: "success", titulo: "Salvo" });

    expect(obterAvisos()).toHaveLength(2);
    expect(obterAvisos().map((aviso) => aviso.titulo)).toEqual(["Outro", "Salvo"]);
    expect(obterAvisos()[1]?.id).toBe("salvar");
  });

  it("devolve o id gerado e aplica a duração padrão ou informada", () => {
    const gerado = publicarAvisoPublico({ severidade: "success", titulo: "Salvo" });
    expect(gerado).toMatch(/^aviso-\d+$/);
    expect(obterAvisos()[0]?.duracao).toBe(DURACOES_AVISO.success);

    publicarAvisoPublico({ id: "curto", severidade: "info", titulo: "Curto", duracao: 3000 });
    expect(obterAvisos()[1]?.duracao).toBe(3000);
  });

  it("remove pelo id e não falha quando o aviso já saiu da fila", () => {
    const primeiro = publicarAvisoPublico({ severidade: "success", titulo: "Primeiro" });
    publicarAvisoPublico({ severidade: "info", titulo: "Segundo" });

    removerAviso(primeiro);
    expect(obterAvisos().map((aviso) => aviso.titulo)).toEqual(["Segundo"]);

    removerAviso("inexistente");
    expect(obterAvisos().map((aviso) => aviso.titulo)).toEqual(["Segundo"]);
  });

  it("esvazia a fila na limpeza explícita", () => {
    publicarAvisoPublico({ severidade: "success", titulo: "Primeiro" });
    limparAvisos();
    expect(obterAvisos()).toEqual([]);
  });
});

describe("restrições estáticas dos avisos", () => {
  const caminho = path.resolve(process.cwd(), "src/components/ui/mui/avisos.tsx");
  const fonte = readFileSync(caminho, "utf8");

  it("mantém cabeçalho e a API pública do provedor", () => {
    const linhas = fonte.split("\n");
    let inicio = linhas[0]?.startsWith('"use client"') ? 1 : 0;
    while (linhas[inicio]?.trim() === "") inicio += 1;
    expect(linhas[inicio]?.trim().startsWith("//"), "o arquivo deve começar com cabeçalho").toBe(
      true,
    );
    expect(fonte).toContain("export function ProvedorAvisos");
    expect(fonte).toContain("export function publicarAviso");
    expect(fonte).toContain("export function removerAviso");
    expect(fonte).toContain("export function limparAvisos");
  });

  it("limita a fila, posiciona os toasts e não usa o Sonner", () => {
    expect(fonte).toContain("LIMITE_AVISOS = 3");
    expect(fonte).toContain('position="bottom-right"');
    expect(fonte).toContain("react-toastify");
    expect(fonte).toContain("ToastContainer");
    expect(fonte).toContain("aria-live");
    expect(fonte).toContain("Tentar novamente");
    expect(fonte).not.toContain("Snackbar");
    expect(fonte).toContain("Alert");
    expect(fonte).not.toContain("sonner");
    expect(fonte).not.toContain('className="');
    expect(fonte).not.toContain("@ts-ignore");
    expect(fonte).not.toMatch(/\bany\b/);
  });
});

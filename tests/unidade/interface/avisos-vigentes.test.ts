// Contrato positivo de leitura dos avisos públicos que a camada pode apresentar.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encerrarAvisosDaSessao,
  limparAvisos,
  obterAvisos,
  obterAvisoVigente,
  pausarAvisosDaSessao,
  publicarAvisoPublico,
  removerAviso,
  retomarAvisosDaSessao,
} from "@/components/ui/mui/avisos";

afterEach(() => {
  limparAvisos();
  retomarAvisosDaSessao();
});

describe("avisos vigentes", () => {
  it("mantém o aviso público vigente, com a mesma duração, durante a transição de sessão", () => {
    publicarAvisoPublico({ severidade: "info", titulo: "Aviso público", duracao: 3000 });
    const [publico] = obterAvisos();
    if (!publico) throw new Error("Aviso público não publicado");

    pausarAvisosDaSessao();
    expect(obterAvisoVigente(publico.chave)).toMatchObject({ publico: true, duracao: 3000 });
    encerrarAvisosDaSessao();
    expect(obterAvisoVigente(publico.chave)).toBe(publico);
  });

  it("oferece três avisos vigentes em ordem e mantém a ação de um aviso novo", () => {
    const tentarDeNovo = vi.fn();
    publicarAvisoPublico({ severidade: "info", titulo: "Primeiro" });
    const fechar = publicarAvisoPublico({ severidade: "info", titulo: "Segundo" });
    publicarAvisoPublico({ severidade: "success", titulo: "Terceiro" });
    publicarAvisoPublico({ severidade: "error", titulo: "Quarto", tentarDeNovo });

    const vigentes = () => obterAvisos().map(({ chave }) => obterAvisoVigente(chave)?.titulo);
    expect(vigentes()).toEqual(["Segundo", "Terceiro", "Quarto"]);
    const novo = obterAvisos().at(-1);
    if (!novo) throw new Error("Aviso de ação não publicado");
    obterAvisoVigente(novo.chave)?.tentarDeNovo?.();
    expect(tentarDeNovo).toHaveBeenCalledOnce();

    removerAviso(fechar);
    expect(vigentes()).toEqual(["Terceiro", "Quarto"]);
  });
});

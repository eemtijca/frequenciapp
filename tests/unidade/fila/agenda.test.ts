// Regras puras da agenda: ocorrência pelo job.id, janela UTC e canário.
import { describe, expect, it } from "vitest";
import {
  MAXIMO_TENTATIVAS_POR_TIPO,
  evidenciaConclusivaDeNaoAplicado,
  janelaDeCincoMinutos,
  ocorrenciaDoJobId,
  tipoHabilitado,
} from "@/domain/trabalho";

describe("ocorrência do scheduler", () => {
  it("lê a ocorrência do último segmento do job.id", () => {
    const ocorrencia = Date.parse("2026-11-28T12:00:00Z");
    expect(ocorrenciaDoJobId(`repeat:indicadores-fila:${ocorrencia}`).toISOString()).toBe(
      "2026-11-28T12:00:00.000Z",
    );
    expect(ocorrenciaDoJobId(`repeat:expurgo-diario:${ocorrencia}`).getTime()).toBe(ocorrencia);
  });

  it("recusa id que não é de scheduler", () => {
    expect(() => ocorrenciaDoJobId("trabalho:abc:0")).toThrow(/ocorrência/);
    expect(() => ocorrenciaDoJobId(null)).toThrow(/ocorrência/);
  });
});

describe("janela da agenda", () => {
  it("normaliza para UTC em blocos de cinco minutos", () => {
    expect(janelaDeCincoMinutos(new Date("2026-11-28T12:07:42Z"))).toBe("2026-11-28T12:05:00.000Z");
    expect(janelaDeCincoMinutos(new Date("2026-11-28T12:10:00Z"))).toBe("2026-11-28T12:10:00.000Z");
  });
});

describe("canário", () => {
  it("lista vazia libera todos os tipos", () => {
    expect(tipoHabilitado("INDICADORES_ATUALIZAR", [])).toBe(true);
    expect(tipoHabilitado("EXPURGO_TRABALHOS", [])).toBe(true);
  });

  it("lista preenchida restringe ao catálogo", () => {
    expect(tipoHabilitado("INDICADORES_ATUALIZAR", ["INDICADORES_ATUALIZAR"])).toBe(true);
    expect(tipoHabilitado("EXPURGO_TRABALHOS", ["INDICADORES_ATUALIZAR"])).toBe(false);
  });

  it("expurgo tem três tentativas", () => {
    expect(MAXIMO_TENTATIVAS_POR_TIPO.EXPURGO_TRABALHOS).toBe(3);
    expect(MAXIMO_TENTATIVAS_POR_TIPO.INDICADORES_ATUALIZAR).toBe(5);
  });
});

describe("evidência de não aplicação", () => {
  it("só aceita códigos conclusivos anteriores à escrita", () => {
    expect(evidenciaConclusivaDeNaoAplicado("validacao")).toBe(true);
    expect(evidenciaConclusivaDeNaoAplicado("trava_ocupada")).toBe(true);
    expect(evidenciaConclusivaDeNaoAplicado("timeout")).toBe(false);
    expect(evidenciaConclusivaDeNaoAplicado("sem_confirmacao")).toBe(false);
    expect(evidenciaConclusivaDeNaoAplicado(null)).toBe(false);
  });
});

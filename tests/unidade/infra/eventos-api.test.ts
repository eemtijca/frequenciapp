// Garante o contrato mínimo dos eventos, o diagnóstico fechado e a escrita limitada.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  criarEventoDeAcesso,
  diagnosticarErro,
  emitirEventoDeAcesso,
  encerrarEscritoresDeEventos,
} from "@/infra/eventos-api";
import { criarEscritorDeEventos } from "@/infra/eventos-api-escritor";
import { ErroHttp } from "@/infra/erros";
import { idRequisicaoValido, normalizarIdRequisicao } from "@/infra/id-requisicao";

const pastas: string[] = [];
const idValido = "123e4567-e89b-48ab-9abc-123456789abc";

async function pastaTemporaria(): Promise<string> {
  const pasta = await mkdtemp(path.join(tmpdir(), "eventos-api-"));
  pastas.push(pasta);
  return pasta;
}

afterEach(async () => {
  delete process.env.LOGS_API_ARQUIVO;
  await encerrarEscritoresDeEventos();
  await Promise.all(pastas.splice(0).map((pasta) => rm(pasta, { recursive: true, force: true })));
});

describe("contrato dos eventos de acesso", () => {
  it("emite somente os campos permitidos em sucesso", () => {
    const evento = criarEventoDeAcesso({
      origem: "aplicacao",
      requestId: idValido,
      metodo: "get",
      rota: "/api/alunos/:id",
      status: 200,
      duracaoSegundos: 0.12345,
      agora: new Date("2026-12-27T12:00:00.000Z"),
    });

    expect(evento).toEqual({
      ts: "2026-12-27T12:00:00.000Z",
      origem: "aplicacao",
      request_id: idValido,
      metodo: "GET",
      rota: "/api/alunos/:id",
      status: 200,
      duracao_s: 0.123,
    });
  });

  it("não serializa mensagem nem stack da exceção", () => {
    const erro = new Error("MARCADOR-SENSIVEL-DA-EXCECAO");
    const evento = criarEventoDeAcesso({
      origem: "aplicacao",
      requestId: idValido,
      metodo: "POST",
      rota: "/api/frequencias",
      status: 500,
      duracaoSegundos: 1,
      falha: diagnosticarErro(erro),
    });
    const texto = JSON.stringify(evento);

    expect(evento).toMatchObject({
      etapa: "aplicacao",
      categoria: "erro_interno",
    });
    expect(texto).not.toContain("MARCADOR-SENSIVEL-DA-EXCECAO");
    expect(texto).not.toContain("stack");
  });

  it("descarta código fora do catálogo controlado", () => {
    const evento = criarEventoDeAcesso({
      origem: "aplicacao",
      requestId: idValido,
      metodo: "POST",
      rota: "/api/planilha",
      status: 409,
      duracaoSegundos: 0,
      falha: diagnosticarErro(new ErroHttp("falha", 409, "codigo-livre-do-cliente")),
    });

    expect(evento.codigo).toBeUndefined();
    expect(evento.categoria).toBe("conflito");
  });

  it("classifica códigos conhecidos do Prisma sem expor mensagem", () => {
    const erro = Object.assign(new Error("segredo"), {
      name: "PrismaClientKnownRequestError",
      code: "P2002",
    });
    const diagnostico = diagnosticarErro(erro);

    expect(diagnostico).toEqual({
      etapa: "persistencia",
      categoria: "conflito",
      codigo: "prisma_p2002",
    });
  });

  it("normaliza rota livre para o catálogo estático", () => {
    const evento = criarEventoDeAcesso({
      origem: "aplicacao",
      requestId: idValido,
      metodo: "GET",
      rota: "/api/alunos/nome-real",
      status: 404,
      duracaoSegundos: 0,
    });

    expect(evento.rota).toBe("/api/alunos/:id");
    expect(evento.etapa).toBe("aplicacao");
  });
});

describe("identificador de requisição", () => {
  it("aceita o formato opaco e substitui valores forjados", () => {
    expect(normalizarIdRequisicao(idValido)).toBe(idValido);
    for (const forjado of ["", "curto", "com espaço", 'aspas"quebradas', "../../etc"]) {
      const novo = normalizarIdRequisicao(forjado);
      expect(idRequisicaoValido(novo)).toBe(true);
      expect(novo).not.toBe(forjado);
    }
  });

  it("gera IDs distintos", () => {
    expect(normalizarIdRequisicao(undefined)).not.toBe(normalizarIdRequisicao(undefined));
  });
});

describe("escritor limitado de eventos", () => {
  it("rotaciona por tamanho e mantém apenas a quantidade configurada", async () => {
    const pasta = await pastaTemporaria();
    const arquivo = path.join(pasta, "app.jsonl");
    const escritor = criarEscritorDeEventos({
      arquivo,
      tamanhoMaximo: 40,
      arquivosMaximos: 3,
      filaMaxima: 100,
    });

    for (let indice = 0; indice < 8; indice += 1) {
      escritor.escrever(`${"x".repeat(30)}-${indice}\n`);
    }
    await escritor.encerrar();

    const { readdir } = await import("node:fs/promises");
    const arquivos = await readdir(pasta);
    expect(arquivos.length).toBeLessThanOrEqual(3);
    expect(escritor.estatisticas().gravados).toBe(8);
    expect(escritor.estatisticas().rotacoes).toBeGreaterThan(0);
  });

  it("grava linha JSON e nunca inclui marcador de exceção no arquivo", async () => {
    const pasta = await pastaTemporaria();
    process.env.LOGS_API_ARQUIVO = path.join(pasta, "api", "eventos.jsonl");
    emitirEventoDeAcesso({
      origem: "aplicacao",
      requestId: idValido,
      metodo: "GET",
      rota: "/api/saude",
      status: 500,
      duracaoSegundos: 0.01,
      falha: diagnosticarErro(new Error("MARCADOR-NAO-GRAVAR")),
    });
    await encerrarEscritoresDeEventos();

    const conteudo = await readFile(process.env.LOGS_API_ARQUIVO, "utf8");
    const linhas = conteudo.trim().split("\n");
    expect(linhas).toHaveLength(1);
    expect(JSON.parse(linhas[0] ?? "{}")).toMatchObject({
      request_id: idValido,
      rota: "/api/saude",
      status: 500,
      categoria: "erro_interno",
    });
    expect(conteudo).not.toContain("MARCADOR-NAO-GRAVAR");
  });
});

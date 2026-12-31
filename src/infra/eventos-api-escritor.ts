// Escritor assíncrono e limitado dos eventos de acesso da API.
import { promises as fs } from "node:fs";
import path from "node:path";

const TAMANHO_MAXIMO_PADRAO = 16 * 1024 * 1024;
const ARQUIVOS_MAXIMOS_PADRAO = 4;
const FILA_MAXIMA_PADRAO = 500;

export interface OpcoesEscritor {
  arquivo: string;
  tamanhoMaximo?: number;
  arquivosMaximos?: number;
  filaMaxima?: number;
}

export interface EstatisticasEscritor {
  gravados: number;
  descartados: number;
  rotacoes: number;
  falhas: number;
}

export interface EscritorDeEventos {
  escrever(linha: string): void;
  encerrar(): Promise<void>;
  estatisticas(): EstatisticasEscritor;
}

function arquivoDeRotacao(arquivo: string, sequencia: number): string {
  const extensao = path.extname(arquivo);
  const base = arquivo.slice(0, arquivo.length - extensao.length);
  return `${base}-${Date.now()}-${sequencia}${extensao}`;
}

/**
 * Mantém uma fila curta em memória. Quando o disco atrasa ou a fila enche,
 * o evento é descartado em vez de atrasar a resposta HTTP.
 */
export function criarEscritorDeEventos(opcoes: OpcoesEscritor): EscritorDeEventos {
  const arquivo = path.resolve(opcoes.arquivo);
  const diretorio = path.dirname(arquivo);
  const tamanhoMaximo = opcoes.tamanhoMaximo ?? TAMANHO_MAXIMO_PADRAO;
  const arquivosMaximos = Math.max(1, opcoes.arquivosMaximos ?? ARQUIVOS_MAXIMOS_PADRAO);
  const filaMaxima = Math.max(1, opcoes.filaMaxima ?? FILA_MAXIMA_PADRAO);
  const nomeBase = path.basename(arquivo, path.extname(arquivo));
  const extensao = path.extname(arquivo);

  const contagem: EstatisticasEscritor = {
    gravados: 0,
    descartados: 0,
    rotacoes: 0,
    falhas: 0,
  };
  let pendentes = 0;
  let sequencia = 0;
  let tamanhoAtual: number | null = null;
  let corrente: Promise<void> = Promise.resolve();

  async function rotacionar(): Promise<void> {
    const rotacionado = arquivoDeRotacao(arquivo, ++sequencia);
    try {
      await fs.rename(arquivo, rotacionado);
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code !== "ENOENT") throw erro;
    }
    contagem.rotacoes += 1;
    tamanhoAtual = 0;
    let nomes: string[] = [];
    try {
      nomes = await fs.readdir(diretorio);
    } catch {
      return;
    }
    const rotacionados = nomes
      .filter(
        (nome) =>
          nome.startsWith(`${nomeBase}-`) &&
          nome.endsWith(extensao) &&
          nome !== path.basename(arquivo),
      )
      .sort()
      .reverse();
    for (const antigo of rotacionados.slice(Math.max(0, arquivosMaximos - 1))) {
      await fs.unlink(path.join(diretorio, antigo)).catch(() => undefined);
    }
  }

  async function gravar(linha: string): Promise<void> {
    await fs.mkdir(diretorio, { recursive: true, mode: 0o750 });
    const bytes = Buffer.byteLength(linha, "utf8");
    if (tamanhoAtual === null) {
      try {
        tamanhoAtual = (await fs.stat(arquivo)).size;
      } catch {
        tamanhoAtual = 0;
      }
    }
    if (tamanhoAtual > 0 && tamanhoAtual + bytes > tamanhoMaximo) {
      await rotacionar();
    }
    await fs.appendFile(arquivo, linha, { encoding: "utf8", mode: 0o644 });
    tamanhoAtual += bytes;
    contagem.gravados += 1;
  }

  return {
    escrever(linha: string): void {
      if (pendentes >= filaMaxima) {
        contagem.descartados += 1;
        return;
      }
      pendentes += 1;
      corrente = corrente
        .then(() => gravar(linha))
        .catch(() => {
          contagem.falhas += 1;
          contagem.descartados += 1;
          tamanhoAtual = null;
        })
        .finally(() => {
          pendentes -= 1;
        });
    },
    async encerrar(): Promise<void> {
      await corrente;
    },
    estatisticas(): EstatisticasEscritor {
      return { ...contagem };
    },
  };
}

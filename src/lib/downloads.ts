// Downloads locais: ZIP com AES-256 sem envio da senha ao servidor
// e liberação da URL temporária depois de iniciar o download.
import { erroSenhaZip } from "@/domain/downloads";

export interface ArquivoDownload {
  blob: Blob;
  nome: string;
  /** Nome genérico: o diretório de um ZIP não é criptografado. */
  nomeNoZip: string;
  nomeZip: string;
  registro?: "grade" | "relacao" | "relatorio" | "horarios";
  /** Hash do retrato usado no PDF, enviado só para a auditoria. */
  retrato?: string;
}

/** Vários arquivos que saem juntos em um ZIP, com ou sem senha. */
export interface ConjuntoDownload {
  arquivos: { blob: Blob; nomeNoZip: string; retrato?: string }[];
  nomeZip: string;
  registro?: ArquivoDownload["registro"];
  /** O que ficou de fora do conjunto, para o aviso no fim do download. */
  aviso?: string;
}

async function montarZip(
  entradas: { blob: Blob; nomeNoZip: string }[],
  senha: string | null,
): Promise<Blob> {
  const { BlobReader, BlobWriter, ZipWriter } =
    await import("@zip.js/zip.js/lib/zip-core-native.js");
  // Sem worker, WASM ou codec externo. O conteúdo é armazenado, com AES-256
  // quando há senha.
  const escritor = new ZipWriter(new BlobWriter("application/zip"), {
    ...(senha === null ? {} : { password: senha, encryptionStrength: 3, zipCrypto: false }),
    level: 0,
    useWebWorkers: false,
  });
  try {
    for (const entrada of entradas) {
      await escritor.add(entrada.nomeNoZip, new BlobReader(entrada.blob));
    }
    return await escritor.close();
  } catch (erro) {
    await escritor.close().catch(() => undefined);
    throw erro;
  }
}

export async function protegerArquivo(
  arquivo: ArquivoDownload | ConjuntoDownload,
  senha: string,
): Promise<Blob> {
  if (erroSenhaZip(senha)) throw new Error("Senha do ZIP fora do padrão.");
  return montarZip("arquivos" in arquivo ? arquivo.arquivos : [arquivo], senha);
}

/** ZIP sem senha: evita vários downloads seguidos, que o navegador bloqueia. */
export function reunirArquivos(conjunto: ConjuntoDownload): Promise<Blob> {
  return montarZip(conjunto.arquivos, null);
}

export function baixarArquivo(blob: Blob, nome: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = nome;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // O navegador precisa consumir o Blob antes de liberar a URL.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

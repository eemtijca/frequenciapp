// Cliente HTTP do navegador: erros em português, sem cache e com
// sinalização de sessão expirada para o fluxo de reentrada.

export class ErroApi extends Error {
  status: number;
  conflito: boolean;
  codigo?: string;
  corpo?: unknown;

  constructor(
    mensagem: string,
    status: number,
    conflito = false,
    corpo?: unknown,
    codigo?: string,
  ) {
    super(mensagem);
    this.name = "ErroApi";
    this.status = status;
    this.conflito = conflito;
    this.codigo = codigo;
    this.corpo = corpo;
  }
}

export async function pedir<T>(caminho: string, opcoes?: RequestInit): Promise<T> {
  const resposta = await fetch(caminho, { ...opcoes, cache: "no-store" });
  // Um 200 que não é JSON não veio do aplicativo, e sim de uma rede que pede login, por exemplo:
  // a leitura falha como na falta de conexão.
  if (resposta.ok) return (await resposta.json()) as T;
  const dados = (await resposta.json().catch(() => ({}))) as Record<string, unknown>;
  if (resposta.status === 401 && !opcoes?.signal?.aborted && typeof window !== "undefined") {
    // O shell escuta e devolve a pessoa para a tela de entrada.
    window.dispatchEvent(new CustomEvent("sessao-expirada"));
  }
  const mensagem =
    typeof dados.error === "string" ? dados.error : "Não foi possível concluir a operação.";
  const conflito = dados.conflito === true;
  const codigo = typeof dados.codigo === "string" ? dados.codigo : undefined;
  throw new ErroApi(mensagem, resposta.status, conflito, dados, codigo);
}

export function corpoJson(dados: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(dados),
  };
}

export function corpoAlteracao(metodo: "PATCH" | "PUT" | "DELETE", dados?: unknown): RequestInit {
  if (metodo === "DELETE") return { method: "DELETE" };
  return {
    method: metodo,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(dados),
  };
}

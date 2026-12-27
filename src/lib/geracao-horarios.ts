// Uma tentativa por trabalhador. Cancelar encerra a busca sem substituir a proposta anterior.
import type { ResultadoGeracao } from "@/domain/gerador-horarios/gerar";
import type { PedidoGeracao } from "./horarios-worker";

export function calcularGrade(
  pedido: PedidoGeracao,
  sinal: AbortSignal,
): Promise<ResultadoGeracao | null> {
  return new Promise((resolver, rejeitar) => {
    if (sinal.aborted) return resolver(null);
    const worker = new Worker(new URL("./horarios-worker.ts", import.meta.url), { type: "module" });
    const limite = window.setTimeout(() => {
      encerrar();
      resolver({
        situacao: "limite",
        motivo:
          "O cálculo atingiu o limite de tempo. Revise as restrições ou tente gerar novamente.",
      });
    }, 30_000);
    function encerrar() {
      worker.terminate();
      window.clearTimeout(limite);
      sinal.removeEventListener("abort", cancelar);
    }
    function cancelar() {
      encerrar();
      resolver(null);
    }
    sinal.addEventListener("abort", cancelar, { once: true });
    worker.onmessage = ({ data }: MessageEvent<ResultadoGeracao>) => {
      encerrar();
      resolver(data);
    };
    worker.onerror = () => {
      encerrar();
      rejeitar(new Error("O cálculo da grade foi interrompido."));
    };
    worker.postMessage(pedido);
  });
}

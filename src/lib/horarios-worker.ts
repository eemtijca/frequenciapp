// Executa a busca no aparelho, fora da tela principal, sem enviar os dados a serviços externos.
import { gerarHorario } from "@/domain/gerador-horarios/gerar";
import type { PlanoSemanal } from "@/domain/gerador-horarios/plano";

export interface PedidoGeracao {
  plano: PlanoSemanal;
  rotulos: Record<string, string>;
  semente: number;
}

self.onmessage = ({ data }: MessageEvent<PedidoGeracao>) => {
  self.postMessage(gerarHorario(data.plano, data.rotulos, data.semente));
};

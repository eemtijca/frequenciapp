// Texto do momento da última leitura: só a hora no dia corrente, com a data nos demais.
import { dataNoFuso, horaNoFuso } from "@/domain/frequencia";

export function rotuloDaLeitura(instante: string | undefined, fuso: string): string {
  const hora = instante && horaNoFuso(instante, fuso);
  if (!instante || !hora) return "Ainda não atualizado";
  const data = dataNoFuso(instante, fuso);
  return data === dataNoFuso(new Date().toISOString(), fuso)
    ? `Atualizado às ${hora}`
    : `Atualizado em ${data} às ${hora}`;
}

"use client";

// Faltas do mês, alertas de benefício e dias salvos que complementam a Chamada, sem nunca travá-la.
import { useEffect, useMemo, useState } from "react";
import type { AlertaFrequenciaBeneficio } from "@/domain/beneficios-frequencia";
import type { Feriado } from "@/domain/calendario-letivo";
import { diasDoMes, type Frequencia, type ResumoAcumulado } from "@/domain/frequencia";
import { pedir } from "@/lib/api-cliente";
import { ouvirBeneficiosMudaram } from "@/lib/eventos-beneficios";

/** Enquanto carrega ou se a leitura falhar, devolve nulo e a tela só omite o complemento. */
function useComplemento<T>(caminho: string | null, versao: string): T | null {
  const chave = `${caminho}|${versao}`;
  const [carga, setCarga] = useState<{ chave: string; dados: T } | null>(null);
  useEffect(() => {
    if (!caminho) return;
    let atual = true;
    pedir<T>(caminho).then(
      (dados) => atual && setCarga({ chave, dados }),
      () => undefined,
    );
    return () => {
      atual = false;
    };
  }, [caminho, chave]);
  return carga?.chave === chave ? carga.dados : null;
}

export function useMesDaChamada(mes: string, versao: string, feriados: readonly Feriado[]) {
  // A Gestão avisa quando as regras dos benefícios mudam, pois a Chamada continua montada.
  const [versaoBeneficios, setVersaoBeneficios] = useState(0);
  useEffect(() => ouvirBeneficiosMudaram(() => setVersaoBeneficios((valor) => valor + 1)), []);
  // Só as datas dos feriados do mês entram na conta dos benefícios; o nome não muda nada.
  const diasDeFeriado = feriados
    .map((feriado) => feriado.dia)
    .filter((dia) => dia.startsWith(`${mes}-`))
    .sort()
    .join(",");

  const acumulado = useComplemento<{ resumo: ResumoAcumulado }>(
    `/api/frequencias/resumo?de=${mes}-01&ate=${diasDoMes(mes).at(-1)}`,
    versao,
  );
  const beneficios = useComplemento<{ alertas: AlertaFrequenciaBeneficio[] }>(
    `/api/frequencias/alertas-beneficios?mes=${mes}`,
    `${versao}|${versaoBeneficios}|${diasDeFeriado}`,
  );

  const acumuladoPorAluno = useMemo(
    () => new Map((acumulado?.resumo?.porAluno ?? []).map((item) => [item.alunoId, item])),
    [acumulado],
  );
  const alertasPorAluno = useMemo(() => {
    const mapa = new Map<string, AlertaFrequenciaBeneficio[]>();
    for (const alerta of beneficios?.alertas ?? []) {
      mapa.set(alerta.alunoId, [...(mapa.get(alerta.alunoId) ?? []), alerta]);
    }
    return mapa;
  }, [beneficios]);

  return { acumuladoPorAluno, alertasPorAluno };
}

/** Dias com chamada salva da turma no mês que o calendário mostra. Só busca depois que ele abre. */
export function useDiasSalvos(turmaId: string | undefined, versao: string) {
  const [mes, onMesVisivel] = useState<string | null>(null);
  const leitura = useComplemento<{ frequencias: Frequencia[] }>(
    mes && turmaId ? `/api/frequencias?mes=${mes}&turmaId=${turmaId}` : null,
    versao,
  );
  const dias = useMemo(() => new Set(leitura?.frequencias.map(({ dia }) => dia)), [leitura]);
  return { dias, onMesVisivel };
}

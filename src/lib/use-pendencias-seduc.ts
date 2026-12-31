"use client";

// Registros da Chamada Parcial de um dia que ainda faltam enviar à Seduc.
import { useEffect, useState } from "react";
import {
  exigeConferenciaSeduc,
  type RegistroPersonalizado,
} from "@/domain/frequencia-personalizada";
import { pedir } from "@/lib/api-cliente";

/** Zero enquanto o dia não foi lido ou quando a leitura falhou: o aviso é complementar. */
export function usePendenciasSeduc({
  ativo,
  dia,
  versao,
}: {
  ativo: boolean;
  dia: string;
  /** Muda para reler. */
  versao: number;
}): number {
  const [lida, setLida] = useState<{ dia: string; total: number } | null>(null);
  useEffect(() => {
    if (!ativo) return;
    const controlador = new AbortController();
    pedir<{ registros: RegistroPersonalizado[] }>(`/api/frequencias-personalizadas?dia=${dia}`, {
      signal: controlador.signal,
    })
      .then(({ registros }) => {
        if (controlador.signal.aborted) return;
        const pendentes = registros.filter(
          (registro) => exigeConferenciaSeduc(registro) && !registro.registradoSeduc,
        );
        setLida({ dia, total: pendentes.length });
      })
      .catch(() => {
        if (!controlador.signal.aborted) setLida(null);
      });
    return () => controlador.abort();
  }, [ativo, dia, versao]);
  return ativo && lida?.dia === dia ? lida.total : 0;
}

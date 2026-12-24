// Destinos de Relatórios no trilho lateral, com os mesmos controles da Gestão.
import {
  GrupoGaveta,
  ItemGaveta,
  OpcaoGaveta,
  VoltarGaveta,
} from "@/components/gestao/navegacao-gestao";
import { CATALOGO_RELATORIOS, type DestinoRelatorios } from "@/components/layout/catalogo-destinos";

export type { DestinoRelatorios };

const DESTINOS = Object.keys(CATALOGO_RELATORIOS) as DestinoRelatorios[];

/** Quem só consulta (Secretaria) lê a Grade e o Por aluno; Resumo, Histórico e movimentações ficam fora. */
export const DESTINOS_DA_CONSULTA: readonly DestinoRelatorios[] = ["grade", "aluno"];

export function OpcoesRelatorios({
  atual,
  destinos,
  onEscolher,
  onVoltar,
}: {
  atual: DestinoRelatorios | null;
  /** Destinos mostrados; sem a lista, todos. */
  destinos?: readonly DestinoRelatorios[];
  onEscolher: (destino: DestinoRelatorios) => void;
  onVoltar: () => void;
}) {
  return (
    <>
      <VoltarGaveta rotulo="Voltar ao menu principal" onVoltar={onVoltar} />
      <GrupoGaveta rotulo="Relatórios">
        {DESTINOS.filter((valor) => !destinos || destinos.includes(valor)).map((valor) => (
          <ItemGaveta key={valor}>
            <OpcaoGaveta
              rotulo={CATALOGO_RELATORIOS[valor].titulo}
              simbolo={CATALOGO_RELATORIOS[valor].icone}
              atual={atual === valor}
              onEscolher={() => onEscolher(valor)}
            />
          </ItemGaveta>
        ))}
      </GrupoGaveta>
    </>
  );
}

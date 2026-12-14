// Destinos de Relatórios no trilho lateral, com os mesmos controles da Gestão.
import {
  GrupoGaveta,
  ItemGaveta,
  OpcaoGaveta,
  VoltarGaveta,
} from "@/components/gestao/navegacao-gestao";

const DESTINOS = [
  { valor: "resumo", rotulo: "Resumo", simbolo: "monitoring" },
  { valor: "historico", rotulo: "Histórico", simbolo: "history" },
  { valor: "grade", rotulo: "Grade", simbolo: "table_view" },
  { valor: "aluno", rotulo: "Por aluno", simbolo: "person" },
  { valor: "movimentacoes", rotulo: "Saídas e Entradas", simbolo: "swap_horiz" },
] as const;

export type DestinoRelatorios = (typeof DESTINOS)[number]["valor"];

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
        {DESTINOS.filter(({ valor }) => !destinos || destinos.includes(valor)).map(
          ({ valor, rotulo, simbolo }) => (
            <ItemGaveta key={valor}>
              <OpcaoGaveta
                rotulo={rotulo}
                simbolo={simbolo}
                atual={atual === valor}
                onEscolher={() => onEscolher(valor)}
              />
            </ItemGaveta>
          ),
        )}
      </GrupoGaveta>
    </>
  );
}

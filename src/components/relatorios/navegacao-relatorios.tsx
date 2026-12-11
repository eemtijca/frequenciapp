// Destinos de Relatórios no painel lateral, com os mesmos controles da Gestão.
import ListItem from "@mui/material/ListItem";
import { OpcaoGaveta } from "@/components/gestao/navegacao-gestao";
import { iconeSimbolo } from "../ui/mui/simbolo";

const DESTINOS = [
  { valor: "resumo", rotulo: "Resumo", icone: iconeSimbolo("monitoring") },
  { valor: "historico", rotulo: "Histórico", icone: iconeSimbolo("history") },
  { valor: "grade", rotulo: "Grade", icone: iconeSimbolo("table_view") },
  { valor: "aluno", rotulo: "Por aluno", icone: iconeSimbolo("person") },
  { valor: "movimentacoes", rotulo: "Saídas e Entradas", icone: iconeSimbolo("swap_horiz") },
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
      <ListItem disablePadding>
        <OpcaoGaveta
          rotulo="Voltar ao menu principal"
          icone={iconeSimbolo("arrow_back")}
          foco="voltar"
          onEscolher={onVoltar}
        />
      </ListItem>
      {DESTINOS.filter(({ valor }) => !destinos || destinos.includes(valor)).map(
        ({ valor, rotulo, icone }) => (
          <ListItem key={valor} disablePadding>
            <OpcaoGaveta
              rotulo={rotulo}
              icone={icone}
              atual={atual === valor}
              onEscolher={() => onEscolher(valor)}
            />
          </ListItem>
        ),
      )}
    </>
  );
}

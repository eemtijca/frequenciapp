// Monta a grade real com dois gráficos e dados fictícios para testes no navegador.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import Box from "@mui/material/Box";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import { CartaoGrafico } from "@/components/bi/cartao-grafico";
import { GradePaineisBi } from "@/components/bi/grade-paineis";
import { esquemaFiltrosBi } from "@/domain/bi-analise";
import { graficoBi } from "@/domain/bi-painel";
import type { PainelBi } from "@/domain/bi-personalizacao";
import { tema } from "../../../src/theme/tema";

const filtros = esquemaFiltrosBi.parse({});
const inicial: PainelBi = {
  id: "teste",
  nome: "Teste",
  anotacao: "",
  filtros,
  graficos: [
    graficoBi("faltas", "turma", "registros", "indicador", "Primeiro"),
    graficoBi("faltas", "serie", "registros", "indicador", "Segundo"),
  ],
};
const recortes = {
  faltas: { disponivel: true as const, linhas: [], filtros, fonte: "faltas" as const },
};
const calcular = async () => [
  {
    nome: "Turma fictícia",
    grupo: "",
    referencia: "a",
    grupoReferencia: "",
    valor: 1,
    registros: 1,
    alunos: 1,
  },
];
function Fixture() {
  const [painel, setPainel] = useState(inicial);
  const [editado, setEditado] = useState("");
  const [confirmacoes, setConfirmacoes] = useState(0);
  return (
    <>
      <p data-testid="editado">{editado}</p>
      <p data-testid="confirmacoes">{confirmacoes}</p>
      <GradePaineisBi
        painel={painel}
        onAlterar={setPainel}
        recortes={recortes}
        calcular={calcular}
        onFiltrar={() => {}}
        confirmar={() => setConfirmacoes((total) => total + 1)}
        onEditar={(g) => setEditado(g.titulo)}
      />
    </>
  );
}
const raiz = document.getElementById("root");
if (!raiz) throw new Error("Elemento raiz ausente");
const tabela = graficoBi("faltas", "aluno", "registros", "tabela", "Faltas por aluno");
const calcularTabela = async () => [
  {
    nome: "QA Aluna de Nome Sintético Extenso",
    grupo: "",
    referencia: "aluna-qa-sintetica-01",
    grupoReferencia: "",
    valor: 1,
    registros: 1,
    alunos: 1,
  },
];
const params = new URLSearchParams(location.search);
const temaInicial = params.get("tema") === "dark" ? "dark" : "light";
createRoot(raiz).render(
  <ThemeProvider
    theme={tema}
    defaultMode={temaInicial}
    modeStorageKey="theme"
    disableTransitionOnChange
  >
    <CssBaseline enableColorScheme />
    <Box sx={{ p: 2 }}>
      {params.get("tela") === "tabela" ? (
        <CartaoGrafico
          config={tabela}
          filtros={filtros}
          linhas={[]}
          calcular={calcularTabela}
          onFiltrar={() => {}}
          confirmar={() => {}}
        />
      ) : (
        <Fixture />
      )}
    </Box>
  </ThemeProvider>,
);

// Monta o seletor de turma com séries de tamanhos diferentes e a situação do dia escolhida na URL.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import { SeletorTurmaChamada } from "../../../src/components/chamada/seletor-turma-chamada";
import type { Turma } from "../../../src/domain/frequencia";
import { tema } from "../../../src/theme/tema";

const opcoes = new URLSearchParams(location.search);
const SALVAS = ["1º ano-A", "2º ano-A"];
const SEM_ALUNOS = "Berçário-Única";

const turmas: Turma[] = Object.entries({
  "1º ano": ["A", "B", "C"],
  "2º ano": ["A", "B", "C", "D", "E"],
  Berçário: ["Única"],
}).flatMap(([serieNome, nomes]) =>
  nomes.map((nome) => ({
    id: `${serieNome}-${nome}`,
    serieId: serieNome,
    nome,
    rotulo: `${serieNome} ${nome}`,
    serieNome,
    horarios: [],
  })),
);
const previstas = turmas.filter(({ id }) => id !== SEM_ALUNOS);
const cobertura = {
  esperados: previstas.length,
  registrados: SALVAS.length,
  turmasPendentes: previstas.filter(({ id }) => !SALVAS.includes(id)),
  turmas: previstas.map((turma) => ({
    turma,
    esperados: 1,
    concluida: SALVAS.includes(turma.id),
  })),
};

function Cena() {
  const [turmaId, setTurmaId] = useState("1º ano-A");
  const turma = turmas.find(({ id }) => id === turmaId);
  if (!turma) throw new Error("Turma desconhecida");
  return (
    <main style={{ maxWidth: 360, padding: 16 }}>
      <SeletorTurmaChamada
        turmas={turmas}
        turma={turma}
        descricao="Hoje, 11 nov"
        cobertura={opcoes.has("sem-leitura") ? null : cobertura}
        semPrevisao={opcoes.has("feriado")}
        disabled={opcoes.has("salvando")}
        onEscolher={setTurmaId}
      />
      <output aria-label="Turma escolhida">{turmaId}</output>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Elemento raiz ausente");
createRoot(root).render(
  <StrictMode>
    <ThemeProvider theme={tema} defaultMode={opcoes.has("escuro") ? "dark" : "light"}>
      <CssBaseline enableColorScheme />
      <Cena />
    </ThemeProvider>
  </StrictMode>,
);

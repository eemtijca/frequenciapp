// Renderiza a Grade com duas turmas para conferir os downloads da folha mensal.
import { createRoot } from "react-dom/client";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import VistaGrade from "@/components/grade/vista-grade";
import { tema } from "@/theme/tema";
import {
  alunos,
  frequencias,
  HOJE,
  justificativas,
  MES,
  resumo,
  turmas,
} from "./grade-folha-mensal-dados";

const raiz = document.getElementById("root");
if (!raiz) throw new Error("Elemento raiz ausente");
createRoot(raiz).render(
  <ThemeProvider theme={tema}>
    <CssBaseline enableColorScheme />
    <main style={{ padding: 16 }}>
      <VistaGrade
        origens={turmas}
        alunos={alunos}
        frequencias={frequencias}
        resumo={resumo}
        mes={MES}
        mesCorrente={MES}
        hoje={HOJE}
        aberto
        versao={0}
        justificativas={justificativas}
        onMes={() => {}}
      />
    </main>
  </ThemeProvider>,
);

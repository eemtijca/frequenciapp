// Renderiza a Grade com três turmas para conferir os downloads da folha mensal.
import { createRoot } from "react-dom/client";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import VistaGrade from "@/components/grade/vista-grade";
import { EscopoAvisosDaSessao, ProvedorAvisos } from "@/components/ui/mui/avisos";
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
      <EscopoAvisosDaSessao autenticado>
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
      </EscopoAvisosDaSessao>
    </main>
    <ProvedorAvisos />
  </ThemeProvider>,
);

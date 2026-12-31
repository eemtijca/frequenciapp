// Reúne janela ancorada, relógio, confirmação, calendário, abas e linhas de cartão em uma tela.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { SeletorPeriodo } from "../../../src/components/ui/seletor-periodo";
import { Abas } from "../../../src/components/ui/mui/abas";
import { Botao } from "../../../src/components/ui/mui/botao";
import { DialogoConfirmacao } from "../../../src/components/ui/mui/dialogo-confirmacao";
import { LinhaAtalho } from "../../../src/components/ui/mui/linha-atalho";
import { ListaDados } from "../../../src/components/ui/mui/lista-dados";
import { Popover } from "../../../src/components/ui/mui/popover";
import { SeletorHorario } from "../../../src/components/ui/mui/seletor-horario";
import { tema } from "../../../src/theme/tema";

const ABAS = ["Enviar", "Editar", "Organizar", "Configurar"].map((rotulo) => ({
  valor: rotulo,
  rotulo,
  conteudo: `Painel ${rotulo}`,
}));

function Cena() {
  const [ancora, setAncora] = useState<HTMLElement | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [horario, setHorario] = useState("07:20");
  const [dia, setDia] = useState("2026-10-31");
  const [aba, setAba] = useState("Enviar");
  return (
    <main style={{ display: "grid", gap: 16, padding: "16px 37px" }}>
      <Botao onClick={(evento) => setAncora(evento.currentTarget)}>Abrir ajuda</Botao>
      <Popover
        aberto={ancora !== null}
        ancora={ancora}
        onFechar={() => setAncora(null)}
        rotuloAcessivel="Ajuda"
      >
        <div style={{ width: 120 }}>Texto curto</div>
      </Popover>
      <Botao onClick={() => setConfirmando(true)}>Registrar</Botao>
      <DialogoConfirmacao
        aberto={confirmando}
        titulo="Registrar saída?"
        descricao="Confira os dados."
        onCancelar={() => setConfirmando(false)}
        onConfirmar={() => setConfirmando(false)}
      >
        <ListaDados itens={[["Aluno", "Aluno Sintético"]]} />
      </DialogoConfirmacao>
      <SeletorHorario rotuloAcessivel="Horário da saída" valor={horario} onValor={setHorario} />
      <SeletorPeriodo
        modo="dia"
        calendarioSemanal
        id="dia"
        rotuloAcessivel="Dia"
        valor={dia}
        max="2026-11-30"
        onValor={setDia}
      />
      <Abas itens={ABAS} ativo={aba} onChange={setAba} rotuloAcessivel="Ações" />
      <LinhaAtalho detalhe="1º ano A">1 desistente</LinhaAtalho>
      <LinhaAtalho detalhe="1º ano B" onClick={() => undefined}>
        2 pendências
      </LinhaAtalho>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Elemento raiz ausente");
createRoot(root).render(
  <StrictMode>
    <ThemeProvider theme={tema}>
      <CssBaseline enableColorScheme />
      <LocalizationProvider dateAdapter={AdapterDayjs}>
        <Cena />
      </LocalizationProvider>
    </ThemeProvider>
  </StrictMode>,
);

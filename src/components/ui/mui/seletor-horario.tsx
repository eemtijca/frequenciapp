"use client";

// Seletor de horário em 24 horas com TimePicker, valor HH:mm, pt-BR e alvo de 48 dp.
import dayjs, { type Dayjs } from "dayjs";
import { useReduzirAnimacoesDosSeletores } from "@/theme/animacoes-da-interface";
import { TimePicker } from "@mui/x-date-pickers/TimePicker";
import { renderMultiSectionDigitalClockTimeView } from "@mui/x-date-pickers/timeViewRenderers";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { useCampo } from "./campo";

const FORMATO_HORARIO = "HH:mm";
const EXPRESSAO_HORARIO = /^(?<hora>[01]\d|2[0-3]):(?<minuto>[0-5]\d)$/;
const REFERENCIA = dayjs().hour(12).minute(0).second(0).millisecond(0);
const ROTULO_INVISIVEL = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

export function paraHorario(valor: string): Dayjs | null {
  const resultado = EXPRESSAO_HORARIO.exec(valor);
  const hora = Number(resultado?.groups?.hora);
  const minuto = Number(resultado?.groups?.minuto);
  if (!Number.isInteger(hora) || !Number.isInteger(minuto)) return null;
  return dayjs().hour(hora).minute(minuto).second(0).millisecond(0);
}

export function deHorario(valor: Dayjs | null): string {
  if (!valor || !valor.isValid()) return "";
  return valor.format(FORMATO_HORARIO);
}

export interface SeletorHorarioProps {
  id?: string;
  valor: string;
  disabled?: boolean;
  rotuloAcessivel: string;
  /** Horário atual "HH:mm"; define a referência de abertura quando o campo está vazio. */
  agora?: string;
  onValor: (valor: string) => void;
}

export function SeletorHorario({
  id,
  valor,
  disabled,
  rotuloAcessivel,
  agora,
  onValor,
}: SeletorHorarioProps) {
  const campo = useCampo();
  const reduzirAnimacoes = useReduzirAnimacoesDosSeletores();
  const idFinal = campo?.id ?? id;
  const desabilitado = disabled ?? campo?.disabled ?? false;
  const referencia = paraHorario(agora ?? "") ?? REFERENCIA;

  function focarOpcaoSelecionada() {
    const focar = () => {
      const ativo = document.activeElement;
      const dentroDoPainel =
        ativo instanceof HTMLElement &&
        (ativo.getAttribute("role") === "dialog" || ativo.closest('[role="dialog"]'));
      if (ativo !== document.body && !dentroDoPainel) return;
      document
        .querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
        ?.focus({ preventScroll: true });
    };
    requestAnimationFrame(focar);
    window.setTimeout(focar, 350);
  }

  return (
    <TimePicker
      onOpen={focarOpcaoSelecionada}
      reduceAnimations={reduzirAnimacoes}
      value={paraHorario(valor)}
      onChange={(novo) => onValor(deHorario(novo))}
      format={FORMATO_HORARIO}
      ampm={false}
      // Em telas estreitas o seletor vira diálogo e não depende da rolagem da página.
      desktopModeMediaQuery="(min-width: 600px)"
      views={["hours", "minutes"]}
      viewRenderers={{
        hours: renderMultiSectionDigitalClockTimeView,
        minutes: renderMultiSectionDigitalClockTimeView,
      }}
      timeSteps={{ minutes: 1 }}
      minutesStep={1}
      referenceDate={referencia}
      disabled={desabilitado}
      label={rotuloAcessivel}
      slotProps={{
        popper: {
          "aria-label": rotuloAcessivel,
          // O painel não pode depender da rolagem da página para mostrar a hora ativa.
          modifiers: [
            {
              name: "preventOverflow",
              options: { boundary: "viewport", rootBoundary: "viewport" },
            },
            { name: "flip", options: { boundary: "viewport", rootBoundary: "viewport" } },
          ],
        },
        textField: {
          id: idFinal,
          fullWidth: true,
          error: Boolean(campo?.erro),
          slotProps: {
            htmlInput: { "aria-describedby": campo?.descritoPor },
            input: { notched: false },
            inputLabel: { sx: ROTULO_INVISIVEL },
          },
          sx: (tema) => ({
            width: "100%",
            "& .MuiPickersOutlinedInput-root": {
              minHeight: TOKENS_LAYOUT.campo.medio,
              borderRadius: `${TOKENS_LAYOUT.campo.raio}px`,
            },
            "& .MuiPickersOutlinedInput-notchedOutline": {
              borderRadius: `${TOKENS_LAYOUT.campo.raio}px`,
            },
            "& .MuiPickersOutlinedInput-root.Mui-focused": {
              boxShadow: `0 0 0 ${TOKENS_LAYOUT.campo.foco}px color-mix(in srgb, ${tema.vars.palette.primary.main} 24%, transparent)`,
            },
          }),
        },
        openPickerButton: {
          sx: { width: TOKENS_LAYOUT.alvoToque, height: TOKENS_LAYOUT.alvoToque },
        },
        actionBar: {
          sx: { "& .MuiButton-root": { minHeight: TOKENS_LAYOUT.alvoToque } },
        },
        digitalClockItem: {
          sx: { minHeight: TOKENS_LAYOUT.alvoToque },
        },
        digitalClockSectionItem: {
          sx: { minHeight: TOKENS_LAYOUT.alvoToque },
        },
      }}
      sx={{ width: "100%" }}
    />
  );
}

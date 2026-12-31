"use client";

// Seletor de horário em 24 horas com TimePicker, valor HH:mm, pt-BR e alvo de 48 dp.
import { useId } from "react";
import dayjs, { type Dayjs } from "dayjs";
import { useReduzirAnimacoesDosSeletores } from "@/theme/animacoes-da-interface";
import { TimePicker } from "@mui/x-date-pickers/TimePicker";
import { renderMultiSectionDigitalClockTimeView } from "@mui/x-date-pickers/timeViewRenderers";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { useCampo } from "./campo";
import { BOTAO_ABRIR_SELETOR, DialogoSeletor } from "./dialogo-seletor";
import { somenteLeitor } from "@/theme/sistema";

const FORMATO_HORARIO = "HH:mm";
const EXPRESSAO_HORARIO = /^(?<hora>[01]\d|2[0-3]):(?<minuto>[0-5]\d)$/;
const REFERENCIA = dayjs().hour(12).minute(0).second(0).millisecond(0);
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
  const idPainel = useId();
  const reduzirAnimacoes = useReduzirAnimacoesDosSeletores();
  const idFinal = campo?.id ?? id;
  const desabilitado = disabled ?? campo?.disabled ?? false;
  const referencia = paraHorario(agora ?? "") ?? REFERENCIA;

  function focarOpcaoSelecionada() {
    const focar = () => {
      const ativo = document.activeElement;
      const painel = document.getElementById(idPainel);
      if (!painel || (ativo !== document.body && ativo !== painel)) return;
      painel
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
      desktopModeMediaQuery={`(min-width: ${TOKENS_LAYOUT.breakpoints.sm}px)`}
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
      slots={{ dialog: DialogoSeletor }}
      slotProps={{
        dialog: { id: idPainel, "aria-label": rotuloAcessivel },
        popper: {
          id: idPainel,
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
            inputLabel: { sx: somenteLeitor },
          },
        },
        openPickerButton: { sx: BOTAO_ABRIR_SELETOR },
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

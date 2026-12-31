"use client";

// Seletor de dia ou de mês entre as setas que levam ao período vizinho.
import type { ComponentProps, ReactNode } from "react";
import Box from "@mui/material/Box";
import { BotaoIcone } from "@/components/ui/mui/botao";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { SeletorPeriodo } from "@/components/ui/seletor-periodo";
import { mesSeguinte } from "@/domain/frequencia";
import type { NavegacaoDoDia } from "@/lib/navegacao-do-dia";
import { espaco } from "@/theme/sistema";

type SeletorProps = Omit<ComponentProps<typeof SeletorPeriodo>, "modo">;

interface Seta {
  rotulo: string;
  onClick: () => void;
  disabled?: boolean;
}

/** O campo ocupa a linha no celular e para de crescer nas telas largas. */
export function EntreSetas({
  anterior,
  seguinte,
  children,
}: {
  anterior: Seta;
  seguinte: Seta;
  children: ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: espaco.sm,
        width: "100%",
        minWidth: 0,
        maxWidth: { sm: 400 },
      }}
    >
      <BotaoIcone icone={<Simbolo nome="chevron_left" />} {...anterior} />
      <Box sx={{ flex: "1 1 0", minWidth: 0 }}>{children}</Box>
      <BotaoIcone icone={<Simbolo nome="chevron_right" />} {...seguinte} />
    </Box>
  );
}

/** Mês da tela: cada seta anda um mês, sem passar de `max`. */
export function NavegacaoMes({
  complemento = "",
  ...seletor
}: SeletorProps & {
  /** Distingue as setas quando a página tem mais de uma data: " do resumo". */
  complemento?: string;
}) {
  const { valor, max, disabled, onValor } = seletor;
  return (
    <EntreSetas
      anterior={{
        rotulo: `Mês anterior${complemento}`,
        disabled,
        onClick: () => onValor(mesSeguinte(valor, -1)),
      }}
      seguinte={{
        rotulo: `Mês seguinte${complemento}`,
        disabled: disabled || valor >= max,
        onClick: () => onValor(mesSeguinte(valor, 1)),
      }}
    >
      <SeletorPeriodo modo="mes" {...seletor} />
    </EntreSetas>
  );
}

type SeletorDoDiaProps = Omit<
  SeletorProps,
  "valor" | "onValor" | "rotulo" | "aoHoje" | "hojeAtivo" | "calendarioSemanal" | "semDomingo"
> & { nav: NavegacaoDoDia };

/** Dia governado por `useNavegacaoDoDia`: no domingo, o campo mostra a semana do resumo. */
export function SeletorDoDia({ nav, rotuloAcessivel, ...resto }: SeletorDoDiaProps) {
  return (
    <SeletorPeriodo
      modo="dia"
      calendarioSemanal
      valor={nav.domingo ?? nav.dia}
      rotulo={nav.rotuloResumo ?? undefined}
      rotuloAcessivel={nav.resumo ? "Resumo da semana" : rotuloAcessivel}
      aoHoje={nav.voltarParaHoje}
      hojeAtivo={nav.hojeAtivo}
      onValor={nav.escolherDia}
      {...resto}
    />
  );
}

export function NavegacaoDia({
  complemento = "",
  ...seletor
}: SeletorDoDiaProps & { complemento?: string }) {
  const { nav, disabled } = seletor;
  return (
    <EntreSetas
      anterior={{ rotulo: `Dia anterior${complemento}`, disabled, onClick: nav.anterior }}
      seguinte={{
        rotulo: `Dia seguinte${complemento}`,
        disabled: disabled || nav.seguinteDesabilitado,
        onClick: nav.seguinte,
      }}
    >
      <SeletorDoDia {...seletor} />
    </EntreSetas>
  );
}

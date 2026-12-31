// Etiqueta do Material UI para estados curtos de cadastros e resumos.
import type { ReactNode } from "react";
import Chip, { type ChipProps } from "@mui/material/Chip";

export type TomSelo = "neutro" | "sucesso" | "informacao" | "atencao" | "perigo";

const TONS = {
  neutro: "default",
  sucesso: "success",
  informacao: "info",
  atencao: "warning",
  perigo: "error",
} as const satisfies Record<TomSelo, ChipProps["color"]>;

export type SeloProps = Omit<ChipProps, "color" | "size" | "label" | "className" | "children"> & {
  /** Texto do selo, equivalente ao conteúdo enviado como children. */
  rotulo?: ReactNode;
  children?: ReactNode;
  tom?: TomSelo;
};

/** Selo nos tons neutro, sucesso, informação, atenção e perigo do tema. */
export function Selo({ rotulo, children, tom = "neutro", ...props }: SeloProps) {
  return <Chip label={rotulo ?? children} color={TONS[tom]} {...props} />;
}

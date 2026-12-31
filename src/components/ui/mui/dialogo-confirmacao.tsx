"use client";

// Confirmação: a janela do sistema com cancelar e confirmar, e o foco inicial em cancelar.
import { Botao } from "./botao";
import { Dialogo, type DialogoProps } from "./dialogo";

interface Props extends Pick<
  DialogoProps,
  "aberto" | "titulo" | "descricao" | "children" | "ocupado" | "onFechado" | "devolverFoco"
> {
  onConfirmar: () => void;
  onCancelar: () => void;
  rotuloConfirmar?: string;
  rotuloCancelar?: string;
  destrutivo?: boolean;
}

export function DialogoConfirmacao({
  onConfirmar,
  onCancelar,
  rotuloConfirmar = "Confirmar",
  rotuloCancelar = "Cancelar",
  destrutivo = false,
  ocupado = false,
  ...janela
}: Props) {
  return (
    <Dialogo
      {...janela}
      papel="alertdialog"
      semFechar
      fecharNoVeu={false}
      ocupado={ocupado}
      onFechar={onCancelar}
      acoes={
        <>
          <Botao data-autofocus variante="suave" disabled={ocupado} onClick={onCancelar}>
            {rotuloCancelar}
          </Botao>
          <Botao
            variante={destrutivo ? "destrutivo" : "principal"}
            disabled={ocupado}
            aria-busy={ocupado}
            onClick={onConfirmar}
          >
            {rotuloConfirmar}
          </Botao>
        </>
      }
    />
  );
}

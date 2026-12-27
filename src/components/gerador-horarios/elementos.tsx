"use client";

// Controles compartilhados pelas etapas de configuração do gerador semanal.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { Botao } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { CampoTexto } from "@/components/ui/mui/text-field";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { MenuAcoesLinha } from "@/components/ui/mui/menu-acoes-linha";
import type { PlanoSemanal } from "@/domain/gerador-horarios/plano";
import { DIAS_DA_SEMANA } from "@/domain/horarios-semanais";

export interface EditorPlano {
  plano: PlanoSemanal;
  onAjustar: (alteracoes: Partial<Omit<PlanoSemanal, "aulas">>, remocao?: string) => string | null;
}

export function diasDoPlano(plano: PlanoSemanal) {
  return DIAS_DA_SEMANA.filter((d) => plano.dias.includes(d.valor));
}

export function quantidade(valor: number, singular: string, plural: string) {
  return `${valor} ${valor === 1 ? singular : plural}`;
}

export function TituloEtapa({
  titulo,
  descricao,
  acao,
}: {
  titulo: string;
  descricao: string;
  acao?: ReactNode;
}) {
  return (
    <Stack
      direction={{ xs: "column", sm: "row" }}
      sx={{ alignItems: { sm: "center" }, justifyContent: "space-between", gap: 1.5 }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography component="h2" variant="h6">
          {titulo}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {descricao}
        </Typography>
      </Box>
      {acao}
    </Stack>
  );
}

export function AcaoEtapa({
  onClick,
  children,
  icone = "add",
  disabled,
}: {
  onClick: () => void;
  children: ReactNode;
  icone?: string;
  disabled?: boolean;
}) {
  return (
    <Botao
      variante="contorno"
      onClick={onClick}
      disabled={disabled}
      icone={<Simbolo nome={icone} tamanho={20} />}
      sx={{ flexShrink: 0 }}
    >
      {children}
    </Botao>
  );
}

export function LinhaDeCadastro({
  nome,
  descricao,
  detalhe,
  onEditar,
  onRemover,
}: {
  nome: string;
  descricao: string;
  detalhe?: ReactNode;
  onEditar: () => void;
  onRemover: () => void;
}) {
  return (
    <Stack
      direction="row"
      sx={{ alignItems: "center", gap: 1, py: 1.5, borderTop: 1, borderColor: "divider" }}
    >
      <Box sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        <Typography variant="subtitle2">{nome}</Typography>
        <Typography variant="body2" color="text.secondary">
          {descricao}
        </Typography>
        {detalhe}
      </Box>
      <MenuAcoesLinha
        rotulo={`Ações de ${nome}`}
        itens={[
          { chave: "editar", rotulo: "Editar", icone: "edit", executar: onEditar },
          {
            chave: "remover",
            rotulo: "Remover",
            icone: "delete",
            perigo: true,
            executar: onRemover,
          },
        ]}
      />
    </Stack>
  );
}

export function CampoQuantidade({
  id,
  rotulo,
  descricao,
  valor,
  onValor,
}: {
  id: string;
  rotulo: string;
  descricao?: string;
  valor: string;
  onValor: (v: string) => void;
}) {
  return (
    <Campo id={id} rotulo={rotulo} descricao={descricao}>
      <CampoTexto
        valor={valor}
        onValor={(texto) => onValor(texto.replace(/\D/g, ""))}
        inputMode="numeric"
        maxLength={3}
      />
    </Campo>
  );
}

export function AcoesEdicao({
  onFechar,
  onAplicar,
  rotulo = "Aplicar",
}: {
  onFechar: () => void;
  onAplicar: () => void;
  rotulo?: string;
}) {
  return (
    <>
      <Botao variante="texto" onClick={onFechar}>
        Cancelar
      </Botao>
      <Botao variante="principal" onClick={onAplicar}>
        {rotulo}
      </Botao>
    </>
  );
}

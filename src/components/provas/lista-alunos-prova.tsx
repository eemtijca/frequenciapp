"use client";

// Lista de alunos da prova no desenho da Chamada: cartão, número estável e marca P ou F.
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Link from "@mui/material/Link";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { estilosMarca, type EstadoDaMarca } from "@/components/chamada/estilos-marca";
import { ESTILO_ALVO_TOQUE } from "@/components/ui/mui/alvo-toque";
import { Botao } from "@/components/ui/mui/botao";
import { ESTILO_TEXTO_OCULTO } from "@/components/ui/mui/texto-de-carregamento";
import {
  enderecoNoOpenStreetMap,
  resolverLocalDoAluno,
  type LocalGravado,
  type MarcaDaProva,
  type ParticipanteDaProva,
} from "@/domain/provas-especificas";
import { TOKENS_LAYOUT } from "@/theme/layout";

export interface ApresentacaoDaFrequencia {
  pesoNome: 500 | 600;
  registro: "presente" | "ausente" | "sem-registro";
}

/** Peso do nome e rótulo do registro. Falta deixa o nome em negrito, como na Chamada. */
export function apresentacaoDaFrequencia(presente: MarcaDaProva): ApresentacaoDaFrequencia {
  if (presente === false) return { pesoNome: 600, registro: "ausente" };
  if (presente === true) return { pesoNome: 500, registro: "presente" };
  return { pesoNome: 500, registro: "sem-registro" };
}

/**
 * Número com dois dígitos na ordem da lista completa.
 * A busca e o filtro de local não renumeram: o aluno guarda a posição original.
 */
export function numerarParticipantes(idsNaOrdemCompleta: readonly string[]): Map<string, string> {
  const numeros = new Map<string, string>();
  idsNaOrdemCompleta.forEach((id, indice) => {
    numeros.set(id, String(indice + 1).padStart(2, "0"));
  });
  return numeros;
}

function textoDoLocal(resolvido: ReturnType<typeof resolverLocalDoAluno>): string {
  if (resolvido.local) {
    return resolvido.proprio ? resolvido.local : `${resolvido.local} (local da prova)`;
  }
  if (resolvido.latitude !== null && resolvido.longitude !== null) {
    return resolvido.proprio ? "Ponto no mapa" : "Ponto no mapa (local da prova)";
  }
  return "Sem local";
}

function rotuloDaMarca(presente: MarcaDaProva): string {
  if (presente === true) return "Presente";
  if (presente === false) return "Ausente";
  return "Sem registro";
}

function estadoDaMarca(presente: MarcaDaProva): EstadoDaMarca {
  if (presente === true) return "P";
  if (presente === false) return "F";
  return "vazio";
}

interface BotaoMarcaProps {
  rotulo: "Presente" | "Ausente";
  letra: "P" | "F";
  ativo: boolean;
  ocupado: boolean;
  onClick: () => void;
}

// O botão contornado do tema escuro pinta cinza[800] por cima do sx e o texto some.
// A marca fica sobre o papel, com os mesmos tokens da Chamada.
function BotaoMarca({ rotulo, letra, ativo, ocupado, onClick }: BotaoMarcaProps) {
  const estado: EstadoDaMarca = ativo ? (letra === "P" ? "P" : "F") : "vazio";
  return (
    <ButtonBase
      type="button"
      aria-label={rotulo}
      aria-pressed={ativo}
      disabled={ocupado}
      onClick={onClick}
      sx={(theme) => ({
        minWidth: TOKENS_LAYOUT.alvoToque,
        minHeight: TOKENS_LAYOUT.alvoToque,
        flexShrink: 0,
        borderRadius: 1,
        backgroundColor: "transparent",
        "&.Mui-focusVisible": {
          outline: `3px solid ${theme.vars.palette.primary.main}`,
          outlineOffset: -3,
        },
        "&.Mui-disabled": {
          backgroundColor: "transparent",
          opacity: 1,
        },
      })}
    >
      <Box
        component="span"
        aria-hidden="true"
        data-estado={estado}
        sx={(theme) => estilosMarca(theme, estado)}
      >
        {letra}
      </Box>
    </ButtonBase>
  );
}

interface LinhaProps {
  participante: ParticipanteDaProva;
  numero: string;
  prova: LocalGravado;
  turma: string;
  ocupado: boolean;
  selecionado: boolean;
  somenteLeitura: boolean;
  onSelecionar: (alunoId: string, marcado: boolean) => void;
  onMarcar: (alunoId: string, marca: MarcaDaProva) => void;
  onEditarLocal: (alunoId: string) => void;
}

function LinhaDoParticipante({
  participante,
  numero,
  prova,
  turma,
  ocupado,
  selecionado,
  somenteLeitura,
  onSelecionar,
  onMarcar,
  onEditarLocal,
}: LinhaProps) {
  const { alunoId, nome, presente } = participante;
  const apresentacao = apresentacaoDaFrequencia(presente);
  const resolvido = resolverLocalDoAluno(participante, prova);
  const temPonto = resolvido.latitude !== null && resolvido.longitude !== null;
  const estado = estadoDaMarca(presente);
  return (
    <ListItem
      disablePadding
      divider
      data-registro={apresentacao.registro}
      sx={{
        display: "block",
        backgroundColor: "background.paper",
        "&:last-of-type": { borderBottom: 0 },
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.5,
          minHeight: TOKENS_LAYOUT.tabela.linha,
          px: { xs: 0.5, sm: 1 },
          py: 0.5,
        }}
      >
        {somenteLeitura ? null : (
          <Checkbox
            checked={selecionado}
            disabled={ocupado}
            onChange={(evento) => onSelecionar(alunoId, evento.target.checked)}
            slotProps={{ input: { "aria-label": `Selecionar ${nome}` } }}
            sx={{
              flexShrink: 0,
              minWidth: TOKENS_LAYOUT.alvoToque,
              minHeight: TOKENS_LAYOUT.alvoToque,
            }}
          />
        )}
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, minWidth: 0 }}>
            <Typography
              component="span"
              variant="body2"
              data-numero={numero}
              sx={{
                minWidth: "2.25rem",
                flexShrink: 0,
                textAlign: "right",
                fontVariantNumeric: "tabular-nums",
                fontWeight: 600,
                color: "text.secondary",
              }}
            >
              {numero}
            </Typography>
            <Typography
              component="span"
              variant="body2"
              sx={{
                minWidth: 0,
                overflowWrap: "anywhere",
                fontWeight: apresentacao.pesoNome,
                textTransform: "uppercase",
                color: "text.primary",
              }}
            >
              {nome}
            </Typography>
          </Box>
          <Typography variant="caption" sx={{ color: "text.secondary", display: "block" }}>
            {turma}
            {" · "}
            {textoDoLocal(resolvido)}
            {presente === null ? " · Sem registro" : ""}
          </Typography>
          {temPonto && resolvido.latitude !== null && resolvido.longitude !== null ? (
            <Link
              href={enderecoNoOpenStreetMap(resolvido.latitude, resolvido.longitude)}
              target="_blank"
              rel="noopener noreferrer"
              variant="caption"
              sx={ESTILO_ALVO_TOQUE}
            >
              Abrir local no OpenStreetMap
              <Box component="span" sx={ESTILO_TEXTO_OCULTO}>
                {" "}
                (abre em nova aba)
              </Box>
            </Link>
          ) : null}
          {somenteLeitura ? null : (
            <Botao
              variante="texto"
              disabled={ocupado}
              onClick={() => onEditarLocal(alunoId)}
              sx={{ minHeight: TOKENS_LAYOUT.alvoToque, px: 0 }}
            >
              Alterar local
            </Botao>
          )}
        </Box>
        {somenteLeitura ? (
          <Box sx={{ display: "flex", flexShrink: 0, alignItems: "center" }}>
            {presente === null ? null : (
              <Box component="span" sx={ESTILO_TEXTO_OCULTO}>
                {rotuloDaMarca(presente)}
              </Box>
            )}
            <Box
              component="span"
              aria-hidden="true"
              data-estado={estado}
              sx={(theme) => estilosMarca(theme, estado)}
            >
              {estado === "vazio" ? "-" : estado}
            </Box>
          </Box>
        ) : (
          <Stack
            role="group"
            aria-label={`Frequência de ${nome}`}
            direction="row"
            spacing={0.5}
            sx={{ flexShrink: 0, alignItems: "center" }}
          >
            <BotaoMarca
              rotulo="Presente"
              letra="P"
              ativo={presente === true}
              ocupado={ocupado}
              onClick={() => onMarcar(alunoId, presente === true ? null : true)}
            />
            <BotaoMarca
              rotulo="Ausente"
              letra="F"
              ativo={presente === false}
              ocupado={ocupado}
              onClick={() => onMarcar(alunoId, presente === false ? null : false)}
            />
          </Stack>
        )}
      </Box>
    </ListItem>
  );
}

export interface ListaAlunosDaProvaProps {
  participantes: ParticipanteDaProva[];
  /** Ids na ordem da lista completa, antes da busca e do filtro de local. */
  ordemCompleta: readonly string[];
  prova: LocalGravado;
  rotuloTurma: (turmaId: string) => string;
  gravar: boolean;
  ocupado: boolean;
  selecionados: readonly string[];
  onSelecionar: (alunoId: string, marcado: boolean) => void;
  onSelecionarVisiveis: (ids: string[], marcado: boolean) => void;
  onMarcar: (alunoId: string, marca: MarcaDaProva) => void;
  onEditarLocal: (alunoId: string) => void;
}

/** Cartão único da frequência: cabeçalho, linhas compactas e a marca da Chamada. */
export function ListaAlunosDaProva({
  participantes,
  ordemCompleta,
  prova,
  rotuloTurma,
  gravar,
  ocupado,
  selecionados,
  onSelecionar,
  onSelecionarVisiveis,
  onMarcar,
  onEditarLocal,
}: ListaAlunosDaProvaProps) {
  const numeros = numerarParticipantes(ordemCompleta);
  const idsVisiveis = participantes.map((item) => item.alunoId);
  const visiveisMarcados = idsVisiveis.filter((id) => selecionados.includes(id)).length;
  return (
    <Paper variant="outlined" elevation={0} sx={{ overflow: "hidden" }}>
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          flexWrap: "wrap",
          borderBottom: 1,
          borderColor: "divider",
          minHeight: TOKENS_LAYOUT.alvoToque,
          px: { xs: 1, sm: 2 },
          py: 0.5,
        }}
      >
        <Typography component="h2" variant="subtitle2" sx={{ fontWeight: 600 }}>
          Alunos da prova
        </Typography>
        {gravar ? (
          <FormControlLabel
            sx={{ m: 0, minHeight: TOKENS_LAYOUT.alvoToque }}
            control={
              <Checkbox
                checked={idsVisiveis.length > 0 && visiveisMarcados === idsVisiveis.length}
                indeterminate={visiveisMarcados > 0 && visiveisMarcados < idsVisiveis.length}
                disabled={ocupado}
                onChange={(evento) => onSelecionarVisiveis(idsVisiveis, evento.target.checked)}
                slotProps={{ input: { "aria-label": "Selecionar os alunos visíveis" } }}
              />
            }
            label="Selecionar os alunos visíveis"
          />
        ) : null}
      </Box>
      <List disablePadding aria-label="Alunos da prova">
        {participantes.map((participante) => (
          <LinhaDoParticipante
            key={participante.alunoId}
            participante={participante}
            numero={numeros.get(participante.alunoId) ?? ""}
            prova={prova}
            turma={rotuloTurma(participante.turmaId)}
            ocupado={ocupado}
            selecionado={selecionados.includes(participante.alunoId)}
            somenteLeitura={!gravar}
            onSelecionar={onSelecionar}
            onMarcar={onMarcar}
            onEditarLocal={onEditarLocal}
          />
        ))}
      </List>
    </Paper>
  );
}

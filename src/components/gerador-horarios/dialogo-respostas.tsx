"use client";

// A prévia permite escolher quais disponibilidades completas substituem os bloqueios do rascunho.
import { useState } from "react";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { Alerta } from "@/components/ui/mui/alerta";
import { Botao } from "@/components/ui/mui/botao";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { Selo } from "@/components/ui/mui/selo";
import { normalizar } from "@/domain/frequencia";
import {
  previaFormulario,
  type PreviaProfessor,
  type RespostaFormulario,
} from "@/domain/gerador-horarios/formulario";
import { totalDeAulas, type PlanoSemanal, type Posicao } from "@/domain/gerador-horarios/plano";
import { DIAS_DA_SEMANA } from "@/domain/horarios-semanais";
import { CampoTexto } from "@/components/ui/mui/text-field";
import { quantidade, type EditorPlano } from "./elementos";

const situacoes = {
  alterada: "Alterada",
  igual: "Sem alteração",
  pendente: "Pendente",
  semEmail: "Sem e-mail",
  duplicada: "Duplicada",
  incompleta: "Incompleta",
};

function descrever(posicoes: Posicao[], plano: PlanoSemanal) {
  return DIAS_DA_SEMANA.flatMap(({ valor, abreviacao }) => {
    const tempos = plano.tempos.filter((t) =>
      posicoes.some((p) => p.dia === valor && p.tempoId === t.id),
    );
    return tempos.length ? [`${abreviacao} ${tempos.map((t) => t.inicio).join(", ")}`] : [];
  }).join(" · ");
}

function Detalhes({ item, plano }: { item: PreviaProfessor; plano: PlanoSemanal }) {
  switch (item.situacao) {
    case "duplicada":
      return <>Confira as linhas {item.linhas.join(", ")}. Mantenha uma resposta por professor.</>;
    case "incompleta":
      return <>Confira os horários em branco ou inválidos na linha {item.linhas[0]}.</>;
    case "semEmail":
      return <>Informe o e-mail do formulário no cadastro do professor.</>;
    case "alterada": {
      const aulas = totalDeAulas(plano.cargas.filter((c) => c.professorId === item.professor.id));
      const livres = plano.dias.length * plano.tempos.length - (item.indisponiveis?.length ?? 0);
      return (
        <>
          {item.adicionados.length > 0 && (
            <Box component="span" sx={{ display: "block" }}>
              <strong>Bloquear</strong> · {descrever(item.adicionados, plano)}
            </Box>
          )}
          {item.liberados.length > 0 && (
            <Box component="span" sx={{ display: "block" }}>
              <strong>Liberar</strong> · {descrever(item.liberados, plano)}
            </Box>
          )}
          {aulas > livres && (
            <Box component="span" sx={{ display: "block", color: "error.main" }}>
              {quantidade(aulas, "aula", "aulas")} para{" "}
              {quantidade(livres, "tempo livre", "tempos livres")}.
            </Box>
          )}
        </>
      );
    }
    default:
      return null;
  }
}

interface Props extends EditorPlano {
  respostas: RespostaFormulario[];
  origem: { arquivo: string; aba: string };
  desatualizada: boolean;
  onFechar: () => void;
}

export function DialogoRespostas({
  respostas,
  origem,
  plano,
  desatualizada,
  onAjustar,
  onFechar,
}: Props) {
  const { professores, semVinculo } = previaFormulario(plano, respostas);
  const alterados = professores.filter((p) => p.situacao === "alterada");
  const [selecionados, setSelecionados] = useState(
    () => new Set(alterados.map((p) => p.professor.id)),
  );
  const [filtro, setFiltro] = useState("");
  const [erro, setErro] = useState("");
  const busca = normalizar(filtro);
  const visiveis = professores.filter(({ professor }) =>
    normalizar(professor.nome + " " + (professor.email ?? "")).includes(busca),
  );
  const extras = semVinculo.filter((r) => normalizar(r.email ?? "").includes(busca));

  function alternar(id: number) {
    setSelecionados((atuais) => {
      const proximos = new Set(atuais);
      if (proximos.has(id)) proximos.delete(id);
      else proximos.add(id);
      return proximos;
    });
  }

  function aplicar() {
    if (desatualizada || !selecionados.size) return;
    const problema = onAjustar({
      professores: professores.map(({ professor, indisponiveis }) =>
        selecionados.has(professor.id) && indisponiveis
          ? { ...professor, indisponiveis }
          : professor,
      ),
    });
    if (problema) setErro(problema);
    else onFechar();
  }

  return (
    <Dialogo
      aberto
      telaCheiaNoCelular
      titulo="Disponibilidade dos professores"
      onFechar={onFechar}
      acoes={
        <>
          <Botao variante="suave" onClick={onFechar}>
            Cancelar
          </Botao>
          <Botao
            variante="principal"
            disabled={!selecionados.size || desatualizada}
            onClick={aplicar}
          >
            Aplicar ao rascunho
          </Botao>
        </>
      }
    >
      {desatualizada ? (
        <Alerta severity="warning">
          O planejamento mudou. Feche e confira as respostas novamente.
        </Alerta>
      ) : (
        <Stack sx={{ gap: 1.5, overflowWrap: "anywhere" }}>
          <Box>
            <Typography variant="subtitle2">
              {origem.arquivo} · {origem.aba}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {quantidade(respostas.length, "resposta", "respostas")} ·{" "}
              {quantidade(alterados.length, "alteração", "alterações")} ·{" "}
              {quantidade(
                professores.filter((p) => p.situacao === "pendente").length,
                "pendente",
                "pendentes",
              )}
            </Typography>
          </Box>
          {erro && <Alerta severity="error">{erro}</Alerta>}
          {!respostas.length && <Alerta severity="info">A aba ainda não recebeu respostas.</Alerta>}
          {alterados.length > 0 && (
            <Typography variant="body2">
              As respostas selecionadas substituem os bloqueios da semana, inclusive os manuais.
              Confira os horários a liberar antes de aplicar.
            </Typography>
          )}
          {professores.length + semVinculo.length > 6 && (
            <CampoTexto
              valor={filtro}
              onValor={setFiltro}
              tipo="search"
              placeholder="Buscar nome ou e-mail"
              ariaLabel="Buscar nome ou e-mail"
            />
          )}
          {alterados.length > 0 && (
            <Stack
              direction="row"
              sx={{
                gap: 1,
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
              }}
            >
              <Typography variant="subtitle2" aria-live="polite">
                {quantidade(selecionados.size, "selecionado", "selecionados")} de {alterados.length}
              </Typography>
              <Botao
                variante="texto"
                tamanho="pequeno"
                onClick={() =>
                  setSelecionados(
                    selecionados.size === alterados.length
                      ? new Set()
                      : new Set(alterados.map((p) => p.professor.id)),
                  )
                }
              >
                {selecionados.size === alterados.length ? "Limpar seleção" : "Selecionar todos"}
              </Botao>
            </Stack>
          )}
          {!visiveis.length && !extras.length && busca && (
            <Typography variant="body2">Nenhum resultado encontrado.</Typography>
          )}
          <Box>
            {visiveis.map((item) => {
              const { professor, situacao } = item;
              return (
                <Stack
                  key={professor.id}
                  direction="row"
                  sx={{
                    py: 1.5,
                    gap: 1,
                    borderTop: 1,
                    borderColor: "divider",
                    alignItems: "flex-start",
                  }}
                >
                  {situacao === "alterada" && (
                    <Checkbox
                      checked={selecionados.has(professor.id)}
                      onChange={() => alternar(professor.id)}
                      slotProps={{
                        input: { "aria-label": `Aplicar resposta de ${professor.nome}` },
                      }}
                    />
                  )}
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Stack
                      direction="row"
                      sx={{
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 1,
                        flexWrap: "wrap",
                      }}
                    >
                      <Typography variant="subtitle2">{professor.nome}</Typography>
                      <Selo
                        tom={
                          situacao === "alterada"
                            ? "informacao"
                            : situacao === "igual"
                              ? "sucesso"
                              : "atencao"
                        }
                      >
                        {situacoes[situacao]}
                      </Selo>
                    </Stack>
                    {professor.email && (
                      <Typography color="text.secondary" variant="body2">
                        {professor.email}
                      </Typography>
                    )}
                    <Typography component="div" variant="body2">
                      <Detalhes item={item} plano={plano} />
                    </Typography>
                  </Box>
                </Stack>
              );
            })}
          </Box>
          {extras.length > 0 && (
            <Box>
              <Typography component="h3" variant="subtitle1">
                Sem vínculo
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Confira os e-mails da planilha e do cadastro. Estas linhas ficam fora da importação.
              </Typography>
              {extras.map((r) => (
                <Typography key={r.linha} variant="body2" sx={{ mt: 1 }}>
                  Linha {r.linha} · {r.email ?? "E-mail ausente ou inválido"}
                </Typography>
              ))}
            </Box>
          )}
        </Stack>
      )}
    </Dialogo>
  );
}

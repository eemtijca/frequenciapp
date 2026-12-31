"use client";

// Cartão com os alunos da Chamada: contagem, filtros do Resumo e uma linha por aluno.
import { useMemo, useState } from "react";
import Box from "@mui/material/Box";
import Skeleton from "@mui/material/Skeleton";
import { LinhaAluno } from "@/components/chamada/linha-aluno";
import {
  ResumoChamada,
  type ContagemChamada,
  type FiltroChamada,
} from "@/components/chamada/resumo-chamada";
import { EstadoVazio } from "@/components/layout/estado-vazio";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { TextoDeCarregamento } from "@/components/ui/mui/texto-de-carregamento";
import type { AlertaFrequenciaBeneficio } from "@/domain/beneficios-frequencia";
import type {
  AcumuladoAluno,
  FaltaAluno,
  Horario,
  JustificativaConfigurada,
} from "@/domain/frequencia";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, sombraSoNoClaro, tipo } from "@/theme/sistema";

export interface AlunoDaChamada {
  id: string;
  numero: string;
  nome: string;
  /** Turma original, quando é outra e a escola mostra a origem na Chamada. */
  origem?: string;
  desistente: boolean;
  falta?: FaltaAluno;
  /** "2 de 6 aulas", quando a falta não é do dia inteiro. */
  parte: string;
  /** Justificativa por extenso, com a observação. */
  motivo: string;
}

interface Props {
  alunos: AlunoDaChamada[];
  contagem: ContagemChamada;
  carregando: boolean;
  /** O que fazer quando a turma não tem alunos. */
  ajudaSemAlunos: string;
  acumuladoPorAluno: ReadonlyMap<string, AcumuladoAluno>;
  alertasPorAluno: ReadonlyMap<string, AlertaFrequenciaBeneficio[]>;
  aulas: Horario[];
  porAula: boolean;
  salva: boolean;
  bloqueado: boolean;
  catalogo: readonly JustificativaConfigurada[];
  onMarcar: (alunoId: string, falta: FaltaAluno | null) => void;
}

const VAZIOS: Record<FiltroChamada, string> = {
  todos: "",
  faltas: "Ninguém faltou.",
  justificadas: "Nenhuma falta justificada.",
  presentes: "Nenhum presente.",
};

function passaNoFiltro({ desistente, falta, motivo }: AlunoDaChamada, filtro: FiltroChamada) {
  if (filtro === "todos") return true;
  if (desistente) return false;
  if (filtro === "presentes") return !falta;
  return filtro === "faltas" ? Boolean(falta) : Boolean(motivo);
}

/** O filtro e a justificativa aberta valem só para esta chamada: a tela troca a `key` a cada uma. */
export function ListaAlunos({
  alunos,
  contagem,
  carregando,
  ajudaSemAlunos,
  acumuladoPorAluno,
  alertasPorAluno,
  aulas,
  porAula,
  salva,
  bloqueado,
  catalogo,
  onMarcar,
}: Props) {
  const [filtro, setFiltro] = useState<FiltroChamada | null>(null);
  const [aberto, setAberto] = useState<string | null>(null);
  const opcoes = useMemo(
    () => [
      { valor: "", rotulo: "Sem justificativa" },
      ...catalogo
        .filter((item) => item.ativo)
        .map((item) => ({ valor: item.codigo, rotulo: item.rotulo })),
    ],
    [catalogo],
  );
  const visiveis = alunos.filter((aluno) => passaNoFiltro(aluno, filtro ?? "todos"));

  return (
    <Box
      component="section"
      aria-label="Alunos"
      sx={{
        // O corte arredonda o topo sem criar rolagem própria, que soltaria a faixa presa.
        overflow: "clip",
        border: `1px solid ${cor.contornoVariante}`,
        borderRadius: raio.lg,
        bgcolor: cor.fundoCartao,
        ...sombraSoNoClaro,
      }}
    >
      {carregando ? (
        <Box role="status" sx={{ display: "grid", gap: espaco.sm, p: espaco.lg }}>
          <TextoDeCarregamento>Carregando chamada...</TextoDeCarregamento>
          {[0, 1, 2].map((linha) => (
            <Skeleton key={linha} variant="rounded" height={TOKENS_LAYOUT.tabela.linha} />
          ))}
        </Box>
      ) : alunos.length === 0 ? (
        <EstadoVazio
          icone={<Simbolo nome="school" />}
          titulo="Nenhum aluno ativo nesta turma"
          descricao={ajudaSemAlunos}
        />
      ) : (
        <>
          <ResumoChamada contagem={contagem} filtro={filtro} onFiltro={setFiltro} />
          {visiveis.length === 0 ? (
            <Box
              component="p"
              role="status"
              sx={{
                m: 0,
                p: espaco.xl,
                textAlign: "center",
                ...tipo.corpoMedio,
                color: cor.naSuperficieVariante,
              }}
            >
              {VAZIOS[filtro ?? "todos"]}
            </Box>
          ) : (
            <Box
              component="ul"
              aria-label="Alunos da chamada"
              sx={{
                m: 0,
                px: { xs: espaco.lg, md: "20px" },
                py: espaco.xs,
                listStyle: "none",
                // Em duas colunas, a numeração desce a primeira e continua na segunda.
                columns: { md: 2 },
                columnGap: "44px",
                [`& > li:nth-of-type(${Math.ceil(visiveis.length / 2) + 1})`]: {
                  breakBefore: { md: "column" },
                },
                "& > li:last-of-type": { borderBottom: 0 },
              }}
            >
              {visiveis.map((aluno) => (
                <LinhaAluno
                  key={aluno.id}
                  alunoId={aluno.id}
                  nome={aluno.nome}
                  numero={aluno.numero}
                  origem={aluno.origem}
                  desistente={aluno.desistente}
                  falta={aluno.falta}
                  motivo={aluno.motivo}
                  acumulado={acumuladoPorAluno.get(aluno.id)}
                  alertas={alertasPorAluno.get(aluno.id)}
                  parte={aluno.parte}
                  aulas={aulas}
                  porAula={porAula}
                  salva={salva}
                  bloqueado={bloqueado}
                  aberto={aberto === aluno.id}
                  opcoes={opcoes}
                  onMarcar={onMarcar}
                  onAbrir={setAberto}
                />
              ))}
            </Box>
          )}
        </>
      )}
    </Box>
  );
}

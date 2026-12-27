"use client";

// Conferência das aulas por turma ou professor. No celular, um dia de cada vez.
import { useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Stack from "@mui/material/Stack";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { Theme } from "@mui/material/styles";
import { TabelaPadrao } from "@/components/layout/tabela-padrao";
import { Botao } from "@/components/ui/mui/botao";
import { GrupoOpcoes } from "@/components/ui/mui/grupo-opcoes";
import { Selecionar } from "@/components/ui/mui/selecionar";
import { Simbolo } from "@/components/ui/mui/simbolo";
import type { Turma } from "@/domain/frequencia";
import {
  mesmaPosicao,
  totalDeAulas,
  type Carga,
  type PlanoSemanal,
} from "@/domain/gerador-horarios/plano";
import { DialogoAula, type Celula } from "./dialogo-aula";
import { diasDoPlano, quantidade } from "./elementos";

type Modo = "turma" | "professor";

interface Props {
  plano: PlanoSemanal;
  turmas: Turma[];
  onEditar: (plano: PlanoSemanal) => void;
  onCargas: () => void;
}

export function Grade({ plano, turmas, onEditar, onCargas }: Props) {
  const [modo, setModo] = useState<Modo>("turma");
  const [turmaId, setTurmaId] = useState("");
  const [professorId, setProfessorId] = useState("");
  const [diaEscolhido, setDiaEscolhido] = useState(0);
  const [celula, setCelula] = useState<Celula | null>(null);
  const pequena = useMediaQuery((tema: Theme) => tema.breakpoints.down("md"));
  const porTurma = modo === "turma";
  const dias = diasDoPlano(plano);
  const selecionado = dias.find((d) => d.valor === diaEscolhido) ?? dias[0];
  const visiveis = pequena && selecionado ? [selecionado] : dias;
  const rotulos = new Map(turmas.map((t) => [t.id, t.rotulo]));
  const nomes = new Map(plano.professores.map((p) => [p.id, p.nome]));
  const atendidas = new Set(plano.cargas.map((c) => c.turmaId));
  const opcoes = porTurma
    ? turmas.filter((t) => atendidas.has(t.id)).map((t) => ({ valor: t.id, rotulo: t.rotulo }))
    : plano.professores
        .map((p) => ({ valor: String(p.id), rotulo: p.nome }))
        .sort((a, b) => a.rotulo.localeCompare(b.rotulo, "pt-BR"));
  const atual = opcoes.find((o) => o.valor === (porTurma ? turmaId : professorId)) ?? opcoes[0];
  const professor = !porTurma ? plano.professores.find((p) => String(p.id) === atual?.valor) : null;
  const cargas = plano.cargas.filter((c) =>
    porTurma ? c.turmaId === atual?.valor : c.professorId === professor?.id,
  );
  const porId = new Map(cargas.map((c) => [c.id, c]));
  const aulas = plano.aulas.filter((a) => porId.has(a.cargaId));
  const pendentes = cargas.filter(
    (c) => aulas.filter((a) => a.cargaId === c.id).length < c.aulasSemanais,
  );
  const fixas = aulas.filter((a) => a.fixa).length;
  const detalhar = (c: Carga) =>
    `${rotulos.get(c.turmaId) ?? "Turma removida"} · ${c.disciplina} · ${nomes.get(c.professorId)}`;
  if (!plano.cargas.length || !atual)
    return (
      <Stack sx={{ gap: 2, alignItems: "flex-start" }}>
        <Typography>Defina as cargas das turmas para montar a grade.</Typography>
        <Botao variante="contorno" onClick={onCargas}>
          Definir cargas
        </Botao>
      </Stack>
    );

  return (
    <Stack sx={{ gap: 2, minWidth: 0 }}>
      <Stack
        direction={{ xs: "column", sm: "row" }}
        sx={{ gap: 1.5, alignItems: { sm: "center" } }}
      >
        <GrupoOpcoes<Modo>
          rotulo="Consultar por"
          valor={modo}
          onValor={setModo}
          opcoes={[
            { valor: "turma", rotulo: "Por turma" },
            { valor: "professor", rotulo: "Por professor" },
          ]}
        />
        <Box sx={{ flex: 1, minWidth: 0, maxWidth: { sm: 460 } }}>
          <Selecionar
            valor={atual.valor}
            ariaLabel={porTurma ? "Turma da grade" : "Professor da grade"}
            opcoes={opcoes}
            buscavel={opcoes.length > 8}
            onValor={porTurma ? setTurmaId : setProfessorId}
            truncarRotuloSelecionado
          />
        </Box>
      </Stack>
      <Box>
        <Typography component="h2" variant="subtitle1" sx={{ overflowWrap: "anywhere" }}>
          {atual.rotulo} · {aulas.length} de {quantidade(totalDeAulas(cargas), "aula", "aulas")} ·{" "}
          {quantidade(fixas, "fixa", "fixas")}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {pendentes.length
            ? "Escolha um horário livre para reservar uma aula ou gere a grade completa."
            : "Selecione uma aula para mover, trocar ou fixar antes de recalcular."}
        </Typography>
      </Box>
      {pequena && (
        <Box
          role="group"
          aria-label="Dia da grade"
          sx={{
            display: "grid",
            gridTemplateColumns: `repeat(${dias.length},minmax(0,1fr))`,
            gap: 0.5,
          }}
        >
          {dias.map((dia) => (
            <Botao
              key={dia.valor}
              tamanho="pequeno"
              variante={dia === selecionado ? "principal" : "contorno"}
              sx={{ minWidth: 0, px: 0 }}
              onClick={() => setDiaEscolhido(dia.valor)}
              aria-pressed={dia === selecionado}
            >
              {dia.abreviacao}
            </Botao>
          ))}
        </Box>
      )}
      <TabelaPadrao
        caption={`Grade semanal de ${atual.rotulo}`}
        legendaOculta
        primeiraColunaFixa
        compacta
        rotuloRolagem="Grade semanal"
      >
        <TableHead>
          <TableRow>
            <TableCell scope="col">Aula</TableCell>
            {visiveis.map((dia) => (
              <TableCell
                align="center"
                key={dia.valor}
                scope="col"
                sx={{ textTransform: "capitalize" }}
              >
                {dia.rotulo}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {plano.tempos.map((tempo, i) => (
            <TableRow key={tempo.id}>
              <TableCell
                component="th"
                scope="row"
                sx={{ width: 86, fontVariantNumeric: "tabular-nums" }}
              >
                <Typography variant="subtitle2">{i + 1}ª</Typography>
                <Typography variant="caption" sx={{ display: "block" }}>
                  {tempo.inicio}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  às {tempo.fim}
                </Typography>
              </TableCell>
              {visiveis.map((dia) => {
                const posicao = { dia: dia.valor, tempoId: tempo.id };
                const aula = aulas.find((a) => mesmaPosicao(a, posicao));
                const carga = aula ? porId.get(aula.cargaId) : undefined;
                const bloqueado = professor?.indisponiveis.some((p) => mesmaPosicao(posicao, p));
                const detalhe = carga
                  ? porTurma
                    ? nomes.get(carga.professorId)
                    : rotulos.get(carga.turmaId)
                  : undefined;
                const descricao = carga
                  ? `${detalhar(carga)}${aula?.fixa ? ", fixa" : ""}`
                  : bloqueado
                    ? "Indisponível"
                    : pendentes.length
                      ? "Reservar aula"
                      : "Livre";
                return (
                  <TableCell
                    key={dia.valor}
                    align="center"
                    sx={{ p: 0.5, minWidth: 108, maxWidth: 210 }}
                  >
                    <ButtonBase
                      disabled={!carga && (bloqueado || !pendentes.length)}
                      aria-label={`${dia.rotulo} às ${tempo.inicio}, ${descricao}`}
                      onClick={() => setCelula({ ...posicao, aula })}
                      sx={{
                        width: "100%",
                        minHeight: 66,
                        py: 1,
                        px: 0.75,
                        borderRadius: 1.5,
                        flexDirection: "column",
                        gap: 0.25,
                        border: 1,
                        borderStyle: carga ? "solid" : "dashed",
                        borderColor: aula?.fixa ? "primary.main" : "divider",
                        bgcolor: carga
                          ? "action.selected"
                          : bloqueado
                            ? "action.hover"
                            : "background.paper",
                        color: carga ? "text.primary" : "text.secondary",
                        overflowWrap: "anywhere",
                        "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" },
                        "&:hover": { borderColor: "primary.main", bgcolor: "action.hover" },
                      }}
                    >
                      {carga ? (
                        <>
                          <Typography
                            component="span"
                            variant="subtitle2"
                            sx={{ color: "primary.main", lineHeight: 1.35 }}
                          >
                            {aula?.fixa && <Simbolo nome="keep" tamanho={14} preenchido />}{" "}
                            {carga.disciplina}
                          </Typography>
                          <Typography variant="caption" component="span">
                            {detalhe}
                          </Typography>
                        </>
                      ) : (
                        <>
                          <Simbolo
                            nome={bloqueado ? "block" : pendentes.length ? "add" : "remove"}
                            tamanho={18}
                          />
                          <Typography variant="caption" component="span">
                            {bloqueado ? "Indisponível" : "Livre"}
                          </Typography>
                        </>
                      )}
                    </ButtonBase>
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </TabelaPadrao>
      {celula && (
        <DialogoAula
          plano={plano}
          origem={celula}
          opcoes={pendentes}
          detalhar={detalhar}
          onAplicar={(novo) => {
            onEditar(novo);
            setCelula(null);
          }}
          onFechar={() => setCelula(null)}
        />
      )}
    </Stack>
  );
}

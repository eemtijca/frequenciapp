"use client";

// Cargas semanais por professor, disciplina e turma. A inclusão pode atender várias turmas.
import { useState } from "react";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { normalizar, type Turma } from "@/domain/frequencia";
import { proximoId } from "@/domain/gerador-horarios/edicao";
import { totalDeAulas, type Carga } from "@/domain/gerador-horarios/plano";
import { Alerta } from "@/components/ui/mui/alerta";
import { Botao } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { Selecionar } from "@/components/ui/mui/selecionar";
import { CampoTexto } from "@/components/ui/mui/text-field";
import {
  AcaoEtapa,
  AcoesEdicao,
  CampoQuantidade,
  LinhaDeCadastro,
  quantidade,
  TituloEtapa,
  type EditorPlano,
} from "./elementos";

interface Props extends EditorPlano {
  turmas: Turma[];
}

function EditarCarga({
  inicial,
  onFechar,
  turmas,
  plano,
  onAjustar,
}: Props & { inicial: Carga | null; onFechar: () => void }) {
  const [professorId, setProfessorId] = useState(
    String(
      inicial?.professorId ??
        (plano.professores.length === 1 ? plano.professores[0]?.id : "") ??
        "",
    ),
  );
  const [disciplina, setDisciplina] = useState(inicial?.disciplina ?? "");
  const [aulas, setAulas] = useState(inicial?.aulasSemanais.toString() ?? "");
  const [escolhidas, setEscolhidas] = useState<string[]>(
    inicial ? [inicial.turmaId] : turmas.length === 1 ? turmas.map((t) => t.id) : [],
  );
  const [erro, setErro] = useState("");
  const [busca, setBusca] = useState("");
  const opcoes = turmas.filter((t) => normalizar(t.rotulo).includes(normalizar(busca)));
  const professor = plano.professores.find((p) => p.id === Number(professorId));
  const total =
    totalDeAulas(
      plano.cargas.filter((c) => c.professorId === professor?.id && c.id !== inicial?.id),
    ) +
    Number(aulas) * escolhidas.length;
  const disponiveis =
    plano.dias.length * plano.tempos.length - (professor?.indisponiveis.length ?? 0);
  const limite = Math.min(disponiveis, professor?.limiteSemanal ?? disponiveis);
  function aplicar() {
    if (!professor) return setErro("Escolha um professor.");
    if (!disciplina.trim()) return setErro("Informe a disciplina.");
    if (!escolhidas.length || escolhidas.some((id) => !turmas.some((t) => t.id === id)))
      return setErro("Escolha ao menos uma turma do cadastro.");
    if (Number(aulas) < 1 || Number(aulas) > 120)
      return setErro("Informe de 1 a 120 aulas por semana para cada turma.");
    const primeiroId = proximoId(plano.cargas);
    const novas = escolhidas.map((turmaId, i) => ({
      id: inicial?.id ?? primeiroId + i,
      turmaId,
      professorId: professor.id,
      disciplina: disciplina.trim(),
      aulasSemanais: Number(aulas),
    }));
    const cargas = [...plano.cargas.filter((c) => c.id !== inicial?.id), ...novas];
    if (cargas.length > 500)
      return setErro("O planejamento comporta até 500 cargas. Reduza a seleção de turmas.");
    const problema = onAjustar({ cargas });
    if (problema) setErro(problema);
    else onFechar();
  }
  return (
    <Dialogo
      aberto
      onFechar={onFechar}
      titulo={inicial ? "Editar carga" : "Adicionar carga"}
      tamanho="medio"
      telaCheiaNoCelular
      acoes={
        <AcoesEdicao
          onAplicar={aplicar}
          onFechar={onFechar}
          rotulo={inicial ? "Aplicar" : "Adicionar carga"}
        />
      }
      alerta={erro ? <Alerta severity="error">{erro}</Alerta> : undefined}
    >
      <Stack sx={{ gap: 2 }}>
        <Campo id="gerador-professor" rotulo="Professor">
          <Selecionar
            valor={professorId}
            onValor={setProfessorId}
            placeholder="Escolha o professor"
            buscavel={plano.professores.length > 8}
            opcoes={plano.professores
              .map((p) => ({ valor: String(p.id), rotulo: p.nome }))
              .sort((a, b) => a.rotulo.localeCompare(b.rotulo, "pt-BR"))}
          />
        </Campo>
        <Campo id="gerador-disciplina" rotulo="Disciplina">
          <CampoTexto
            valor={disciplina}
            onValor={setDisciplina}
            maxLength={80}
            placeholder="Exemplo, Matemática"
            required
          />
        </Campo>
        <CampoQuantidade
          id="gerador-quantidade"
          rotulo="Aulas semanais por turma"
          valor={aulas}
          onValor={setAulas}
        />
        {inicial ? (
          <Campo id="gerador-turma" rotulo="Turma">
            <Selecionar
              valor={turmas.find((t) => t.id === escolhidas[0])?.id ?? ""}
              placeholder="Escolha a turma"
              buscavel={turmas.length > 8}
              onValor={(id) => setEscolhidas([id])}
              opcoes={turmas.map((t) => ({ valor: t.id, rotulo: t.rotulo }))}
            />
          </Campo>
        ) : (
          <Box role="group" aria-label="Turmas">
            <Typography variant="subtitle2" sx={{ mb: 1 }}>
              Turmas ({escolhidas.length})
            </Typography>
            {turmas.length > 9 && (
              <CampoTexto
                valor={busca}
                onValor={setBusca}
                ariaLabel="Buscar turma"
                tipo="search"
                placeholder="Buscar turma"
              />
            )}
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
                maxHeight: 236,
                overflowY: "auto",
                mt: 0.5,
              }}
            >
              {opcoes.map((turma) => (
                <FormControlLabel
                  key={turma.id}
                  sx={{ m: 0, minHeight: 46, overflowWrap: "anywhere" }}
                  label={turma.rotulo}
                  control={
                    <Checkbox
                      checked={escolhidas.includes(turma.id)}
                      onChange={(e) =>
                        setEscolhidas(
                          e.target.checked
                            ? [...escolhidas, turma.id]
                            : escolhidas.filter((id) => id !== turma.id),
                        )
                      }
                    />
                  }
                />
              ))}
              {!opcoes.length && (
                <Typography variant="body2" color="text.secondary">
                  Nenhuma turma encontrada.
                </Typography>
              )}
            </Box>
          </Box>
        )}
        {professor && (
          <Typography
            variant="body2"
            aria-live="polite"
            color={total > limite ? "error" : "text.secondary"}
          >
            {professor.nome} · {total} de{" "}
            {quantidade(limite, "aula disponível", "aulas disponíveis")}.
            {total > limite ? " Ajuste a carga ou a disponibilidade antes de gerar." : ""}
          </Typography>
        )}
      </Stack>
    </Dialogo>
  );
}

export function Cargas({
  onProfessores,
  onGrade,
  ...props
}: Props & { onProfessores: () => void; onGrade: () => void }) {
  const { plano, onAjustar, turmas } = props;
  const [edicao, setEdicao] = useState<Carga | null | undefined>(undefined);
  const [filtro, setFiltro] = useState("");
  const nomes = new Map(plano.professores.map((p) => [p.id, p.nome]));
  const rotulos = new Map(turmas.map((t) => [t.id, t.rotulo]));
  const cargas = plano.cargas
    .map((c) => ({
      ...c,
      nome: nomes.get(c.professorId) ?? "Professor removido",
      turma: rotulos.get(c.turmaId) ?? "Turma removida",
    }))
    .filter((c) => normalizar(`${c.disciplina} ${c.nome} ${c.turma}`).includes(normalizar(filtro)))
    .sort(
      (a, b) =>
        a.turma.localeCompare(b.turma, "pt-BR", { numeric: true }) ||
        a.disciplina.localeCompare(b.disciplina, "pt-BR"),
    );
  return (
    <Stack sx={{ gap: 2 }}>
      <TituloEtapa
        titulo="Cargas semanais"
        descricao="Associe o professor e a disciplina às turmas. A quantidade de aulas vale para cada turma selecionada."
        acao={
          <AcaoEtapa
            disabled={!plano.professores.length || !turmas.length || plano.cargas.length >= 500}
            onClick={() => setEdicao(null)}
          >
            Adicionar carga
          </AcaoEtapa>
        }
      />
      {!turmas.length && <Alerta>Cadastre as turmas na Gestão antes de incluir as cargas.</Alerta>}
      {!plano.professores.length && (
        <Botao variante="contorno" onClick={onProfessores}>
          Configurar professores
        </Botao>
      )}
      {plano.cargas.length >= 500 && (
        <Alerta severity="warning">O planejamento chegou ao limite de 500 cargas.</Alerta>
      )}
      {(plano.cargas.length > 6 || filtro) && (
        <Campo id="gerador-buscar-carga" rotulo="Buscar turma, professor ou disciplina">
          <CampoTexto tipo="search" valor={filtro} onValor={setFiltro} />
        </Campo>
      )}
      <Box>
        {filtro && !cargas.length && (
          <Typography variant="body2" color="text.secondary">
            Nenhuma carga encontrada.
          </Typography>
        )}
        {cargas.map((carga) => (
          <LinhaDeCadastro
            key={carga.id}
            nome={`${carga.turma} · ${carga.disciplina}`}
            descricao={`${carga.nome} · ${quantidade(carga.aulasSemanais, "aula", "aulas")} por semana`}
            onEditar={() => setEdicao(carga)}
            onRemover={() =>
              onAjustar(
                { cargas: plano.cargas.filter((c) => c.id !== carga.id) },
                `a carga de ${carga.disciplina} de ${carga.turma}`,
              )
            }
          />
        ))}
      </Box>
      {plano.cargas.length > 0 && (
        <Botao variante="contorno" onClick={onGrade} sx={{ alignSelf: { sm: "flex-end" } }}>
          Revisar grade
        </Botao>
      )}
      {edicao !== undefined && (
        <EditarCarga {...props} inicial={edicao} onFechar={() => setEdicao(undefined)} />
      )}
    </Stack>
  );
}

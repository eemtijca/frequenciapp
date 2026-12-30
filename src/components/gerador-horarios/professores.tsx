"use client";

// Disponibilidade semanal por professor, com bloqueio de um tempo ou de um dia inteiro.
import { Fragment, useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { normalizar } from "@/domain/frequencia";
import {
  mesmaPosicao,
  normalizarEmailProfessor,
  totalDeAulas,
  type Posicao,
  type Professor,
} from "@/domain/gerador-horarios/plano";
import { proximoId } from "@/domain/gerador-horarios/edicao";
import { Alerta } from "@/components/ui/mui/alerta";
import { Botao } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { CampoTexto } from "@/components/ui/mui/text-field";
import {
  AcaoEtapa,
  AcoesEdicao,
  CampoQuantidade,
  diasDoPlano,
  LinhaDeCadastro,
  quantidade,
  TituloEtapa,
  type EditorPlano,
} from "./elementos";
import { ImportarRespostas } from "./importar-respostas";

interface PropsEdicao extends EditorPlano {
  inicial: Professor;
  onFechar: () => void;
}

function EditarProfessor({ inicial, onFechar, plano, onAjustar }: PropsEdicao) {
  const [nome, setNome] = useState(inicial.nome);
  const [email, setEmail] = useState(inicial.email ?? "");
  const [limite, setLimite] = useState(inicial.limiteSemanal?.toString() ?? "");
  const [indisponiveis, setIndisponiveis] = useState(inicial.indisponiveis);
  const [erro, setErro] = useState("");
  const novo = !plano.professores.some((p) => p.id === inicial.id);
  const dias = diasDoPlano(plano);
  const livres = dias.length * plano.tempos.length - indisponiveis.length;
  function alternar(posicao: Posicao) {
    setIndisponiveis((atuais) =>
      atuais.some((p) => mesmaPosicao(p, posicao))
        ? atuais.filter((p) => !mesmaPosicao(p, posicao))
        : [...atuais, posicao],
    );
  }
  function alternarDia(dia: number) {
    setIndisponiveis((atuais) => {
      const restantes = atuais.filter((p) => p.dia !== dia);
      return atuais.length - restantes.length === plano.tempos.length
        ? restantes
        : [...restantes, ...plano.tempos.map((tempo) => ({ dia, tempoId: tempo.id }))];
    });
  }
  function aplicar() {
    if (!nome.trim()) return setErro("Informe o nome do professor.");
    if (limite && (Number(limite) < 1 || Number(limite) > 120))
      return setErro("Use um limite entre 1 e 120 aulas ou deixe o campo em branco.");
    const professor = {
      id: inicial.id,
      nome: nome.trim(),
      ...(email.trim() ? { email: normalizarEmailProfessor(email) } : {}),
      limiteSemanal: limite ? Number(limite) : null,
      indisponiveis,
    };
    const professores = novo
      ? [...plano.professores, professor]
      : plano.professores.map((p) => (p.id === inicial.id ? professor : p));
    const problema = onAjustar({ professores });
    if (problema) setErro(problema);
    else onFechar();
  }
  return (
    <Dialogo
      aberto
      titulo={novo ? "Adicionar professor" : "Editar professor"}
      onFechar={onFechar}
      tamanho="medio"
      telaCheiaNoCelular
      acoes={
        <AcoesEdicao
          onFechar={onFechar}
          onAplicar={aplicar}
          rotulo={novo ? "Adicionar professor" : "Aplicar"}
        />
      }
      alerta={erro ? <Alerta severity="error">{erro}</Alerta> : undefined}
    >
      <Stack sx={{ gap: 2 }}>
        <Campo id="gerador-nome" rotulo="Nome do professor">
          <CampoTexto valor={nome} onValor={setNome} maxLength={80} required />
        </Campo>
        <Campo
          id="gerador-email"
          rotulo="E-mail do formulário"
          descricao="Opcional. Use o e-mail com que o professor responde ao Google Forms."
        >
          <CampoTexto
            valor={email}
            onValor={setEmail}
            tipo="email"
            maxLength={254}
            autoComplete="off"
          />
        </Campo>
        <CampoQuantidade
          id="gerador-limite"
          rotulo="Limite semanal de aulas"
          descricao="Opcional. Em branco, vale a disponibilidade marcada."
          valor={limite}
          onValor={setLimite}
        />
        <Box>
          <Typography component="h3" variant="subtitle1">
            Disponibilidade
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Marque os horários em que o professor não pode dar aula. Toque no dia para bloquear ou
            liberar a coluna inteira.
          </Typography>
        </Box>
        <Box
          role="group"
          aria-label="Horários indisponíveis"
          sx={{
            display: "grid",
            gridTemplateColumns: `minmax(54px,1fr) repeat(${dias.length},minmax(36px,1fr))`,
            gap: 0.5,
            alignItems: "center",
            overflowX: "auto",
            p: 0.5,
          }}
        >
          <Typography variant="caption">Início</Typography>
          {dias.map((dia) => {
            const todo =
              indisponiveis.filter((p) => p.dia === dia.valor).length === plano.tempos.length;
            return (
              <ButtonBase
                key={dia.valor}
                aria-label={`${todo ? "Liberar" : "Bloquear"} ${dia.rotulo} inteira`}
                aria-pressed={todo}
                onClick={() => alternarDia(dia.valor)}
                sx={{
                  height: 42,
                  borderRadius: 1,
                  typography: "subtitle2",
                  color: todo ? "error.main" : "primary.main",
                  "&:focus-visible": { outline: "2px solid currentColor" },
                }}
              >
                {dia.abreviacao}
              </ButtonBase>
            );
          })}
          {plano.tempos.map((tempo) => (
            <Fragment key={tempo.id}>
              <Typography variant="body2" sx={{ fontVariantNumeric: "tabular-nums" }}>
                {tempo.inicio}
              </Typography>
              {dias.map((dia) => {
                const posicao = { dia: dia.valor, tempoId: tempo.id };
                const impedido = indisponiveis.some((p) => mesmaPosicao(p, posicao));
                return (
                  <ButtonBase
                    key={dia.valor}
                    aria-label={`Indisponível ${dia.rotulo} das ${tempo.inicio} às ${tempo.fim}`}
                    aria-pressed={impedido}
                    onClick={() => alternar(posicao)}
                    sx={{
                      minHeight: 44,
                      border: 1,
                      borderColor: impedido ? "error.main" : "divider",
                      borderRadius: 1,
                      color: impedido ? "error.main" : "success.main",
                      bgcolor: impedido ? "action.selected" : "background.paper",
                      "&:focus-visible": { outline: "2px solid currentColor" },
                      "&:hover": { bgcolor: "action.hover" },
                    }}
                  >
                    <Simbolo nome={impedido ? "block" : "check"} tamanho={20} />
                  </ButtonBase>
                );
              })}
            </Fragment>
          ))}
        </Box>
        <Stack
          direction="row"
          sx={{ alignItems: "center", justifyContent: "space-between", gap: 1, flexWrap: "wrap" }}
        >
          <Typography variant="body2" aria-live="polite">
            {quantidade(livres, "tempo livre", "tempos livres")} ·{" "}
            {quantidade(indisponiveis.length, "bloqueio", "bloqueios")}
          </Typography>
          <Botao
            variante="texto"
            tamanho="pequeno"
            disabled={!indisponiveis.length}
            onClick={() => setIndisponiveis([])}
          >
            Liberar todos
          </Botao>
        </Stack>
      </Stack>
    </Dialogo>
  );
}

interface PropsProfessores extends EditorPlano {
  ehAdmin: boolean;
  onContinuar: () => void;
  onFalha: (erro: unknown) => void;
}

export function Professores({ onContinuar, ehAdmin, onFalha, ...editor }: PropsProfessores) {
  const { plano, onAjustar } = editor;
  const [edicao, setEdicao] = useState<Professor | null>(null);
  const [importando, setImportando] = useState(false);
  const [filtro, setFiltro] = useState("");
  const professores = plano.professores
    .filter((p) => normalizar(p.nome).includes(normalizar(filtro)))
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  return (
    <Stack sx={{ gap: 2 }}>
      <TituloEtapa
        titulo="Professores"
        descricao="Cadastre cada professor uma vez, mesmo que ele dê aulas para várias turmas."
        acao={
          <Stack direction={{ xs: "column", md: "row" }} sx={{ gap: 1, flexShrink: 0 }}>
            <Botao
              variante="contorno"
              icone={<Simbolo nome="upload_file" tamanho={20} />}
              aria-expanded={importando}
              onClick={() => setImportando(!importando)}
            >
              Importar respostas
            </Botao>
            <AcaoEtapa
              disabled={plano.professores.length >= 250}
              onClick={() =>
                setEdicao({
                  id: proximoId(plano.professores),
                  nome: "",
                  limiteSemanal: null,
                  indisponiveis: [],
                })
              }
            >
              Adicionar professor
            </AcaoEtapa>
          </Stack>
        }
      />
      {importando && <ImportarRespostas {...editor} ehAdmin={ehAdmin} onFalha={onFalha} />}
      {plano.professores.length >= 250 && (
        <Alerta severity="warning">O planejamento chegou ao limite de 250 professores.</Alerta>
      )}
      {(plano.professores.length > 6 || filtro) && (
        <Campo id="gerador-filtrar-professor" rotulo="Buscar professor">
          <CampoTexto tipo="search" valor={filtro} onValor={setFiltro} />
        </Campo>
      )}
      {!professores.length && (
        <Typography variant="body2" color="text.secondary">
          {filtro
            ? "Nenhum professor encontrado."
            : "Ao adicionar o primeiro professor, marque os horários indisponíveis e o limite de aulas na semana."}
        </Typography>
      )}
      <Box>
        {professores.map((professor) => {
          const aulas = totalDeAulas(plano.cargas.filter((c) => c.professorId === professor.id));
          const livres = plano.dias.length * plano.tempos.length - professor.indisponiveis.length;
          const limite = Math.min(livres, professor.limiteSemanal ?? livres);
          return (
            <LinhaDeCadastro
              key={professor.id}
              nome={professor.nome}
              descricao={`${aulas} de ${quantidade(limite, "aula possível", "aulas possíveis")} · ${quantidade(professor.indisponiveis.length, "bloqueio", "bloqueios")}`}
              detalhe={
                aulas > limite && (
                  <Typography variant="body2" color="error">
                    A carga excede a disponibilidade em{" "}
                    {quantidade(aulas - limite, "aula", "aulas")}.
                  </Typography>
                )
              }
              onEditar={() => setEdicao(professor)}
              onRemover={() =>
                onAjustar(
                  { professores: plano.professores.filter((p) => p.id !== professor.id) },
                  professor.nome,
                )
              }
            />
          );
        })}
      </Box>
      {plano.professores.length > 0 && (
        <Box sx={{ alignSelf: { xs: "stretch", sm: "flex-end" } }}>
          <Botao
            variante="principal"
            larguraTotal
            onClick={onContinuar}
            iconeFim={<Simbolo nome="arrow_forward" tamanho={18} />}
          >
            Definir cargas
          </Botao>
        </Box>
      )}
      {edicao && <EditarProfessor {...editor} inicial={edicao} onFechar={() => setEdicao(null)} />}
    </Stack>
  );
}

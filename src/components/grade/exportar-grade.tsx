"use client";

// Botão Exportar da Grade: uma janela com as saídas da turma, cada uma com nome e descrição,
// e em seguida a senha do arquivo ou a prévia da planilha da escola.
import { useId, useMemo, useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import DialogoDownload from "@/components/conta/dialogo-download";
import DialogoEnvio, { useEstadoPlanilha } from "@/components/grade/dialogo-envio";
import { Botao } from "@/components/ui/mui/botao";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { AlertaCompacto } from "@/components/ui/mui/tela-estado";
import { ESTILO_TRILHO, estiloOpcaoDoTrilho } from "@/components/ui/mui/trilho";
import type { Feriado, PeriodoLetivo } from "@/domain/calendario-letivo";
import { avisosDaFolhaMensal, situacaoDoMes, type AvisoDaFolha } from "@/domain/folha-mensal";
import {
  nomeCurtoDaTurma,
  nomeDoMes,
  rotuloDataCurta,
  rotuloMes,
  type Aluno,
  type Frequencia,
  type LinhaGrade,
  type Turma,
} from "@/domain/frequencia";
import {
  csvDaGrade,
  folhaDaTurma,
  folhaDoPeriodo,
  folhasDasTurmas,
  relatorioDoPeriodo,
} from "@/lib/arquivos-da-grade";
import { useAvisosDaSessao } from "@/lib/avisos";
import { cor, espaco, raio, tabular, tipo, transicaoCores, veuDoPonteiro } from "@/theme/sistema";

type Formato = "folha" | "relatorio" | "csv" | "planilha";

interface Props {
  turma: Turma;
  /** Todas as turmas de origem, na ordem da lista. */
  turmas: Turma[];
  alunos: Aluno[];
  /** Chamadas que a Grade mostra. */
  frequencias: Frequencia[];
  /** Mês da Grade; ausente quando ela mostra outro período. */
  mes?: string;
  dias: string[];
  linhas: LinhaGrade[];
  hoje: string;
  feriados: Feriado[];
  periodosLetivos: PeriodoLetivo[];
  podeEnviarParaPlanilha: boolean;
  disabled: boolean;
}

/** "saindo" espera a escolha deixar a tela, para a janela seguinte devolver o foco ao botão. */
type Passo = "fechado" | "escolha" | "saindo" | "arquivo" | "planilha";

function Opcao({
  grupo,
  nome,
  descricao,
  escolhida,
  onEscolher,
}: {
  grupo: string;
  nome: string;
  descricao: string;
  escolhida: boolean;
  onEscolher: () => void;
}) {
  return (
    <Box
      component="label"
      sx={{
        display: "flex",
        alignItems: "center",
        gap: espaco.md,
        minHeight: 60,
        px: "14px",
        py: "9px",
        border: `1px solid ${escolhida ? cor.primaria : cor.contornoVariante}`,
        borderRadius: raio.lg,
        bgcolor: escolhida ? cor.secundariaContainer : cor.fundoRealce,
        color: escolhida ? cor.naSecundariaContainer : cor.naSuperficie,
        cursor: "pointer",
        ...tipo.tituloMedio,
        ...transicaoCores,
        ...veuDoPonteiro,
      }}
    >
      <Box component="span" sx={{ flex: "1 1 0", minWidth: 0, display: "grid", gap: "1px" }}>
        {nome}
        <Box
          component="small"
          sx={{ ...tipo.corpoPequeno, color: escolhida ? "inherit" : cor.naSuperficieVariante }}
        >
          {descricao}
        </Box>
      </Box>
      <Box
        component="input"
        type="radio"
        name={grupo}
        checked={escolhida}
        onChange={onEscolher}
        sx={{
          appearance: "none",
          flex: "none",
          display: "grid",
          placeItems: "center",
          width: 22,
          height: 22,
          m: 0,
          border: `1.5px solid ${cor.contorno}`,
          borderRadius: "50%",
          "&:checked": { borderColor: cor.primaria, bgcolor: cor.primaria, color: cor.naPrimaria },
          "&:checked::before": {
            content: '""',
            width: 5,
            height: 9,
            border: "solid currentColor",
            borderWidth: "0 2px 2px 0",
            transform: "translateY(-1px) rotate(45deg)",
          },
        }}
      />
    </Box>
  );
}

function DiasSemChamada({ avisos }: { avisos: AvisoDaFolha[] }) {
  return (
    <Box sx={{ ...tipo.corpoMedio, color: cor.naSuperficieVariante }}>
      Dias letivos sem chamada não viram coluna.
      <Box
        component="ul"
        aria-label="Turmas com dia letivo sem chamada"
        tabIndex={0}
        sx={{ m: 0, mt: espaco.xs, pl: "20px", maxHeight: 120, overflowY: "auto", ...tabular }}
      >
        {avisos.map(({ turma, semFolha, diasSemChamada }) => (
          <li key={turma}>
            {turma}:{" "}
            {semFolha
              ? "sem chamada no mês, fica sem folha"
              : diasSemChamada.map(rotuloDataCurta).join(", ")}
          </li>
        ))}
      </Box>
    </Box>
  );
}

export function ExportarGrade({
  turma,
  turmas,
  alunos,
  frequencias,
  mes,
  dias,
  linhas,
  hoje,
  feriados,
  periodosLetivos,
  podeEnviarParaPlanilha,
  disabled,
}: Props) {
  const { avisarSucesso } = useAvisosDaSessao();
  const { estado: planilha, recarregar } = useEstadoPlanilha(podeEnviarParaPlanilha);
  const grupo = useId();
  const [passo, setPasso] = useState<Passo>("fechado");
  const [formato, setFormato] = useState<Formato>("folha");
  const [todas, setTodas] = useState(false);
  const [parcial, setParcial] = useState(false);
  const [erro, setErro] = useState("");

  const folhaMensal = formato === "folha" && mes !== undefined;
  const situacao = mes ? situacaoDoMes(mes, hoje, periodosLetivos) : "fechado";
  const avisos = useMemo(
    () =>
      passo === "escolha" && folhaMensal
        ? avisosDaFolhaMensal({
            mes,
            hoje,
            turmas: todas ? turmas : [turma],
            alunos,
            frequencias,
            horarios: turmas.flatMap(({ horarios }) => horarios),
            feriados,
            periodos: periodosLetivos,
          })
        : [],
    [
      passo,
      folhaMensal,
      mes,
      hoje,
      todas,
      turmas,
      turma,
      alunos,
      frequencias,
      feriados,
      periodosLetivos,
    ],
  );

  const de = dias[0] ?? hoje;
  const ate = dias.at(-1) ?? hoje;
  const opcoes: [Formato, string, string][] = [
    [
      "folha",
      mes ? "Folha mensal" : "Folha de frequência",
      mes ? "PDF para imprimir, uma página por turma" : "PDF para imprimir, com os dias do período",
    ],
    ["relatorio", "Relatório da grade", "PDF com totais e legenda"],
    ["csv", "Arquivo CSV", "Abre no Excel e no Google Planilhas"],
  ];
  if (planilha?.podeEnviar) {
    opcoes.push(["planilha", "Planilha da escola", "Envia as chamadas ao Google"]);
  }

  function escolher(proximo: Formato) {
    setFormato(proximo);
    setErro("");
  }

  function continuar() {
    if (folhaMensal && situacao === "futuro") {
      setErro("O mês ainda não começou.");
    } else if (folhaMensal && situacao === "aberto" && !parcial) {
      setErro("Confirme a geração da folha parcial.");
    } else {
      setPasso("saindo");
    }
  }

  function preparar(_senhaAdmin: string, progresso: (texto: string) => void) {
    if (formato === "csv") {
      const rotulos = new Map(turmas.map(({ id, rotulo }) => [id, rotulo]));
      return csvDaGrade(turma, dias, linhas, (id) => rotulos.get(id) ?? "");
    }
    if (formato === "relatorio") return relatorioDoPeriodo(turma.id, dias, hoje);
    if (!mes) return folhaDoPeriodo(turma.id, dias, hoje);
    const folha = { mes, hoje, aberto: situacao === "aberto" };
    if (!todas) return folhaDaTurma(turma.id, folha);
    const comAlunos = turmas.flatMap(({ id, rotulo }) => {
      const daTurma = alunos.filter((aluno) => aluno.turmaOriginalId === id);
      const comAtivos = daTurma.some(({ ativo }) => ativo);
      return daTurma.length > 0 ? { id, rotulo, comAtivos } : [];
    });
    return folhasDasTurmas(comAlunos, folha, progresso);
  }

  const varias = folhaMensal && todas;
  const nomeDoPeriodo = !mes
    ? "período"
    : (mes.slice(0, 4) === hoje.slice(0, 4) ? nomeDoMes(mes) : rotuloMes(mes)).toLowerCase();

  return (
    <>
      <Botao
        variante="contorno"
        tamanho="pequeno"
        icone={<Simbolo nome="download" />}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => {
          setFormato("folha");
          setTodas(false);
          setParcial(false);
          setErro("");
          setPasso("escolha");
        }}
      >
        Exportar
      </Botao>
      <Dialogo
        aberto={passo === "escolha"}
        onFechar={() => setPasso("fechado")}
        onFechado={() => {
          if (passo === "saindo") setPasso(formato === "planilha" ? "planilha" : "arquivo");
        }}
        titulo={`Exportar ${nomeDoPeriodo}`}
        descricao={
          mes || de === ate
            ? `${turma.rotulo}${mes ? "" : `, ${rotuloDataCurta(de)}`}`
            : `${turma.rotulo}, ${rotuloDataCurta(de)} a ${rotuloDataCurta(ate)}`
        }
        acoes={
          <>
            <Botao variante="suave" onClick={() => setPasso("fechado")}>
              Cancelar
            </Botao>
            <Botao variante="principal" onClick={continuar}>
              Continuar
            </Botao>
          </>
        }
      >
        <Box role="radiogroup" aria-label="O que exportar" sx={{ display: "grid", gap: espaco.sm }}>
          {opcoes.map(([valor, nome, descricao]) => (
            <Opcao
              key={valor}
              grupo={grupo}
              nome={nome}
              descricao={descricao}
              escolhida={valor === formato}
              onEscolher={() => escolher(valor)}
            />
          ))}
        </Box>
        {folhaMensal && (
          <>
            <Box role="group" aria-label="Turmas na folha" sx={ESTILO_TRILHO}>
              {[false, true].map((valor) => (
                <ButtonBase
                  key={String(valor)}
                  type="button"
                  aria-pressed={valor === todas}
                  onClick={() => setTodas(valor)}
                  sx={estiloOpcaoDoTrilho(valor === todas)}
                >
                  {valor ? "Todas as turmas" : `Só ${nomeCurtoDaTurma(turma)}`}
                </ButtonBase>
              ))}
            </Box>
            {avisos.length > 0 && <DiasSemChamada avisos={avisos} />}
            {situacao === "aberto" && (
              <FormControlLabel
                control={
                  <Checkbox
                    checked={parcial}
                    onChange={(evento) => {
                      setParcial(evento.target.checked);
                      setErro("");
                    }}
                  />
                }
                label="O mês ainda está aberto. Gerar a folha parcial."
                slotProps={{ typography: { variant: "body2" } }}
              />
            )}
          </>
        )}
        {erro && <AlertaCompacto variante="dados_invalidos" descricao={erro} tamanho="linha" />}
      </Dialogo>
      <DialogoDownload
        aberto={passo === "arquivo"}
        onAbrir={(aberto) => !aberto && setPasso("fechado")}
        preparar={preparar}
        varios={varias}
        onConcluido={(baixado) =>
          "arquivos" in baixado
            ? avisarSucesso("Folhas baixadas.", baixado.aviso)
            : avisarSucesso("Arquivo baixado.")
        }
      />
      {planilha?.podeEnviar && (
        <DialogoEnvio
          aberto={passo === "planilha"}
          onAbrir={(aberto) => !aberto && setPasso("fechado")}
          turmaOriginalId={turma.id}
          rotulo={turma.rotulo}
          de={de}
          ate={ate}
          modoCompleto={planilha.modo === "completo"}
          aoConcluir={() => void recarregar()}
        />
      )}
    </>
  );
}

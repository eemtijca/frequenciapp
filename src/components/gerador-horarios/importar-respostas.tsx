"use client";

// A administração vincula a aba. A equipe autorizada lê as respostas sob demanda.
import { useEffect, useState } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { Acordeao } from "@/components/ui/mui/acordeao";
import { Alerta } from "@/components/ui/mui/alerta";
import { Botao } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { DialogoConfirmacao } from "@/components/ui/mui/dialogo-confirmacao";
import { Selecionar } from "@/components/ui/mui/selecionar";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { modeloFormulario, type RespostaFormulario } from "@/domain/gerador-horarios/formulario";
import type { PlanoSemanal } from "@/domain/gerador-horarios/plano";
import { corpoAlteracao, corpoJson, pedir } from "@/lib/api-cliente";
import { mensagemAmigavel, useAvisosDaSessao } from "@/lib/avisos";
import { escolherPlanilhaGoogle } from "@/lib/seletor-google";
import { useAcaoUnicaComChave } from "@/lib/use-acao-unica";
import { DialogoRespostas } from "./dialogo-respostas";
import type { EditorPlano } from "./elementos";

const rota = "/api/gerador-horarios/formulario";
interface Origem {
  arquivo: string;
  aba: string;
}
interface Configuracao {
  origem: Origem | null;
  conectado?: boolean;
}
interface Arquivo {
  id: string;
  nome?: string;
  abas: { id: number; nome: string }[];
}
interface Leitura {
  origem: Origem;
  respostas: RespostaFormulario[];
}
interface Props extends EditorPlano {
  ehAdmin: boolean;
  onFalha: (erro: unknown) => void;
}

function Modelo({ plano }: { plano: PlanoSemanal }) {
  const { titulos, linhas, opcoes } = modeloFormulario(plano);
  const { avisarSucesso, avisarErro } = useAvisosDaSessao();
  async function copiar() {
    try {
      await navigator.clipboard.writeText(linhas.join("\n"));
      avisarSucesso("Horários copiados.", "Cole na primeira linha da grade do Google Forms.");
    } catch (erro) {
      avisarErro(erro, { contexto: "Selecione e copie os horários do modelo." });
    }
  }
  return (
    <Acordeao titulo="Como montar o formulário" nivelTitulo="h4">
      <Stack sx={{ gap: 1.5 }}>
        <Typography variant="body2">
          No Google Forms, ative a coleta de e-mails verificados e limite a uma resposta por pessoa.
          Crie uma grade de múltipla escolha para cada dia, com estes títulos exatos.
        </Typography>
        <Typography variant="subtitle2">{titulos.join(" · ")}</Typography>
        <Typography variant="body2">
          Use os horários abaixo como linhas e as opções <strong>{opcoes.join(" e ")}</strong> como
          colunas. Exija uma resposta em cada linha e permita repetir a coluna.
        </Typography>
        <Box sx={{ bgcolor: "action.hover", p: 1.5, borderRadius: 1 }}>
          <Typography
            component="pre"
            variant="body2"
            sx={{ fontVariantNumeric: "tabular-nums", userSelect: "text" }}
          >
            {linhas.join("\n")}
          </Typography>
          <Botao
            variante="texto"
            tamanho="pequeno"
            icone={<Simbolo nome="content_copy" tamanho={18} />}
            onClick={() => void copiar()}
          >
            Copiar horários
          </Botao>
        </Box>
        <Typography variant="body2">
          Na aba Respostas do Forms, crie uma planilha exclusiva. Compartilhe o mesmo link do
          formulário com os professores. Oriente a incluir o tempo de deslocamento entre escolas.
        </Typography>
      </Stack>
    </Acordeao>
  );
}

export function ImportarRespostas({ ehAdmin, onFalha, ...editor }: Props) {
  const { plano } = editor;
  const [config, setConfig] = useState<Configuracao>();
  const [arquivo, setArquivo] = useState<Arquivo>();
  const [aba, setAba] = useState("");
  const [erro, setErro] = useState("");
  const [remover, setRemover] = useState(false);
  const [previa, setPrevia] = useState<Leitura & { plano: PlanoSemanal }>();
  const { avisarSucesso } = useAvisosDaSessao();
  const { executar, chaveAtiva } = useAcaoUnicaComChave();
  const ocupado = chaveAtiva !== null;
  const semana = { dias: plano.dias, tempos: plano.tempos };

  useEffect(() => {
    const controle = new AbortController();
    pedir<Configuracao>(rota, { signal: controle.signal })
      .then((dados) => {
        if (!controle.signal.aborted) setConfig(dados);
      })
      .catch((falha) => {
        if (controle.signal.aborted) return;
        setErro(mensagemAmigavel(falha, "Não foi possível consultar a origem das respostas."));
        onFalha(falha);
      });
    return () => controle.abort();
  }, [onFalha]);

  function realizar(chave: string, acao: () => Promise<void>) {
    void executar(chave, async () => {
      setErro("");
      try {
        await acao();
      } catch (falha) {
        setErro(
          mensagemAmigavel(
            falha,
            "Não foi possível acessar a planilha. Confira a conexão e tente novamente.",
          ),
        );
        onFalha(falha);
      }
    });
  }

  async function escolher() {
    const escolhido = await escolherPlanilhaGoogle();
    if (!escolhido) return;
    const { abas } = await pedir<Pick<Arquivo, "abas">>(rota, corpoJson({ id: escolhido.id }));
    setArquivo({ ...escolhido, abas });
    setAba(abas.length === 1 && abas[0] ? String(abas[0].id) : "");
  }

  async function vincular() {
    if (!arquivo || !aba) return;
    const { origem } = await pedir<Configuracao>(
      rota,
      corpoAlteracao("PUT", { id: arquivo.id, abaId: Number(aba), semana }),
    );
    setConfig({ ...config, origem });
    setArquivo(undefined);
    avisarSucesso("Aba de respostas vinculada.");
  }

  async function desvincular() {
    setRemover(false);
    await pedir(rota, corpoAlteracao("DELETE"));
    setConfig({ ...config, origem: null });
    avisarSucesso("Planilha desvinculada.");
  }

  async function conferir() {
    const dados = await pedir<Leitura>(`${rota}/respostas`, corpoJson({ semana }));
    setConfig({ ...config, origem: dados.origem });
    setPrevia({ ...dados, plano });
  }

  return (
    <Stack
      role="region"
      aria-label="Google Forms"
      sx={{
        gap: 1.5,
        p: 2,
        border: 1,
        borderColor: "divider",
        borderRadius: 2,
        minWidth: 0,
        overflowWrap: "anywhere",
      }}
    >
      <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
        <Simbolo nome="assignment" sx={{ color: "primary.main" }} />
        <Typography component="h3" variant="subtitle1">
          Google Forms
        </Typography>
      </Stack>
      {!config && !erro && (
        <Typography role="status" variant="body2">
          Consultando a planilha...
        </Typography>
      )}
      {config && !arquivo && (
        <>
          {config.origem ? (
            <Box>
              <Typography variant="subtitle2">{config.origem.arquivo}</Typography>
              <Typography variant="body2" color="text.secondary">
                Aba {config.origem.aba}
              </Typography>
            </Box>
          ) : (
            <Typography variant="body2">
              {ehAdmin
                ? "Escolha a planilha que recebe as respostas do formulário da escola."
                : "A administração precisa vincular a planilha de respostas do Google Forms."}
            </Typography>
          )}
          {ehAdmin && config.conectado === false && (
            <Alerta severity="info">
              Conecte a conta Google em Gestão, Configurações, Planilhas, Planilha de frequência.
            </Alerta>
          )}
          <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>
            {config.origem && (
              <Botao
                variante="principal"
                carregando={chaveAtiva === "ler"}
                disabled={ocupado}
                onClick={() => realizar("ler", conferir)}
              >
                Conferir respostas
              </Botao>
            )}
            {ehAdmin && config.conectado && (
              <Botao
                variante="contorno"
                icone={<Simbolo nome="folder_open" tamanho={20} />}
                carregando={chaveAtiva === "escolher"}
                disabled={ocupado}
                onClick={() => realizar("escolher", escolher)}
              >
                {config.origem ? "Trocar planilha" : "Escolher planilha"}
              </Botao>
            )}
            {ehAdmin && config.origem && (
              <Botao variante="texto" disabled={ocupado} onClick={() => setRemover(true)}>
                Desvincular
              </Botao>
            )}
          </Stack>
        </>
      )}
      {arquivo && ehAdmin && (
        <>
          {arquivo.nome && <Typography variant="subtitle2">{arquivo.nome}</Typography>}
          <Campo
            id="formulario-aba"
            rotulo="Aba de respostas"
            descricao="A equipe com acesso ao gerador poderá consultar os e-mails e a disponibilidade desta aba."
          >
            <Selecionar
              valor={aba}
              onValor={setAba}
              disabled={ocupado}
              opcoes={arquivo.abas.map((a) => ({ valor: String(a.id), rotulo: a.nome }))}
            />
          </Campo>
          <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>
            <Botao
              variante="principal"
              disabled={ocupado || !aba}
              carregando={chaveAtiva === "vincular"}
              onClick={() => realizar("vincular", vincular)}
            >
              Vincular aba
            </Botao>
            <Botao
              variante="texto"
              disabled={ocupado}
              onClick={() => {
                setArquivo(undefined);
                setErro("");
              }}
            >
              Cancelar
            </Botao>
          </Stack>
        </>
      )}
      {erro && (
        <Alerta
          severity="error"
          acao={
            !config ? (
              <Botao
                variante="texto"
                disabled={ocupado}
                onClick={() =>
                  realizar("consultar", async () => setConfig(await pedir<Configuracao>(rota)))
                }
              >
                Tentar de novo
              </Botao>
            ) : undefined
          }
        >
          {erro}
        </Alerta>
      )}
      <Modelo plano={plano} />
      {remover && (
        <DialogoConfirmacao
          aberto
          titulo="Desvincular planilha?"
          descricao="A equipe perderá o acesso às respostas pelo gerador. Os bloqueios já aplicados ficam no rascunho."
          destrutivo
          rotuloConfirmar="Desvincular"
          onCancelar={() => setRemover(false)}
          onConfirmar={() => realizar("remover", desvincular)}
        />
      )}
      {previa && (
        <DialogoRespostas
          {...editor}
          respostas={previa.respostas}
          origem={previa.origem}
          desatualizada={previa.plano !== plano}
          onFechar={() => setPrevia(undefined)}
        />
      )}
    </Stack>
  );
}

"use client";

// Exibe a projeção do servidor antes de confirmar a vigência da grade para a Chamada.
import { useState } from "react";
import dayjs, { type Dayjs } from "dayjs";
import Stack from "@mui/material/Stack";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { Alerta } from "@/components/ui/mui/alerta";
import { Botao } from "@/components/ui/mui/botao";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { BOTAO_ABRIR_SELETOR, DialogoSeletor } from "@/components/ui/mui/dialogo-seletor";
import { useReduzirAnimacoesDosSeletores } from "@/theme/animacoes-da-interface";
import { corpoJson, pedir } from "@/lib/api-cliente";
import { mensagemAmigavel } from "@/lib/avisos";
import { useAcaoUnica } from "@/lib/use-acao-unica";
import { deDiaCivil, paraDiaCivil } from "@/lib/data-civil";
import { rotuloData } from "@/domain/frequencia";
import type { RascunhoSemanal } from "@/domain/gerador-horarios/plano";
import type { PreviaPublicacao } from "@/domain/gerador-horarios/publicacao";
import { diasDoPlano, quantidade } from "./elementos";

interface Props {
  rascunho: RascunhoSemanal;
  diaCorrente: string;
  onPublicar: (salvo: RascunhoSemanal) => void;
  onFalha: (erro: unknown) => void;
  onFechar: () => void;
}

export function DialogoPublicacao({ rascunho, diaCorrente, onFechar, onPublicar, onFalha }: Props) {
  const { plano, revisao } = rascunho;
  const hoje = dayjs(deDiaCivil(diaCorrente));
  const [data, setData] = useState<Dayjs | null>(hoje);
  const inicio = paraDiaCivil(data?.toDate() ?? null);
  const [previa, setPrevia] = useState<PreviaPublicacao | null>(null);
  const [erro, setErro] = useState("");
  const reduzir = useReduzirAnimacoesDosSeletores();
  const { executando, executar } = useAcaoUnica(async () => {
    if (!inicio || inicio < diaCorrente) return setErro("Escolha uma data a partir de hoje.");
    try {
      const resultado = await pedir<{ previa: PreviaPublicacao } | { rascunho: RascunhoSemanal }>(
        "/api/gerador-horarios/publicar",
        corpoJson({ revisao, inicio, confirmacao: previa?.confirmacao }),
      );
      setErro("");
      if ("previa" in resultado) setPrevia(resultado.previa);
      else onPublicar(resultado.rascunho);
    } catch (excecao) {
      setPrevia(null);
      setErro(
        mensagemAmigavel(
          excecao,
          "Não foi possível concluir a publicação. Confira a conexão e a versão salva.",
        ),
      );
      onFalha(excecao);
    }
  });
  return (
    <Dialogo
      aberto
      titulo={previa ? "Conferir publicação" : "Publicar grade"}
      onFechar={onFechar}
      tamanho="medio"
      fecharDesabilitado={executando}
      acoes={
        <>
          <Botao
            variante="texto"
            disabled={executando}
            onClick={() => (previa ? setPrevia(null) : onFechar())}
          >
            {previa ? "Voltar" : "Cancelar"}
          </Botao>
          <Botao
            variante="principal"
            carregando={executando}
            disabled={!inicio || inicio < diaCorrente}
            onClick={() => void executar()}
          >
            {previa ? "Confirmar publicação" : "Ver prévia"}
          </Botao>
        </>
      }
      alerta={erro ? <Alerta severity="error">{erro}</Alerta> : undefined}
    >
      <Stack sx={{ gap: 2 }}>
        {previa && inicio ? (
          <Typography variant="subtitle1">Início em {rotuloData(inicio)}</Typography>
        ) : (
          <>
            <Typography variant="body2">
              Escolha quando as novas aulas passam a valer na Chamada. As chamadas salvas e os
              horários anteriores serão preservados.
            </Typography>
            <DatePicker
              label="Início da vigência"
              value={data}
              minDate={hoje}
              format="DD/MM/YYYY"
              onChange={(novo) => {
                setData(novo);
                setErro("");
              }}
              disabled={executando}
              slots={{ dialog: DialogoSeletor }}
              reduceAnimations={reduzir}
              slotProps={{
                textField: { fullWidth: true },
                openPickerButton: { sx: BOTAO_ABRIR_SELETOR },
              }}
            />
          </>
        )}
        <Box>
          <Typography variant="subtitle2">
            {diasDoPlano(plano)
              .map((d) => d.abreviacao)
              .join(" · ")}{" "}
            · {plano.tempos[0]?.inicio} às {plano.tempos.at(-1)?.fim}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            A publicação substitui as aulas dentro dessa faixa, inclusive nos espaços que ficarem
            livres. A aula padrão de dia inteiro sai por completo. Outros turnos e turmas fora do
            plano continuam como estão.
          </Typography>
        </Box>
        {previa && (
          <>
            <Typography variant="subtitle2" component="h3">
              Alterações por semana
            </Typography>
            <Box>
              {previa.turmas.map((item, i) => (
                <Box key={i} sx={{ borderTop: 1, borderColor: "divider", py: 1 }}>
                  <Typography variant="subtitle2">{item.turma}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {quantidade(item.planejadas, "aula do plano", "aulas do plano")} ·{" "}
                    {quantidade(item.retiradas, "retirada", "retiradas")} ·{" "}
                    {quantidade(item.mantidas, "mantida", "mantidas")}
                  </Typography>
                </Box>
              ))}
            </Box>
            <Alerta severity="warning">
              Confira as aulas retiradas antes de confirmar. A grade anterior continuará disponível
              nas datas anteriores à vigência.
            </Alerta>
          </>
        )}
      </Stack>
    </Dialogo>
  );
}

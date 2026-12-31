"use client";

// Revisão antes de salvar: quem está com falta e, na chamada antiga sem lista comprovada,
// a confirmação que fica na auditoria.
import { useState } from "react";
import Box from "@mui/material/Box";
import type { AlunoDaChamada } from "@/components/chamada/lista-alunos";
import { EtiquetaMarca } from "@/components/chamada/marca-aluno";
import { Botao } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { CampoTexto } from "@/components/ui/mui/text-field";
import { cor, raio, tabular, tipo } from "@/theme/sistema";

interface Props {
  aberto: boolean;
  /** Corrige uma chamada já salva. */
  correcao: boolean;
  /** Turma e dia, como "1º ano A, quarta, 11 de novembro". */
  quando: string;
  total: number;
  faltas: AlunoDaChamada[];
  /** Não dá para comprovar quem estava na turma: pede confirmação com motivo opcional. */
  historica: boolean;
  onFechar: () => void;
  onSalvar: (motivo?: string) => void;
}

export function DialogoSalvarChamada({
  aberto,
  correcao,
  quando,
  total,
  faltas,
  historica,
  onFechar,
  onSalvar,
}: Props) {
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState("");
  // Cada confirmação começa em branco: o motivo de uma tentativa cancelada não segue na próxima.
  const [abertoAntes, setAbertoAntes] = useState(aberto);
  if (aberto !== abertoAntes) {
    setAbertoAntes(aberto);
    if (aberto) {
      setMotivo("");
      setErro("");
    }
  }

  function salvar() {
    const texto = motivo.trim();
    if (historica && texto && texto.length < 3) {
      setErro("O motivo deve ter pelo menos 3 caracteres.");
      return;
    }
    onSalvar(historica ? texto : undefined);
  }

  return (
    <Dialogo
      aberto={aberto}
      onFechar={onFechar}
      papel="alertdialog"
      titulo={
        historica
          ? "Confirmar chamada histórica?"
          : correcao
            ? "Salvar a correção?"
            : "Salvar a chamada?"
      }
      descricao={quando}
      acoes={
        <>
          <Botao variante="suave" data-autofocus onClick={onFechar}>
            Continuar revisando
          </Botao>
          <Botao variante="principal" onClick={salvar}>
            {historica ? "Confirmar e salvar" : "Salvar"}
          </Botao>
        </>
      }
    >
      <Box component="strong" sx={{ ...tipo.rotuloGrande, ...tabular }}>
        {faltas.length > 0
          ? `${faltas.length} ${faltas.length === 1 ? "falta" : "faltas"} em ${total} ${total === 1 ? "aluno" : "alunos"}`
          : `Ninguém faltou. ${total === 1 ? "O aluno fica como presente." : `Os ${total} alunos ficam como presentes.`}`}
      </Box>
      {faltas.length > 0 && (
        <Box
          component="ul"
          aria-label="Alunos com falta"
          // Quem usa o teclado precisa parar na lista para rolar a janela até o último nome.
          tabIndex={0}
          sx={{
            m: 0,
            p: 0,
            listStyle: "none",
            border: `1px solid ${cor.contornoVariante}`,
            borderRadius: raio.md,
            bgcolor: cor.fundoRealce,
          }}
        >
          {faltas.map((falta) => (
            <Box
              key={falta.id}
              component="li"
              sx={{
                display: "flex",
                alignItems: "center",
                gap: "10px",
                px: "14px",
                py: "6px",
                "& + &": { borderTop: `1px solid ${cor.contornoVariante}` },
              }}
            >
              <Box
                component="span"
                sx={{ minWidth: 20, ...tipo.monoMedio, color: cor.naSuperficieVariante }}
              >
                {falta.numero}
              </Box>
              <Box component="span" sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                <Box
                  component="span"
                  sx={{ display: "block", ...tipo.corpoMedio, fontWeight: 500 }}
                >
                  {falta.nome}
                </Box>
                <Box
                  component="span"
                  sx={{
                    display: "block",
                    ...tipo.corpoPequeno,
                    color: falta.motivo ? "justificada.texto" : "falta.texto",
                  }}
                >
                  {falta.parte && `${falta.parte}. `}
                  {falta.motivo || "Sem justificativa"}
                </Box>
              </Box>
              <EtiquetaMarca marca={falta.motivo ? "justificada" : "falta"} />
            </Box>
          ))}
        </Box>
      )}
      {historica && (
        <Campo id="motivo-historico" rotulo="Motivo (opcional)" erro={erro || undefined}>
          <CampoTexto
            valor={motivo}
            onValor={(valor) => {
              setMotivo(valor);
              setErro("");
            }}
            maxLength={200}
            placeholder="Ex.: chamada do diário de papel"
            erro={erro || undefined}
          />
        </Campo>
      )}
      <Box component="p" sx={{ m: 0, ...tipo.corpoMedio, color: cor.naSuperficieVariante }}>
        {historica
          ? "Não foi possível comprovar quem estava na turma nesse dia. A confirmação fica registrada na auditoria."
          : "Depois de salva, a chamada fica bloqueada para edição."}
      </Box>
    </Dialogo>
  );
}

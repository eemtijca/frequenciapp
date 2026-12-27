"use client";

// Ajusta uma aula ou reserva uma posição vaga antes do cálculo, sem permitir choques.
import { useState } from "react";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { Alerta } from "@/components/ui/mui/alerta";
import { Botao } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { Selecionar } from "@/components/ui/mui/selecionar";
import { Simbolo } from "@/components/ui/mui/simbolo";
import {
  mesmaPosicao,
  moverAula,
  problemaNoPlano,
  type AulaPlanejada,
  type Carga,
  type PlanoSemanal,
  type Posicao,
} from "@/domain/gerador-horarios/plano";
import { diasDoPlano } from "./elementos";

export interface Celula extends Posicao {
  aula?: AulaPlanejada;
}

interface Props {
  plano: PlanoSemanal;
  origem: Celula;
  opcoes: Carga[];
  detalhar: (c: Carga) => string;
  onAplicar: (plano: PlanoSemanal) => void;
  onFechar: () => void;
}

export function DialogoAula({ origem, plano, opcoes, detalhar, onAplicar, onFechar }: Props) {
  const { aula } = origem;
  const [destino, setDestino] = useState<Posicao>({ dia: origem.dia, tempoId: origem.tempoId });
  const [cargaId, setCargaId] = useState(String(opcoes[0]?.id ?? ""));
  const [erro, setErro] = useState("");
  const dias = diasDoPlano(plano);
  const tempo = plano.tempos.find((t) => t.id === origem.tempoId);
  const dia = dias.find((d) => d.valor === origem.dia);
  const carga = plano.cargas.find((c) => c.id === aula?.cargaId);
  const naPosicao = mesmaPosicao(origem, destino);
  const troca =
    !naPosicao && carga
      ? plano.cargas.find(
          (c) =>
            c.turmaId === carga.turmaId &&
            plano.aulas.some((a) => a.cargaId === c.id && mesmaPosicao(a, destino)),
        )
      : undefined;
  function ajustar() {
    if (aula) {
      const resultado = moverAula(plano, aula, destino);
      if (resultado.plano) onAplicar(resultado.plano);
      else setErro(resultado.erro);
      return;
    }
    const nova = { ...destino, cargaId: Number(cargaId), fixa: true };
    const alterado = { ...plano, aulas: [...plano.aulas, nova] };
    const problema = problemaNoPlano(alterado);
    if (problema) setErro(problema);
    else onAplicar(alterado);
  }
  return (
    <Dialogo
      aberto
      onFechar={onFechar}
      tamanho="pequeno"
      titulo={carga?.disciplina ?? "Reservar aula"}
      quebrarTitulo
      descricao={`${dia?.rotulo}, das ${tempo?.inicio} às ${tempo?.fim}`}
      alerta={erro ? <Alerta severity="error">{erro}</Alerta> : undefined}
      acoes={
        <>
          <Botao variante="texto" onClick={onFechar}>
            Fechar
          </Botao>
          {!aula?.fixa && (
            <Botao variante="principal" disabled={aula ? naPosicao : !cargaId} onClick={ajustar}>
              {aula ? (troca ? "Trocar aulas" : "Mover aula") : "Fixar aula"}
            </Botao>
          )}
        </>
      }
    >
      <Stack sx={{ gap: 2 }}>
        {aula && carga ? (
          <>
            <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
              {detalhar(carga)}
            </Typography>
            <Botao
              variante="contorno"
              icone={<Simbolo nome={aula.fixa ? "keep_off" : "keep"} tamanho={20} />}
              onClick={() =>
                onAplicar({
                  ...plano,
                  aulas: plano.aulas.map((a) => (a === aula ? { ...a, fixa: !a.fixa } : a)),
                })
              }
            >
              {aula.fixa ? "Desafixar aula" : "Fixar aula"}
            </Botao>
            {aula.fixa ? (
              <Typography variant="body2">
                O gerador mantém esta aula no mesmo lugar. Desafixe para mover ou trocar.
              </Typography>
            ) : (
              <>
                <Campo id="gerador-destino-dia" rotulo="Dia de destino">
                  <Selecionar
                    valor={String(destino.dia)}
                    onValor={(d) => {
                      setErro("");
                      setDestino({ ...destino, dia: Number(d) });
                    }}
                    opcoes={dias.map((d) => ({ valor: String(d.valor), rotulo: d.rotulo }))}
                  />
                </Campo>
                <Campo id="gerador-destino-tempo" rotulo="Tempo de destino">
                  <Selecionar
                    valor={String(destino.tempoId)}
                    onValor={(id) => {
                      setErro("");
                      setDestino({ ...destino, tempoId: Number(id) });
                    }}
                    opcoes={plano.tempos.map((t, i) => ({
                      valor: String(t.id),
                      rotulo: `${i + 1}ª aula · ${t.inicio} às ${t.fim}`,
                    }))}
                  />
                </Campo>
                {troca && (
                  <Alerta>
                    Troca com {detalhar(troca)}. A outra aula passa para o horário desta.
                  </Alerta>
                )}
                <Botao
                  variante="texto"
                  onClick={() =>
                    onAplicar({ ...plano, aulas: plano.aulas.filter((a) => a !== aula) })
                  }
                >
                  Retirar da grade
                </Botao>
              </>
            )}
          </>
        ) : (
          <>
            <Campo id="gerador-reserva" rotulo="Aula a reservar">
              <Selecionar
                valor={cargaId}
                onValor={(v) => {
                  setCargaId(v);
                  setErro("");
                }}
                opcoes={opcoes.map((c) => ({ valor: String(c.id), rotulo: detalhar(c) }))}
                quebrarRotulosDasOpcoes
                quebrarRotuloSelecionado
              />
            </Campo>
            <Typography variant="body2" color="text.secondary">
              A aula ocupa uma vaga da carga semanal e permanece aqui ao recalcular a grade.
            </Typography>
          </>
        )}
      </Stack>
    </Dialogo>
  );
}

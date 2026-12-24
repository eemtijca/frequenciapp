"use client";

// Primeiro e último dia letivo do ano escolhido, no rascunho das configurações.
import { useState } from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import type { PeriodoLetivo } from "@/domain/calendario-letivo";
import { rotuloData } from "@/domain/frequencia";
import { useAvisosDaSessao } from "@/lib/avisos";
import { AlertaCompacto } from "@/components/ui/mui/tela-estado";
import { Botao } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { SeletorPeriodo } from "@/components/ui/seletor-periodo";
import { Simbolo } from "../../ui/mui/simbolo";

interface Props {
  ano: number;
  periodo: PeriodoLetivo | null;
  desabilitado: boolean;
  onMudar: (periodo: PeriodoLetivo | null) => void;
}

export default function FormularioPeriodoLetivo({ ano, periodo, desabilitado, onMudar }: Props) {
  const { avisarSucesso } = useAvisosDaSessao();
  const [inicio, setInicio] = useState(periodo?.inicio ?? `${ano}-01-01`);
  const [fim, setFim] = useState(periodo?.fim ?? `${ano}-12-31`);
  const [erro, setErro] = useState("");

  function definir() {
    if (!inicio.startsWith(`${ano}-`) || !fim.startsWith(`${ano}-`)) {
      setErro(`Escolha datas de ${ano}.`);
      return;
    }
    if (inicio > fim) {
      setErro("O último dia letivo deve ser igual ou posterior ao primeiro.");
      return;
    }
    setErro("");
    onMudar({ ano, inicio, fim });
    avisarSucesso("Período letivo no rascunho.", "Salve as configurações para aplicar.");
  }

  const datas = [
    {
      id: "calendario-periodo-inicio",
      rotulo: "Primeiro dia letivo",
      valor: inicio,
      set: setInicio,
    },
    { id: "calendario-periodo-fim", rotulo: "Último dia letivo", valor: fim, set: setFim },
  ];

  return (
    <Box
      component="section"
      aria-label={`Período letivo de ${ano}`}
      sx={{
        display: "grid",
        gap: 2,
        padding: 2,
        border: 1,
        borderColor: "divider",
        borderRadius: 2,
        gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
      }}
    >
      <Typography variant="body2" sx={{ gridColumn: { sm: "1 / -1" }, color: "text.secondary" }}>
        {periodo
          ? `Novas chamadas de ${rotuloData(periodo.inicio)} a ${rotuloData(periodo.fim)}.`
          : `Sem período letivo cadastrado em ${ano}.`}
      </Typography>
      {datas.map((data) => (
        <Campo key={data.id} id={data.id} rotulo={data.rotulo}>
          <SeletorPeriodo
            id={data.id}
            modo="dia"
            valor={data.valor}
            min={`${ano}-01-01`}
            max={`${ano}-12-31`}
            mostrarSelo={false}
            rotuloAcessivel={data.rotulo}
            rotulo={rotuloData(data.valor)}
            disabled={desabilitado}
            onValor={data.set}
          />
        </Campo>
      ))}
      {erro ? (
        <Box sx={{ gridColumn: { sm: "1 / -1" } }}>
          <AlertaCompacto variante="dados_invalidos" descricao={erro} tamanho="linha" />
        </Box>
      ) : null}
      <Box
        sx={{
          gridColumn: { sm: "1 / -1" },
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "flex-end",
          gap: 1,
        }}
      >
        {periodo ? (
          <Botao
            variante="contorno"
            disabled={desabilitado}
            icone={<Simbolo nome="delete" />}
            onClick={() => {
              onMudar(null);
              avisarSucesso(
                "Período letivo removido do rascunho.",
                "Salve as configurações para aplicar.",
              );
            }}
          >
            Remover período
          </Botao>
        ) : null}
        <Botao
          variante="primario"
          disabled={desabilitado}
          icone={<Simbolo nome="event_available" />}
          onClick={definir}
        >
          Definir período
        </Botao>
      </Box>
    </Box>
  );
}

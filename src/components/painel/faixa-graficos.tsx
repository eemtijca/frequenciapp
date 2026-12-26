"use client";

// Gráficos do painel: carrossel controlado, um cartão por vez e estado preservado.
import { useState } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { BotaoIcone } from "@/components/ui/mui/botao";
import { CarrosselCartoes, type ItemCarrossel } from "@/components/ui/mui/carrossel-cartoes";
import { Selecionar } from "@/components/ui/mui/selecionar";
import { CartaoTitulo } from "@/components/ui/mui/cartao";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, raio, sombraSoNoClaro, tipo } from "@/theme/sistema";
import { Simbolo } from "../ui/mui/simbolo";

interface Props {
  itens: ItemCarrossel[];
  valor: string;
  onValor: (id: string) => void;
  ocupado?: boolean;
  titulo?: string;
  subtitulo?: string;
}

const TAMANHO_CONTROLE = TOKENS_LAYOUT.alvoToque;
const LARGURA_NAVEGACAO = 224 + 2 * (TAMANHO_CONTROLE + 8);

export default function FaixaGraficos({
  itens,
  valor,
  onValor,
  ocupado,
  titulo,
  subtitulo,
}: Props) {
  const indice = Math.max(
    0,
    itens.findIndex((item) => item.id === valor),
  );
  const atual = itens[indice];
  const [visitados, setVisitados] = useState<string[]>(() => [valor]);
  if (!atual) return null;

  function selecionar(id: string) {
    setVisitados((atuais) => (atuais.includes(id) ? atuais : [...atuais, id]));
    onValor(id);
  }

  function irPara(destino: number) {
    const proximo = itens[Math.min(Math.max(destino, 0), itens.length - 1)];
    if (proximo) selecionar(proximo.id);
  }

  return (
    <Box
      component="section"
      aria-label="Gráficos do painel"
      sx={{
        minWidth: 0,
        p: { xs: 2, sm: 0 },
        border: { xs: `1px solid ${cor.contornoVariante}`, sm: 0 },
        borderRadius: raio.lg,
        backgroundColor: { xs: cor.fundoCartao, sm: "transparent" },
        ...sombraSoNoClaro,
        boxShadow: { xs: sombraSoNoClaro.boxShadow, sm: "none" },
        "& [data-cartao] > .MuiStack-root > .MuiCard-root:first-of-type": {
          p: { xs: 0, sm: 3 },
          border: { xs: 0, sm: `1px solid ${cor.contornoVariante}` },
          boxShadow: { xs: "none" },
          backgroundColor: { xs: "transparent", sm: cor.fundoCartao },
        },
      }}
    >
      <Stack spacing={2}>
        <Stack
          direction={{ xs: "column", sm: "row" }}
          spacing={{ xs: 1, sm: 2 }}
          sx={{
            alignItems: { xs: "stretch", sm: "center" },
            justifyContent: "space-between",
          }}
        >
          <Box sx={{ minWidth: 0 }}>
            <CartaoTitulo sx={tipo.mancheteMedia}>{titulo ?? "Gráficos"}</CartaoTitulo>
            {subtitulo && (
              <Typography variant="caption" color="text.secondary">
                {subtitulo}
              </Typography>
            )}
          </Box>
          <Stack
            direction="row"
            spacing={1}
            role="group"
            aria-label="Navegação dos gráficos"
            sx={{ minWidth: 0, width: { sm: LARGURA_NAVEGACAO }, alignItems: "center" }}
          >
            <Box
              sx={{
                minWidth: 0,
                flex: 1,
                "& .MuiInputBase-root": { minHeight: TAMANHO_CONTROLE },
              }}
            >
              <Selecionar
                ariaLabel="Gráfico em exibição"
                valor={atual.id}
                onValor={selecionar}
                opcoes={itens.map((item) => ({ valor: item.id, rotulo: item.rotulo }))}
              />
            </Box>
            <BotaoIcone
              rotulo="Gráfico anterior"
              icone={<Simbolo nome="chevron_left" />}
              variante="contorno"
              disabled={indice <= 0}
              onClick={() => irPara(indice - 1)}
              sx={{
                width: TAMANHO_CONTROLE,
                height: TAMANHO_CONTROLE,
                flexShrink: 0,
                bgcolor: "transparent",
                borderColor: cor.contorno,
              }}
            />
            <BotaoIcone
              rotulo="Próximo gráfico"
              icone={<Simbolo nome="chevron_right" />}
              variante="contorno"
              disabled={indice >= itens.length - 1}
              onClick={() => irPara(indice + 1)}
              sx={{
                width: TAMANHO_CONTROLE,
                height: TAMANHO_CONTROLE,
                flexShrink: 0,
                bgcolor: "transparent",
                borderColor: cor.contorno,
              }}
            />
          </Stack>
        </Stack>

        <CarrosselCartoes
          itens={itens}
          valor={atual.id}
          visitados={visitados}
          onValor={selecionar}
          rotuloAcessivel="Cartões de gráficos"
          ocupado={ocupado}
        />
      </Stack>
    </Box>
  );
}

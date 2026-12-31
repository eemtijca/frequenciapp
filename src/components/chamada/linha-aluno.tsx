"use client";

// Linha do aluno na Chamada: o nome ou o F marca a falta, o P volta à presença
// e o cartão da justificativa abre logo abaixo do aluno.
import { memo, useEffect, useEffectEvent, useRef, useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import { AvisoBeneficioFrequencia } from "@/components/chamada/aviso-beneficio-frequencia";
import { coresDaMarca, EtiquetaMarca, type Marca } from "@/components/chamada/marca-aluno";
import { Botao } from "@/components/ui/mui/botao";
import { fraseAcumulado } from "@/components/ui/mui/circulo-contagem";
import { Selecionar, type OpcaoSelecionar } from "@/components/ui/mui/selecionar";
import { CampoTexto } from "@/components/ui/mui/text-field";
import type { AlertaFrequenciaBeneficio } from "@/domain/beneficios-frequencia";
import {
  JUSTIFICATIVA_OUTROS,
  type AcumuladoAluno,
  type FaltaAluno,
  type Horario,
} from "@/domain/frequencia";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, tabular, tipo, transicaoCores } from "@/theme/sistema";

interface Props {
  alunoId: string;
  nome: string;
  numero: string;
  /** Turma original, quando é outra e a escola mostra a origem na Chamada. */
  origem?: string;
  desistente: boolean;
  falta?: FaltaAluno;
  /** "2 de 6 aulas", quando a falta não é do dia inteiro. */
  parte: string;
  /** Justificativa por extenso, com a observação; vazia na falta sem justificativa. */
  motivo: string;
  acumulado?: AcumuladoAluno;
  alertas?: AlertaFrequenciaBeneficio[];
  aulas: Horario[];
  /** A escola registra a falta por aula, e não só pelo dia. */
  porAula: boolean;
  /** Chamada salva e bloqueada: a marca substitui os botões. */
  salva: boolean;
  bloqueado: boolean;
  /** O cartão da justificativa deste aluno está aberto. */
  aberto: boolean;
  opcoes: OpcaoSelecionar[];
  onMarcar: (alunoId: string, falta: FaltaAluno | null) => void;
  onAbrir: (alunoId: string | null) => void;
}

function BotaoMarca({
  rotulo,
  marca,
  pressionado,
  disabled,
  onClick,
}: {
  rotulo: string;
  marca: Marca;
  pressionado: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <ButtonBase
      type="button"
      aria-label={rotulo}
      aria-pressed={pressionado}
      disabled={disabled}
      onClick={onClick}
      sx={(tema) => ({
        position: "relative",
        width: TOKENS_LAYOUT.alvoToque,
        height: 44,
        borderRadius: raio.padrao,
        border: "1px solid transparent",
        ...tipo.rotuloGrande,
        ...transicaoCores,
        bgcolor: cor.fundoNeutro,
        color: cor.naSuperficieVariante,
        ...(pressionado && {
          fontWeight: 700,
          ...coresDaMarca(tema, marca),
          ...(marca === "presente" && { borderColor: tema.vars.palette.success.main }),
        }),
        // O alvo chega a 48 px de altura sem encostar no botão vizinho.
        "&::after": { content: '""', position: "absolute", inset: "-3px" },
        "&.Mui-disabled": { opacity: 0.6 },
        "@media (forced-colors: active)": {
          borderColor: pressionado ? "Highlight" : "ButtonText",
        },
      })}
    >
      {marca === "presente" ? "P" : "F"}
    </ButtonBase>
  );
}

/** Aulas em que o aluno faltou. Tirar a última devolve a presença. */
function AulasDaFalta({
  nome,
  marcadas,
  aulas,
  onMudar,
}: {
  nome: string;
  marcadas: string[];
  aulas: Horario[];
  onMudar: (horarios: string[]) => void;
}) {
  const parcial = marcadas.length < aulas.length;
  const [aberta, setAberta] = useState(parcial);
  return (
    <>
      <Botao
        variante="contorno"
        aria-label={`Aulas em que ${nome} faltou`}
        aria-expanded={aberta}
        onClick={() => setAberta((atual) => !atual)}
        sx={{ justifySelf: "start" }}
      >
        {parcial ? `${marcadas.length} de ${aulas.length} aulas` : "Todas as aulas"}
      </Botao>
      {aberta && (
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: espaco.sm }}>
          {aulas.map((aula) => {
            const marcada = marcadas.includes(aula.id);
            return (
              <ButtonBase
                key={aula.id}
                type="button"
                aria-pressed={marcada}
                onClick={() =>
                  onMudar(
                    marcada ? marcadas.filter((id) => id !== aula.id) : [...marcadas, aula.id],
                  )
                }
                sx={{
                  minHeight: TOKENS_LAYOUT.alvoToque,
                  px: espaco.md,
                  borderRadius: raio.padrao,
                  border: `1px solid ${marcada ? cor.naFalta : cor.contornoVariante}`,
                  bgcolor: marcada ? cor.falta : cor.fundoCartao,
                  color: marcada ? cor.naFalta : cor.naSuperficie,
                  ...tipo.rotuloMedio,
                  ...tabular,
                }}
              >
                {aula.ordem}ª {aula.inicio}
              </ButtonBase>
            );
          })}
        </Box>
      )}
    </>
  );
}

function CartaoJustificativa({
  alunoId,
  nome,
  falta,
  aulas,
  opcoes,
  onMudar,
}: {
  alunoId: string;
  nome: string;
  falta: FaltaAluno;
  aulas: Horario[];
  opcoes: OpcaoSelecionar[];
  onMudar: (falta: FaltaAluno | null) => void;
}) {
  const cartao = useRef<HTMLDivElement>(null);
  const { animacoesAtivas } = useAnimacoesDaInterface();
  // No fim da tela, o cartão abriria atrás da barra de salvar.
  const mostrarInteiro = useEffectEvent(() => {
    cartao.current?.scrollIntoView({
      block: "nearest",
      behavior: animacoesAtivas ? "smooth" : "instant",
    });
  });
  useEffect(() => mostrarInteiro(), []);

  return (
    <Box
      ref={cartao}
      sx={{
        flex: "1 0 100%",
        display: "grid",
        gap: espaco.sm,
        minWidth: 0,
        mt: "3px",
        mb: "6px",
        p: espaco.md,
        border: `1px solid ${cor.contornoVariante}`,
        borderRadius: raio.md,
        bgcolor: cor.fundoRealce,
      }}
    >
      <Box component="span" sx={{ ...tipo.rotuloGrande, color: cor.naSuperficieVariante }}>
        Justificativa, se houver
      </Box>
      <Selecionar
        id={`justificativa-${alunoId}`}
        valor={falta.justificativa ?? ""}
        onValor={(codigo) => onMudar({ ...falta, justificativa: codigo || null, observacao: null })}
        ariaLabel={`Justificativa da falta de ${nome}`}
        placeholder={opcoes[0]?.rotulo}
        opcoes={opcoes}
      />
      {falta.justificativa === JUSTIFICATIVA_OUTROS && (
        <CampoTexto
          id={`observacao-${alunoId}`}
          valor={falta.observacao ?? ""}
          onValor={(observacao) => onMudar({ ...falta, observacao })}
          maxLength={200}
          placeholder="Observação"
          ariaLabel={`Observação da falta de ${nome}`}
        />
      )}
      {aulas.length > 1 && (
        <AulasDaFalta
          nome={nome}
          marcadas={falta.horarios}
          aulas={aulas}
          onMudar={(horarios) => onMudar(horarios.length > 0 ? { ...falta, horarios } : null)}
        />
      )}
    </Box>
  );
}

/** Contagem curta do mês, como "No mês: 2 F, 1 FJ". */
function textoDoMes(acumulado: AcumuladoAluno | undefined): string {
  const partes = [
    acumulado?.faltas ? `${acumulado.faltas} F` : "",
    acumulado?.faltasJustificadas ? `${acumulado.faltasJustificadas} FJ` : "",
  ].filter(Boolean);
  return partes.length > 0 ? `No mês: ${partes.join(", ")}` : "";
}

export const LinhaAluno = memo(function LinhaAluno({
  alunoId,
  nome,
  numero,
  origem,
  desistente,
  falta,
  parte,
  motivo,
  acumulado,
  alertas,
  aulas,
  porAula,
  salva,
  bloqueado,
  aberto,
  opcoes,
  onMarcar,
  onAbrir,
}: Props) {
  const marca: Marca = !falta ? "presente" : motivo ? "justificada" : "falta";
  const mes = textoDoMes(acumulado);
  const editando = Boolean(falta) && aberto && !bloqueado;

  const situacao = desistente
    ? "desistente. Marcação bloqueada."
    : falta
      ? `${motivo ? `falta justificada, ${motivo}` : "falta"}${parte && ` em ${parte}`}.${bloqueado ? "" : " Toque para ver a justificativa."}`
      : `presente.${bloqueado ? "" : " Toque para marcar falta."}`;
  const leituraDoMes =
    mes && acumulado
      ? ` No mês. ${fraseAcumulado(acumulado.faltas, acumulado.faltasJustificadas)}`
      : "";

  function tocarNaFalta() {
    if (falta) {
      onAbrir(aberto ? null : alunoId);
      return;
    }
    onMarcar(alunoId, { alunoId, horarios: aulas.map((aula) => aula.id) });
    onAbrir(alunoId);
  }

  return (
    <Box
      component="li"
      data-aluno={alunoId}
      sx={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "4px 10px",
        minHeight: TOKENS_LAYOUT.tabela.linha,
        py: "2px",
        borderBottom: `1px solid ${cor.contornoVariante}`,
        breakInside: "avoid",
      }}
    >
      <ButtonBase
        type="button"
        data-marcar-falta
        aria-pressed={Boolean(falta)}
        aria-expanded={falta && !bloqueado ? editando : undefined}
        aria-label={`${nome}${origem ? `, turma original ${origem}` : ""}: ${situacao}${leituraDoMes}`}
        disabled={bloqueado || desistente}
        onClick={tocarNaFalta}
        sx={{
          flex: "1 1 100px",
          minWidth: 0,
          minHeight: TOKENS_LAYOUT.alvoToque,
          display: "grid",
          gridTemplateColumns: "27px minmax(0, 1fr)",
          alignItems: "center",
          textAlign: "left",
          borderRadius: raio.padrao,
          color: cor.naSuperficie,
          opacity: desistente || (bloqueado && !salva) ? 0.6 : 1,
          "@media (hover: hover)": { "&:hover": { bgcolor: cor.fundoRealce } },
        }}
      >
        <Box
          component="span"
          data-numero
          sx={{ ...tipo.monoMedio, ...tabular, color: cor.naSuperficieVariante }}
        >
          {numero}
        </Box>
        <Box component="span" sx={{ minWidth: 0 }}>
          <Box
            component="span"
            sx={{ display: "block", overflowWrap: "anywhere", ...tipo.tituloMedio }}
          >
            {nome}
          </Box>
          <Box
            component="span"
            sx={{
              display: "flex",
              flexWrap: "wrap",
              columnGap: espaco.sm,
              ...tipo.corpoPequeno,
              ...tabular,
              color: cor.naSuperficieVariante,
              "&:empty": { display: "none" },
            }}
          >
            {desistente && <span>Desistente</span>}
            {origem && <span>De {origem}</span>}
            {falta && !editando && (
              <Box
                component="span"
                sx={{
                  color: motivo ? "justificada.texto" : "falta.texto",
                  overflowWrap: "anywhere",
                }}
              >
                {parte && `${parte}. `}
                {motivo || "Sem justificativa"}
              </Box>
            )}
            {mes && !falta && <span>{mes}</span>}
          </Box>
        </Box>
      </ButtonBase>

      {alertas && !desistente && <AvisoBeneficioFrequencia nome={nome} alertas={alertas} />}

      {desistente ? null : salva ? (
        <EtiquetaMarca marca={marca} />
      ) : (
        <Box
          role="group"
          aria-label={`Marcação de ${nome}`}
          sx={{ display: "flex", flexShrink: 0, gap: "6px" }}
        >
          <BotaoMarca
            rotulo={`Presente: ${nome}`}
            marca="presente"
            pressionado={!falta}
            disabled={bloqueado}
            onClick={() => falta && onMarcar(alunoId, null)}
          />
          <BotaoMarca
            rotulo={`${motivo ? "Falta justificada" : "Falta"}: ${nome}`}
            marca={motivo ? "justificada" : "falta"}
            pressionado={Boolean(falta)}
            disabled={bloqueado}
            onClick={tocarNaFalta}
          />
        </Box>
      )}

      {falta && editando && (
        <CartaoJustificativa
          alunoId={alunoId}
          nome={nome}
          falta={falta}
          aulas={porAula ? aulas : []}
          opcoes={opcoes}
          onMudar={(proxima) => onMarcar(alunoId, proxima)}
        />
      )}
    </Box>
  );
});

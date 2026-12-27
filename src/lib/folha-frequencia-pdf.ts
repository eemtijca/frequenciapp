// Folha de frequência da Grade em A4 paisagem, desenhada no navegador a
// partir do mesmo retrato do relatório detalhado. As bibliotecas entram sob demanda.
import type { jsPDF } from "jspdf";
import type { CellHookData, UserOptions } from "jspdf-autotable";
import { rotulosDaFolhaMensal, diaEMes } from "@/domain/folha-mensal";
import { rotuloDataCurta } from "@/domain/frequencia";
import {
  rotulosDaFolha,
  type AlunoRelatorioGrade,
  type MarcaDaFolha,
  type RelatorioGrade,
  type RetratoGrade,
} from "@/domain/relatorio-grade";

const PONTO_POR_MM = 72 / 25.4;
const MARGEM_X = 8 * PONTO_POR_MM;
const MARGEM_Y = 7 * PONTO_POR_MM;
const ALTURA_CABECALHO = 32;
const ALTURA_RODAPE = 13;
const FOLGA_CABECALHO = 4.5;
const FOLGA_RODAPE = 5.5;
const ALTURA_BRASAO = 26;
const FOLGA_BRASAO = 6;
const RAZAO_BRASAO = 514 / 702;

const VERDE: [number, number, number] = [22, 101, 52];
const VERDE_ESCURO: [number, number, number] = [15, 74, 40];
const VERMELHO_CABECALHO: [number, number, number] = [249, 210, 207];
const VERMELHO: [number, number, number] = [183, 28, 28];
const VERMELHO_CORPO: [number, number, number] = [251, 232, 230];
const LARANJA_CABECALHO: [number, number, number] = [255, 224, 178];
const LARANJA: [number, number, number] = [180, 83, 9];
const LARANJA_CORPO: [number, number, number] = [255, 243, 224];
const MARROM_CLARO: [number, number, number] = [244, 236, 228];
const MARROM_MEDIO: [number, number, number] = [230, 215, 199];
const TEXTO: [number, number, number] = [28, 25, 23];
const TEXTO_SUAVE: [number, number, number] = [87, 83, 78];
const PARCIAL: [number, number, number] = [74, 85, 104];
const BORDA: [number, number, number] = [196, 184, 168];
const BORDA_FORTE: [number, number, number] = [138, 122, 104];
const CAIXA: [number, number, number] = [111, 98, 86];
const CREME: [number, number, number] = [255, 252, 248];
const FUNDO_NUMERO: [number, number, number] = [243, 238, 232];
const BRANCO: [number, number, number] = [255, 255, 255];

const ESCOLA = "EEMTI JOSÉ CLÁUDIO DE ARAÚJO";
const LARGURA_NUMERO = 20;
const LARGURA_FALTAS = 28;
const LARGURA_FJ = 22;
const LARGURA_MINIMA_DIA = 16;
const LARGURA_MINIMA_NOME = 110;
const ALTURA_MINIMA_LINHA = 8;

const COR_DA_MARCA: Record<string, [number, number, number]> = {
  P: VERDE,
  F: VERMELHO,
  FJ: LARANJA,
  S: PARCIAL,
};

interface LinhaFolha {
  numero: number;
  nome: string;
  desistente: boolean;
  faltas: number;
  justificadas: number;
  marcas: MarcaDaFolha[];
  fonte: "normal" | "bold";
  tamanho: number;
}

interface Fatia {
  dias: string[];
  linhas: LinhaFolha[];
}

interface Medidas {
  largura: number;
  altura: number;
  larguraUtil: number;
  alturaTabela: number;
  topoTabela: number;
  baseRodape: number;
}

/** Opções da folha mensal. Sem elas, a folha segue o período livre. */
export interface FolhaMensal {
  mes: string;
  /** Último dia coberto quando o mês ainda está aberto. */
  parcialAte?: string | null;
}

type AutoTabela = (doc: jsPDF, opcoes: UserOptions) => void;

function larguraDoTexto(
  doc: jsPDF,
  texto: string,
  estilo: "normal" | "bold",
  tamanho: number,
): number {
  doc.setFont("helvetica", estilo);
  doc.setFontSize(tamanho);
  return doc.getTextWidth(texto);
}

function tamanhoQueCabe(
  doc: jsPDF,
  texto: string,
  estilo: "normal" | "bold",
  maximo: number,
  minimo: number,
  limite: number,
): number {
  let decimos = Math.round(maximo * 10);
  const piso = Math.round(minimo * 10);
  while (decimos > piso && larguraDoTexto(doc, texto, estilo, decimos / 10) > limite) {
    decimos -= 1;
  }
  return decimos / 10;
}

function quantidade(valor: number, singular: string, plural: string): string {
  return `${valor} ${valor === 1 ? singular : plural}`;
}

function rotuloDoDia(dia: string): string {
  const numero = dia.split("-")[2] ?? "";
  return numero.slice(-2);
}

function nomeNaFolha(aluno: AlunoRelatorioGrade): string {
  if (!aluno.desistente) return aluno.nome;
  if (aluno.nome.toUpperCase().includes("(DESISTENTE)")) return aluno.nome;
  return `${aluno.nome} (DESISTENTE)`;
}

function marcasDoAluno(aluno: AlunoRelatorioGrade, dias: readonly string[]): MarcaDaFolha[] {
  return dias.map((dia, indice) => {
    const marca = aluno.marcas[indice];
    if (marca !== undefined) return marca;
    return aluno.ocorrencias.find((ocorrencia) => ocorrencia.dia === dia)?.marca ?? "";
  });
}

function medidasDaPagina(doc: jsPDF): Medidas {
  const largura = doc.internal.pageSize.getWidth();
  const altura = doc.internal.pageSize.getHeight();
  const larguraUtil = largura - 2 * MARGEM_X;
  const alturaTabela =
    altura - 2 * MARGEM_Y - ALTURA_CABECALHO - FOLGA_CABECALHO - ALTURA_RODAPE - FOLGA_RODAPE;
  return {
    largura,
    altura,
    larguraUtil,
    alturaTabela,
    topoTabela: MARGEM_Y + ALTURA_CABECALHO + FOLGA_CABECALHO,
    baseRodape: MARGEM_Y + ALTURA_RODAPE + FOLGA_RODAPE,
  };
}

function maximoDeDias(larguraUtil: number): number {
  const reservado = LARGURA_NUMERO + LARGURA_MINIMA_NOME + LARGURA_FALTAS + LARGURA_FJ;
  return Math.max(1, Math.floor((larguraUtil - reservado) / LARGURA_MINIMA_DIA));
}

function maximoDeAlunos(alturaTabela: number): number {
  return Math.max(1, Math.floor((alturaTabela - 1 - 12.8) / ALTURA_MINIMA_LINHA));
}

function intervalos(total: number, tamanho: number): { inicio: number; fim: number }[] {
  if (total <= 0) return [{ inicio: 0, fim: 0 }];
  const fatias: { inicio: number; fim: number }[] = [];
  for (let inicio = 0; inicio < total; inicio += tamanho) {
    fatias.push({ inicio, fim: Math.min(total, inicio + tamanho) });
  }
  return fatias;
}

function largurasDasColunas(
  doc: jsPDF,
  larguraUtil: number,
  linhas: readonly LinhaFolha[],
  quantidadeDias: number,
): number[] {
  const reservaDias = quantidadeDias * LARGURA_MINIMA_DIA;
  const nomeDisponivel = Math.max(
    0,
    larguraUtil - LARGURA_NUMERO - LARGURA_FALTAS - LARGURA_FJ - reservaDias,
  );
  let maiorNome = 0;
  for (const linha of linhas) {
    maiorNome = Math.max(maiorNome, larguraDoTexto(doc, linha.nome, linha.fonte, 7.3));
  }
  const nome = Math.min(nomeDisponivel, Math.max(132, maiorNome + 15));
  const restante = larguraUtil - LARGURA_NUMERO - nome - LARGURA_FALTAS - LARGURA_FJ;
  if (quantidadeDias <= 0) {
    return [LARGURA_NUMERO, nome + restante, LARGURA_FALTAS, LARGURA_FJ];
  }
  const dia = restante / quantidadeDias;
  const larguras = [LARGURA_NUMERO, nome, LARGURA_FALTAS, LARGURA_FJ];
  for (let indice = 0; indice < quantidadeDias; indice += 1) larguras.push(dia);
  const soma = larguras.reduce((total, item) => total + item, 0);
  const ultima = larguras.length - 1;
  const ajuste = larguras[ultima];
  if (ajuste !== undefined) larguras[ultima] = ajuste + (larguraUtil - soma);
  return larguras;
}

function alturasDasLinhas(
  alturaTabela: number,
  quantidade: number,
): { cabecalho: number; corpo: number } {
  let cabecalho = quantidade >= 38 ? 12.8 : 13.6;
  let corpo = (alturaTabela - 1 - cabecalho) / quantidade;
  if (corpo > 14) {
    corpo = 14;
    cabecalho = Math.min(14.5, cabecalho + 0.6);
  }
  if (corpo < ALTURA_MINIMA_LINHA) corpo = ALTURA_MINIMA_LINHA;
  return { cabecalho, corpo };
}

function montarFatias(doc: jsPDF, relatorio: RelatorioGrade, medidas: Medidas): Fatia[] {
  if (relatorio.alunos.length === 0) return [{ dias: relatorio.dias, linhas: [] }];
  const diasPorPagina = maximoDeDias(medidas.larguraUtil);
  const alunosPorPagina = maximoDeAlunos(medidas.alturaTabela);
  const fatias: Fatia[] = [];
  const gruposDeDias =
    relatorio.dias.length === 0
      ? [{ inicio: 0, fim: 0 }]
      : intervalos(relatorio.dias.length, diasPorPagina);
  const gruposDeAlunos = intervalos(relatorio.alunos.length, alunosPorPagina);

  for (const grupoDia of gruposDeDias) {
    const dias = relatorio.dias.slice(grupoDia.inicio, grupoDia.fim);
    for (const grupoAluno of gruposDeAlunos) {
      const linhas: LinhaFolha[] = [];
      for (let indice = grupoAluno.inicio; indice < grupoAluno.fim; indice += 1) {
        const aluno = relatorio.alunos[indice];
        if (!aluno) continue;
        const nome = nomeNaFolha(aluno);
        const fonte = aluno.desistente ? "bold" : "normal";
        linhas.push({
          numero: indice + 1,
          nome,
          desistente: aluno.desistente,
          faltas: aluno.faltas,
          justificadas: aluno.justificadas,
          marcas: marcasDoAluno(aluno, relatorio.dias).slice(grupoDia.inicio, grupoDia.fim),
          fonte,
          tamanho: 7,
        });
      }
      const { corpo } = alturasDasLinhas(medidas.alturaTabela, linhas.length);
      const tamanhoNome = Math.min(7.4, Math.max(6.2, corpo * 0.64));
      const larguras = largurasDasColunas(doc, medidas.larguraUtil, linhas, dias.length);
      const nomeInterno = (larguras[1] ?? LARGURA_MINIMA_NOME) - 7;
      for (const linha of linhas) {
        linha.tamanho = tamanhoQueCabe(doc, linha.nome, linha.fonte, tamanhoNome, 5.4, nomeInterno);
      }
      fatias.push({ dias, linhas });
    }
  }
  return fatias.length > 0 ? fatias : [{ dias: [], linhas: [] }];
}

function temPresencaParcial(relatorio: RelatorioGrade): boolean {
  return relatorio.alunos.some((aluno) => aluno.marcas.includes("S") || aluno.parciais > 0);
}

function desenharCabecalho(
  doc: jsPDF,
  medidas: Medidas,
  relatorio: RelatorioGrade,
  retrato: RetratoGrade["retrato"],
  fatia: Fatia,
  pagina: number,
  total: number,
  brasao: string | null,
  mensal: FolhaMensal | null,
): void {
  const { largura } = medidas;
  doc.setFillColor(...VERDE_ESCURO);
  doc.rect(MARGEM_X, MARGEM_Y, medidas.larguraUtil, 2.2, "F");

  let textoX = MARGEM_X;
  if (brasao) {
    const larguraBrasao = ALTURA_BRASAO * RAZAO_BRASAO;
    try {
      doc.addImage(brasao, "PNG", MARGEM_X, MARGEM_Y + 3.6, larguraBrasao, ALTURA_BRASAO);
      textoX = MARGEM_X + larguraBrasao + FOLGA_BRASAO;
    } catch {
      textoX = MARGEM_X;
    }
  }

  const rotulos = mensal
    ? rotulosDaFolhaMensal(relatorio.turmaOriginal, mensal.mes)
    : { ...rotulosDaFolha(relatorio.de, relatorio.ate), subtitulo: "" };
  const recorte =
    fatia.dias.length > 0 && fatia.dias.length < relatorio.dias.length
      ? ` · ${rotuloDataCurta(fatia.dias[0] ?? "")} a ${rotuloDataCurta(fatia.dias[fatia.dias.length - 1] ?? "")}`
      : "";
  const turma = mensal
    ? rotulosDaFolhaMensal(relatorio.turmaOriginal, mensal.mes).titulo + recorte
    : `${relatorio.turmaOriginal} · ${rotulos.periodo}${recorte}`;
  const subtituloTexto = mensal ? rotulos.subtitulo : rotulos.titulo;
  const desistentes = relatorio.alunos.filter((aluno) => aluno.desistente).length;
  const ativos = relatorio.alunos.length - desistentes;
  const parte = total > 1 ? `  ·  Parte ${pagina} de ${total}` : "";
  const metas = [
    `${quantidade(relatorio.alunos.length, "aluno", "alunos")}  ·  ${quantidade(ativos, "ativo", "ativos")}`,
    `${quantidade(desistentes, "desistente", "desistentes")}  ·  ${quantidade(relatorio.dias.length, "dia letivo", "dias letivos")}${mensal ? parte : ""}`,
    ...(mensal ? [] : [`${retrato.emTexto}  ·  ${retrato.hash.slice(0, 12)}${parte}`]),
  ];
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.6);
  const larguraMeta = Math.max(...metas.map((meta) => doc.getTextWidth(meta)));
  const limite = largura - MARGEM_X - larguraMeta - 8;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.4);
  doc.setTextColor(...VERDE_ESCURO);
  doc.text(ESCOLA, textoX, MARGEM_Y + 13);
  const escolaLargura = doc.getTextWidth(ESCOLA);
  let subtitulo = 7.2;
  while (
    subtitulo > 6 &&
    textoX + escolaLargura + larguraDoTexto(doc, `  ·  ${subtituloTexto}`, "normal", subtitulo) >
      limite
  ) {
    subtitulo -= 0.2;
  }
  doc.setFont("helvetica", "normal");
  doc.setFontSize(subtitulo);
  doc.setTextColor(...TEXTO_SUAVE);
  doc.text(`  ·  ${subtituloTexto}`, textoX + escolaLargura, MARGEM_Y + 12.8);

  let tituloTurma = 12;
  while (tituloTurma > 8 && textoX + larguraDoTexto(doc, turma, "bold", tituloTurma) > limite) {
    tituloTurma -= 0.2;
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(tituloTurma);
  doc.setTextColor(...VERDE);
  doc.text(turma, textoX, MARGEM_Y + 27.2);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.6);
  doc.setTextColor(...TEXTO_SUAVE);
  const direita = largura - MARGEM_X;
  doc.text(metas[0] ?? "", direita, MARGEM_Y + 12.4, { align: "right" });
  doc.text(metas[1] ?? "", direita, MARGEM_Y + 21.2, { align: "right" });
  if (metas[2]) doc.text(metas[2], direita, MARGEM_Y + 30, { align: "right" });
}

function desenharRodape(doc: jsPDF, medidas: Medidas, assinatura: string, parcial: boolean): void {
  const base = medidas.altura - MARGEM_Y - 2;
  doc.setDrawColor(...BORDA);
  doc.setLineWidth(0.5);
  doc.line(MARGEM_X, base - 10.2, medidas.largura - MARGEM_X, base - 10.2);

  const itens = [
    { codigo: "P", cor: VERDE, rotulo: "Presença" },
    { codigo: "F", cor: VERMELHO, rotulo: "Falta" },
    { codigo: "FJ", cor: LARANJA, rotulo: "Falta Justificada" },
    ...(parcial ? [{ codigo: "S", cor: PARCIAL, rotulo: "Presença parcial" }] : []),
  ];
  const direita = `FrequenciApp  ·  ${assinatura}`;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.6);
  doc.setTextColor(...TEXTO_SUAVE);
  doc.text(direita, medidas.largura - MARGEM_X, base, { align: "right" });

  let x = MARGEM_X;
  const limite = medidas.largura - MARGEM_X - doc.getTextWidth(direita) - 8;
  for (let indice = 0; indice < itens.length; indice += 1) {
    const item = itens[indice];
    if (!item) continue;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.8);
    const codigoLargura = doc.getTextWidth(item.codigo);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.6);
    const texto = `= ${item.rotulo}${indice < itens.length - 1 ? "   ·   " : ""}`;
    const textoLargura = doc.getTextWidth(texto);
    if (x + codigoLargura + 2.5 + textoLargura > limite) break;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.8);
    doc.setTextColor(...item.cor);
    doc.text(item.codigo, x, base);
    x += codigoLargura + 2.5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.6);
    doc.setTextColor(...TEXTO_SUAVE);
    doc.text(texto, x, base);
    x += textoLargura;
  }
}

function pintarCelula(
  dados: CellHookData,
  linha: LinhaFolha | undefined,
  quantidadeDias: number,
  cabecalho: number,
  corpo: number,
): void {
  const coluna = dados.column.index;
  const dia = coluna - 4;
  dados.cell.styles.valign = "middle";
  dados.cell.styles.font = "helvetica";
  dados.cell.styles.lineColor = BORDA;
  dados.cell.styles.lineWidth = 0.45;
  if (dados.section === "head") {
    dados.cell.styles.fontStyle = "bold";
    dados.cell.styles.fontSize = Math.min(7.4, Math.max(6.4, cabecalho * 0.54));
    dados.cell.styles.halign = coluna === 1 ? "left" : "center";
    dados.cell.styles.minCellHeight = cabecalho;
    dados.cell.styles.textColor = BRANCO;
    dados.cell.styles.fillColor = VERDE;
    if (coluna === 2) {
      dados.cell.styles.fillColor = VERMELHO_CABECALHO;
      dados.cell.styles.textColor = VERMELHO;
    } else if (coluna === 3) {
      dados.cell.styles.fillColor = LARANJA_CABECALHO;
      dados.cell.styles.textColor = LARANJA;
    } else if (dia >= 0) {
      dados.cell.styles.fillColor = dia % 2 === 0 ? VERDE : VERDE_ESCURO;
    }
    dados.cell.styles.cellPadding =
      coluna === 1
        ? { top: 0, right: 3, bottom: 0, left: 4 }
        : { top: 0, right: 1, bottom: 0, left: 1 };
    return;
  }

  const tamanhoMarca = Math.min(7.8, Math.max(6.4, corpo * 0.68));
  const tamanhoNumero = Math.min(7, Math.max(6.2, corpo * 0.6));
  dados.cell.styles.minCellHeight = corpo;
  dados.cell.styles.halign = coluna === 1 ? "left" : "center";
  dados.cell.styles.cellPadding =
    coluna === 1
      ? { top: 0, right: 3, bottom: 0, left: 4 }
      : { top: 0, right: 1, bottom: 0, left: 1 };
  const desistente = linha?.desistente === true;
  if (coluna === 0) {
    dados.cell.styles.fontStyle = "normal";
    dados.cell.styles.fontSize = tamanhoNumero;
    dados.cell.styles.fillColor = desistente ? VERMELHO_CORPO : FUNDO_NUMERO;
    dados.cell.styles.textColor = desistente ? VERMELHO : TEXTO_SUAVE;
    return;
  }
  if (coluna === 1) {
    dados.cell.styles.fontStyle = linha?.fonte ?? "normal";
    dados.cell.styles.fontSize = linha?.tamanho ?? tamanhoNumero;
    dados.cell.styles.fillColor = desistente ? VERMELHO_CORPO : CREME;
    dados.cell.styles.textColor = desistente ? VERMELHO : TEXTO;
    return;
  }
  if (coluna === 2 || coluna === 3) {
    dados.cell.styles.fontStyle = "bold";
    dados.cell.styles.fontSize = tamanhoMarca;
    dados.cell.styles.fillColor = coluna === 2 ? VERMELHO_CORPO : LARANJA_CORPO;
    dados.cell.styles.textColor = coluna === 2 ? VERMELHO : LARANJA;
    return;
  }
  if (dia < 0 || dia >= quantidadeDias) return;
  const marca = linha?.marcas[dia] ?? "";
  dados.cell.styles.fontStyle = "bold";
  dados.cell.styles.fontSize = tamanhoMarca;
  dados.cell.styles.fillColor = desistente
    ? VERMELHO_CORPO
    : dia % 2 === 0
      ? MARROM_CLARO
      : MARROM_MEDIO;
  dados.cell.styles.textColor = COR_DA_MARCA[marca] ?? TEXTO;
}

function desenharTabela(doc: jsPDF, autoTabela: AutoTabela, medidas: Medidas, fatia: Fatia): void {
  if (fatia.linhas.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...TEXTO);
    doc.text("Nenhum aluno no período.", MARGEM_X, medidas.topoTabela + 12);
    return;
  }
  const { cabecalho, corpo } = alturasDasLinhas(medidas.alturaTabela, fatia.linhas.length);
  const larguras = largurasDasColunas(doc, medidas.larguraUtil, fatia.linhas, fatia.dias.length);
  const estilos: UserOptions["columnStyles"] = {};
  larguras.forEach((largura, indice) => {
    estilos[String(indice)] = { cellWidth: largura };
  });
  const cabecalhoLinha = ["Nº", "Aluno", "Faltas", "FJ", ...fatia.dias.map(rotuloDoDia)];
  const corpoLinhas = fatia.linhas.map((linha) => [
    String(linha.numero),
    linha.nome,
    String(linha.faltas),
    String(linha.justificadas),
    ...linha.marcas,
  ]);
  autoTabela(doc, {
    startY: medidas.topoTabela,
    margin: {
      top: medidas.topoTabela,
      bottom: medidas.baseRodape,
      left: MARGEM_X,
      right: MARGEM_X,
    },
    tableWidth: medidas.larguraUtil,
    theme: "grid",
    showHead: "firstPage",
    pageBreak: "avoid",
    rowPageBreak: "avoid",
    horizontalPageBreak: false,
    tableLineWidth: 0.8,
    tableLineColor: CAIXA,
    styles: {
      font: "helvetica",
      overflow: "hidden",
      valign: "middle",
      cellPadding: { top: 0, right: 1, bottom: 0, left: 1 },
      lineColor: BORDA,
      lineWidth: 0.45,
      textColor: TEXTO,
    },
    columnStyles: estilos,
    head: [cabecalhoLinha],
    body: corpoLinhas,
    didParseCell: (dados) => {
      pintarCelula(dados, fatia.linhas[dados.row.index], fatia.dias.length, cabecalho, corpo);
    },
    didDrawCell: (dados) => {
      if (dados.section === "head") {
        doc.setDrawColor(...CAIXA);
        doc.setLineWidth(0.8);
        doc.line(
          dados.cell.x,
          dados.cell.y + dados.cell.height,
          dados.cell.x + dados.cell.width,
          dados.cell.y + dados.cell.height,
        );
      }
      if (dados.column.index !== 3) return;
      doc.setDrawColor(...BORDA_FORTE);
      doc.setLineWidth(0.9);
      doc.line(
        dados.cell.x + dados.cell.width,
        dados.cell.y,
        dados.cell.x + dados.cell.width,
        dados.cell.y + dados.cell.height,
      );
    },
  });
}

/** Lê o brasão estático. Sem o arquivo, a folha segue só com o cabeçalho textual. */
export async function carregarBrasaoDaFolha(): Promise<string | null> {
  try {
    const resposta = await fetch("/brasao-escola.png");
    if (!resposta.ok) return null;
    const bytes = new Uint8Array(await resposta.arrayBuffer());
    let binario = "";
    for (const byte of bytes) binario += String.fromCharCode(byte);
    return `data:image/png;base64,${btoa(binario)}`;
  } catch {
    return null;
  }
}

function assinaturaDoRodape(retrato: RetratoGrade["retrato"], mensal: FolhaMensal | null): string {
  if (!mensal) return `Retrato ${retrato.hash}`;
  const geradaEm = new Intl.DateTimeFormat("pt-BR", {
    timeZone: retrato.fuso,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(retrato.em));
  const parcial = mensal.parcialAte ? `Parcial até ${diaEMes(mensal.parcialAte)}  ·  ` : "";
  return `${parcial}Gerado em ${geradaEm}`;
}

/** Gera a folha de frequência em A4 paisagem. */
export async function gerarFolhaFrequenciaPdf(
  relatorio: RelatorioGrade,
  retrato: RetratoGrade["retrato"],
  brasao?: string | null,
  mensal: FolhaMensal | null = null,
): Promise<Blob> {
  const [{ jsPDF }, { default: autoTabela }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const rotulos = rotulosDaFolha(relatorio.de, relatorio.ate);
  doc.setProperties({
    title: mensal
      ? `Folha de Frequência \u00b7 ${rotulosDaFolhaMensal(relatorio.turmaOriginal, mensal.mes).titulo}`
      : `Folha de Frequência · ${relatorio.turmaOriginal} · ${rotulos.periodo}`,
    subject: `Retrato ${retrato.hash}`,
    author: "FrequenciApp",
    creator: "FrequenciApp",
  });
  const medidas = medidasDaPagina(doc);
  const fatias = montarFatias(doc, relatorio, medidas);
  const parcial = temPresencaParcial(relatorio);
  fatias.forEach((fatia, indice) => {
    if (indice > 0) doc.addPage();
    desenharTabela(doc, autoTabela, medidas, fatia);
  });
  const total = doc.getNumberOfPages();
  for (let pagina = 1; pagina <= total; pagina += 1) {
    doc.setPage(pagina);
    const fatia = fatias[pagina - 1] ?? fatias[fatias.length - 1];
    if (!fatia) continue;
    desenharCabecalho(
      doc,
      medidas,
      relatorio,
      retrato,
      fatia,
      pagina,
      total,
      brasao ?? null,
      mensal,
    );
    desenharRodape(doc, medidas, assinaturaDoRodape(retrato, mensal), parcial);
  }
  return doc.output("blob");
}

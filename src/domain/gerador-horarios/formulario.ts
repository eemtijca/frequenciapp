// Lê a grade semanal do Google Forms e compara cada resposta com os bloqueios do rascunho.
import { normalizar } from "@/domain/frequencia";
import { DIAS_DA_SEMANA } from "@/domain/horarios-semanais";
import { comMaiuscula } from "@/domain/texto";
import {
  emailProfessorValido,
  mesmaPosicao,
  normalizarEmailProfessor,
  problemaNoPlano,
  temposEmOrdem,
  type PlanoSemanal,
  type Posicao,
  type Professor,
} from "./plano";

type Semana = Pick<PlanoSemanal, "dias" | "tempos">;
export const MAX_RESPOSTAS = 1000;

export interface RespostaFormulario {
  linha: number;
  email: string | null;
  // Uma lista vazia confirma disponibilidade total. Um valor nulo exige conferência.
  indisponiveis: Posicao[] | null;
}

export interface PreviaProfessor {
  professor: Professor;
  situacao: "alterada" | "igual" | "pendente" | "semEmail" | "duplicada" | "incompleta";
  linhas: number[];
  adicionados: Posicao[];
  liberados: Posicao[];
  indisponiveis: Posicao[] | null;
}

export function modeloFormulario(semana: Semana) {
  return {
    titulos: DIAS_DA_SEMANA.filter(({ valor }) => semana.dias.includes(valor)).map(({ rotulo }) =>
      comMaiuscula(rotulo),
    ),
    linhas: temposEmOrdem(semana.tempos).map(({ inicio, fim }) => `${inicio} - ${fim}`),
    opcoes: ["Disponível", "Indisponível"],
  };
}

function texto(celula: unknown) {
  return typeof celula === "string" ? normalizar(celula).replace(/\s+/g, " ") : "";
}

function diaDaGrade(titulo: string) {
  const nome = titulo.trim().replace(/(?: ?- ?| )feira$|\.$/, "");
  return DIAS_DA_SEMANA.find(
    (d) => nome === normalizar(d.abreviacao) || nome === normalizar(d.rotulo).replace("-feira", ""),
  )?.valor;
}

function lerCabecalho(
  semana: Semana,
  cabecalho: unknown[],
): { email: number; colunas: Map<string, number> } | { erro: string } {
  let email: number | undefined;
  const colunas = new Map<string, number>();
  for (const [indice, celula] of cabecalho.entries()) {
    const titulo = texto(celula).replace(/[\u2010-\u2015\u2212]/g, "-");
    // A tabela de respostas pode acrescentar um número para distinguir títulos repetidos.
    if (/^(?:endereco de e-?mail|e-?mail(?: address)?)(?:[ _]?(?:\d+|\(\d+\)))?$/.test(titulo)) {
      if (email !== undefined || /\d/.test(titulo))
        return { erro: "Mantenha apenas uma coluna de e-mail na aba." };
      email = indice;
      continue;
    }
    // A ordem das colunas pode mudar. Os dois extremos do tempo identificam a aula.
    const partes = /^([a-z. -]+)\[ ?(\d{1,2}:\d{2}) ?(?:-|as) ?(\d{1,2}:\d{2}) ?\]$/.exec(titulo);
    if (!partes) {
      if (/\d:\d/.test(titulo) || diaDaGrade(titulo.split("[")[0] ?? "")) {
        return { erro: "Confira os títulos dos horários na aba de respostas." };
      }
      continue;
    }
    const dia = diaDaGrade(partes[1] ?? "");
    const inicio = partes[2]?.padStart(5, "0");
    const fim = partes[3]?.padStart(5, "0");
    const tempo = semana.tempos.find((t) => t.inicio === inicio && t.fim === fim);
    if (!dia || !semana.dias.includes(dia) || !tempo) {
      return { erro: "Os dias ou tempos da planilha diferem da semana do gerador." };
    }
    const chave = `${dia}/${tempo.id}`;
    if (colunas.has(chave)) return { erro: "Há duas colunas para o mesmo horário na planilha." };
    colunas.set(chave, indice);
  }
  if (email === undefined) return { erro: "Falta a coluna de e-mail na aba de respostas." };
  if (colunas.size !== semana.dias.length * semana.tempos.length) {
    return { erro: "Faltam horários na planilha. Confira o modelo da semana do gerador." };
  }
  return { email, colunas };
}

function lerBloqueios(linha: unknown[], colunas: Map<string, number>, semana: Semana) {
  const indisponiveis: Posicao[] = [];
  for (const dia of semana.dias) {
    for (const tempo of semana.tempos) {
      const indice = colunas.get(`${dia}/${tempo.id}`);
      if (indice === undefined) return null;
      const valor = texto(linha[indice]);
      if (valor === "indisponivel") indisponiveis.push({ dia, tempoId: tempo.id });
      else if (valor !== "disponivel") return null;
    }
  }
  return indisponiveis;
}

export function lerRespostasFormulario(
  semana: Semana,
  linhas: unknown[][],
): { respostas: RespostaFormulario[] } | { erro: string } {
  const problema = problemaNoPlano({ ...semana, professores: [], cargas: [], aulas: [] });
  if (problema) return { erro: problema };
  if (linhas.length > MAX_RESPOSTAS + 1) {
    return { erro: `A planilha excede o limite de ${MAX_RESPOSTAS} linhas de respostas.` };
  }
  const cabecalho = lerCabecalho(semana, linhas[0] ?? []);
  if ("erro" in cabecalho) return cabecalho;
  const respostas: RespostaFormulario[] = [];
  for (let indice = 1; indice < linhas.length; indice++) {
    const linha = linhas[indice];
    if (!linha || linha.every((c) => c == null || (typeof c === "string" && !c.trim()))) continue;
    const celula = linha[cabecalho.email];
    const email = typeof celula === "string" ? normalizarEmailProfessor(celula) : "";
    respostas.push({
      linha: indice + 1,
      email: emailProfessorValido(email) ? email : null,
      indisponiveis: lerBloqueios(linha, cabecalho.colunas, semana),
    });
  }
  return { respostas };
}

function diferenca(antes: Posicao[], depois: Posicao[]) {
  return depois.filter((p) => !antes.some((antiga) => mesmaPosicao(antiga, p)));
}

export function previaFormulario(plano: PlanoSemanal, respostas: RespostaFormulario[]) {
  const porEmail = new Map<string, RespostaFormulario[]>();
  for (const resposta of respostas) {
    if (!resposta.email) continue;
    const grupo = porEmail.get(resposta.email);
    if (grupo) grupo.push(resposta);
    else porEmail.set(resposta.email, [resposta]);
  }

  const professores = plano.professores.map((professor): PreviaProfessor => {
    const email = normalizarEmailProfessor(professor.email ?? "");
    const grupo = porEmail.get(email) ?? [];
    const previa: PreviaProfessor = {
      professor,
      situacao: email ? "pendente" : "semEmail",
      linhas: grupo.map((r) => r.linha),
      adicionados: [],
      liberados: [],
      indisponiveis: null,
    };
    if (!grupo.length) return previa;
    if (grupo.length > 1) return { ...previa, situacao: "duplicada" };
    const indisponiveis = grupo[0]?.indisponiveis;
    if (!indisponiveis) return { ...previa, situacao: "incompleta" };
    const adicionados = diferenca(professor.indisponiveis, indisponiveis);
    const liberados = diferenca(indisponiveis, professor.indisponiveis);
    return {
      ...previa,
      situacao: adicionados.length || liberados.length ? "alterada" : "igual",
      adicionados,
      liberados,
      indisponiveis,
    };
  });
  const emails = new Set(plano.professores.map((p) => normalizarEmailProfessor(p.email ?? "")));
  const semVinculo = respostas.filter((r) => !r.email || !emails.has(r.email));
  return { professores, semVinculo };
}

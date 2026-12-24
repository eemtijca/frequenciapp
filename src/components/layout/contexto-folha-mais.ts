// Contexto da folha "Mais": papel, configuração, dia, rascunhos e conexão viram grupos e cartão.
// Função pura sobre o estado que o shell já possui, sem nenhuma chamada de rede nova.
import type { Visao } from "@/components/aplicacao";
import {
  CADASTROS_GESTAO,
  CATEGORIAS_CONFIGURACOES,
  type CadastroGestao,
  type DestinoConfiguracoes,
} from "@/components/gestao/destinos-gestao";
import type { DestinoRelatorios } from "@/components/relatorios/navegacao-relatorios";
import { BARRA_INFERIOR_PADRAO } from "@/domain/barra-inferior";
import {
  bloqueioDoPeriodo,
  feriadoNaData,
  type Feriado,
  type PeriodoLetivo,
} from "@/domain/calendario-letivo";
import { alunoDesistenteNoDia, type Aluno, type Frequencia, type Turma } from "@/domain/frequencia";
import { coberturaDoDia } from "@/domain/relatorios";
import {
  ehPapelDaEquipe,
  ehSomenteConsulta,
  temCapacidade,
  type Identidade,
} from "@/domain/usuarios";

export type DestinoFolhaMais =
  | { visao: Visao }
  | { visao: "relatorios"; relatorio: DestinoRelatorios }
  | { visao: "gestao"; cadastro: CadastroGestao }
  | { visao: "gestao"; configuracao: DestinoConfiguracoes }
  | { visao: "chamada"; alvoChamada: { dia: string; turmaId: string } }
  | { externa: string };

export interface ItemFolhaMais {
  rotulo: string;
  subtitulo?: string;
  /** Nome acessível quando o rótulo visível se repete em outro grupo da folha. */
  acessivel?: string;
  icone: string;
  destino: DestinoFolhaMais;
  ativo: boolean;
  pendente?: boolean;
}

const DESTINOS_RELATORIOS_FOLHA: {
  valor: DestinoRelatorios;
  rotulo: string;
  icone: string;
  acessivel?: string;
}[] = [
  { valor: "resumo", rotulo: "Resumo", icone: "monitoring" },
  { valor: "historico", rotulo: "Histórico", icone: "history" },
  { valor: "grade", rotulo: "Grade", icone: "table_view" },
  { valor: "aluno", rotulo: "Por aluno", icone: "person" },
  {
    valor: "movimentacoes",
    rotulo: "Saídas e Entradas",
    icone: "swap_horiz",
    acessivel: "Relatório de saídas e entradas",
  },
];

const ICONES_CADASTROS: Record<CadastroGestao, string> = {
  series: "school",
  turmas: "groups",
  alunos: "group",
  equipe: "badge",
  diretores: "shield",
};

const ICONES_CATEGORIAS: Record<string, string> = {
  escola: "tune",
  horarios: "schedule",
  planilhas: "table_view",
  acesso: "shield",
  dados: "inventory_2",
};

export interface GrupoFolhaMais {
  titulo: string;
  itens: ItemFolhaMais[];
}

export type CartaoContextoFolha =
  | { tipo: "rascunho"; titulo: string; texto: string; destino: DestinoFolhaMais }
  | { tipo: "chamada-hoje"; titulo: string; texto: string; destino: DestinoFolhaMais }
  | { tipo: "feriado"; titulo: string; texto: string };

export interface ContextoFolhaMais {
  dataRotulo: string;
  atualizadoRotulo: string;
  grupos: GrupoFolhaMais[];
  cartao: CartaoContextoFolha | null;
  rascunhosPendentes: boolean;
  textoRascunhos: string;
}

export interface EntradaContextoFolhaMais {
  usuario: Identidade;
  diaCorrente: string;
  fuso: string;
  carregadoEm: string;
  online: boolean;
  visaoAtual: Visao;
  emConfiguracoes: boolean;
  cadastroAtual: CadastroGestao;
  destinoConfiguracoesAtual: DestinoConfiguracoes;
  destinoRelatoriosAtual: DestinoRelatorios;
  saidaAntecipada: boolean;
  provasNaNavegacao: boolean;
  feriados: readonly Feriado[];
  periodosLetivos?: readonly PeriodoLetivo[];
  turmas: readonly Turma[];
  alunos: readonly Aluno[];
  /** Frequências do mês corrente; null quando não há uma leitura confirmada. */
  frequencias: readonly Frequencia[] | null;
  pendenteParcial: boolean;
  pendenteHorarios: boolean;
  pendenteConfiguracao: boolean;
  rascunhoChamada: boolean;
  /** Visões exibidas na barra inferior; sem ela, aplica o padrão da classe do usuário. */
  visoesNaBarra?: readonly Visao[];
}

export interface LeituraMensalDeFrequencias {
  mes: string;
  frequencias: readonly Frequencia[];
}

export function manterLeituraDoMesCorrente(
  anterior: LeituraMensalDeFrequencias | null,
  mesCorrente: string,
  leitura: LeituraMensalDeFrequencias,
): LeituraMensalDeFrequencias | null {
  return leitura.mes === mesCorrente ? leitura : anterior;
}

function rotuloDaData(dia: string): string {
  const data = new Date(`${dia}T12:00:00`);
  const bruto = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(data);
  return bruto.charAt(0).toUpperCase() + bruto.slice(1);
}

function rotuloDeAtualizacao(carregadoEm: string, fuso: string): string {
  const instante = new Date(carregadoEm);
  if (Number.isNaN(instante.getTime())) return "";
  const hora = new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: fuso,
  }).format(instante);
  return `Atualizado às ${hora}`;
}

export function construirContextoFolhaMais(entrada: EntradaContextoFolhaMais): ContextoFolhaMais {
  const { usuario, visaoAtual, emConfiguracoes } = entrada;
  const ehAdmin = temCapacidade(usuario.papel, "administrar");
  const podeOperar = temCapacidade(usuario.papel, "operar");
  const somenteConsulta = ehSomenteConsulta(usuario.papel);
  const papel = usuario.papel;
  const naBarra = new Set<Visao>(
    entrada.visoesNaBarra ?? (ehPapelDaEquipe(papel) ? BARRA_INFERIOR_PADRAO[papel] : []),
  );

  const grupos: GrupoFolhaMais[] = [];

  const diario: ItemFolhaMais[] = [];
  if (!naBarra.has("painel")) {
    diario.push({
      rotulo: "Painel",
      icone: "dashboard",
      destino: { visao: "painel" },
      ativo: visaoAtual === "painel",
    });
  }
  if (!somenteConsulta && !naBarra.has("chamada")) {
    diario.push({
      rotulo: "Chamada",
      icone: "checklist",
      destino: { visao: "chamada" },
      ativo: visaoAtual === "chamada",
      pendente: entrada.rascunhoChamada || undefined,
    });
  }
  if (podeOperar && !somenteConsulta && !naBarra.has("chamada-parcial")) {
    diario.push({
      rotulo: "Chamada Parcial",
      icone: "pending_actions",
      destino: { visao: "chamada-parcial" },
      ativo: visaoAtual === "chamada-parcial",
      pendente: entrada.pendenteParcial || undefined,
    });
  }
  if (!somenteConsulta && entrada.saidaAntecipada) {
    diario.push({
      rotulo: "Saídas e Entradas",
      subtitulo: "Atrasos e liberações antecipadas",
      icone: "logout",
      destino: { visao: "saidas" },
      ativo: visaoAtual === "saidas",
    });
  }
  if (diario.length > 0) grupos.push({ titulo: "Diário", itens: diario });

  const academico: ItemFolhaMais[] = [];
  if (!somenteConsulta) {
    academico.push({
      rotulo: "Horários",
      icone: "calendar_month",
      destino: { visao: "horarios" },
      ativo: visaoAtual === "horarios",
      pendente: entrada.pendenteHorarios || undefined,
    });
  }
  if ((podeOperar || somenteConsulta) && entrada.provasNaNavegacao) {
    academico.push({
      rotulo: "Provas",
      icone: "fact_check",
      destino: { visao: "provas" },
      ativo: visaoAtual === "provas",
    });
  }
  if (!ehAdmin && !somenteConsulta) {
    academico.push({
      rotulo: "Alunos",
      icone: "groups",
      destino: { visao: "alunos" },
      ativo: visaoAtual === "alunos",
    });
  }
  if (academico.length > 0) grupos.push({ titulo: "Acadêmico", itens: academico });

  const permitidosRelatorios: readonly DestinoRelatorios[] = somenteConsulta
    ? ["grade", "aluno"]
    : DESTINOS_RELATORIOS_FOLHA.map((destino) => destino.valor);
  const analise: ItemFolhaMais[] = DESTINOS_RELATORIOS_FOLHA.filter((destino) =>
    permitidosRelatorios.includes(destino.valor),
  ).map((destino) => ({
    rotulo: destino.rotulo,
    acessivel: destino.acessivel,
    icone: destino.icone,
    destino: { visao: "relatorios" as const, relatorio: destino.valor },
    ativo: visaoAtual === "relatorios" && entrada.destinoRelatoriosAtual === destino.valor,
  }));
  if (papel === "ADMIN" || papel === "COORDENACAO") {
    analise.push({
      rotulo: "FrequenciBI",
      icone: "monitoring",
      destino: { externa: "/bi" },
      ativo: false,
    });
  }
  grupos.push({ titulo: "Análise", itens: analise });

  if (ehAdmin) {
    const itensGestao: ItemFolhaMais[] = (
      Object.entries(CADASTROS_GESTAO) as [CadastroGestao, string][]
    ).map(([valor, rotulo]) => ({
      rotulo,
      icone: ICONES_CADASTROS[valor],
      destino: { visao: "gestao" as const, cadastro: valor },
      ativo: visaoAtual === "gestao" && !emConfiguracoes && entrada.cadastroAtual === valor,
      pendente: valor === entrada.cadastroAtual && entrada.pendenteHorarios ? true : undefined,
    }));
    for (const categoria of CATEGORIAS_CONFIGURACOES) {
      const iconeCategoria = ICONES_CATEGORIAS[categoria.valor] ?? "settings";
      if ("secoes" in categoria) {
        for (const secao of categoria.secoes) {
          const ativo =
            visaoAtual === "gestao" &&
            emConfiguracoes &&
            entrada.destinoConfiguracoesAtual === secao.valor;
          itensGestao.push({
            rotulo: secao.rotulo,
            subtitulo: categoria.rotulo,
            acessivel: `${categoria.rotulo}: ${secao.rotulo}`,
            icone: iconeCategoria,
            destino: { visao: "gestao" as const, configuracao: secao.valor },
            ativo,
            pendente: ativo && entrada.pendenteConfiguracao ? true : undefined,
          });
        }
      } else {
        const ativo =
          visaoAtual === "gestao" &&
          emConfiguracoes &&
          entrada.destinoConfiguracoesAtual === categoria.valor;
        itensGestao.push({
          rotulo: categoria.rotulo,
          subtitulo: "Configurações",
          acessivel: `Configurações: ${categoria.rotulo}`,
          icone: iconeCategoria,
          destino: { visao: "gestao" as const, configuracao: categoria.valor },
          ativo,
          pendente: ativo && entrada.pendenteConfiguracao ? true : undefined,
        });
      }
    }
    grupos.push({ titulo: "Gestão", itens: itensGestao });
  }

  const feriado = feriadoNaData(entrada.feriados, entrada.diaCorrente);
  let cartao: CartaoContextoFolha | null = null;
  if (entrada.pendenteParcial) {
    cartao = {
      tipo: "rascunho",
      titulo: "Rascunho aguardando envio",
      texto: "As alterações da Chamada parcial ainda não foram salvas.",
      destino: { visao: "chamada-parcial" },
    };
  } else if (entrada.pendenteHorarios || entrada.pendenteConfiguracao) {
    cartao = {
      tipo: "rascunho",
      titulo: "Rascunho aguardando envio",
      texto: "Há alterações não salvas na Gestão.",
      destino: ehAdmin
        ? {
            visao: "gestao",
            configuracao: entrada.pendenteHorarios ? "aulas" : entrada.destinoConfiguracoesAtual,
          }
        : { visao: "horarios" },
    };
  } else if (entrada.rascunhoChamada) {
    cartao = {
      tipo: "rascunho",
      titulo: "Rascunho aguardando envio",
      texto: "A marcação continua neste aparelho.",
      destino: { visao: "chamada" },
    };
  } else if (feriado) {
    cartao = {
      tipo: "feriado",
      titulo: "Hoje é feriado",
      texto: feriado.nome,
    };
  } else if (
    podeOperar &&
    !somenteConsulta &&
    entrada.frequencias !== null &&
    !bloqueioDoPeriodo(entrada.periodosLetivos ?? [], entrada.diaCorrente)
  ) {
    const dia = entrada.diaCorrente;
    const cobertura = coberturaDoDia(
      [...entrada.turmas],
      entrada.alunos.filter((aluno) => !alunoDesistenteNoDia(aluno, dia)),
      entrada.frequencias.filter((frequencia) => frequencia.dia === dia),
    );
    const [faltante] = cobertura.turmasPendentes;
    if (faltante) {
      const total = cobertura.turmas.length;
      const feitas = total - cobertura.turmasPendentes.length;
      cartao = {
        tipo: "chamada-hoje",
        titulo: "Chamada de hoje",
        texto:
          total === 1
            ? `${feitas} de ${total} turma já chamada hoje`
            : `${feitas} de ${total} turmas já chamadas hoje`,
        destino: { visao: "chamada", alvoChamada: { dia, turmaId: faltante.id } },
      };
    }
  }

  const rascunhosPendentes =
    entrada.pendenteParcial ||
    entrada.pendenteHorarios ||
    entrada.pendenteConfiguracao ||
    entrada.rascunhoChamada;
  const textoRascunhos = rascunhosPendentes
    ? "Rascunho pendente de envio neste aparelho"
    : entrada.online
      ? "Nenhum rascunho pendente de envio"
      : "Sem conexão. O rascunho continua neste aparelho.";

  return {
    dataRotulo: rotuloDaData(entrada.diaCorrente),
    atualizadoRotulo: rotuloDeAtualizacao(entrada.carregadoEm, entrada.fuso),
    grupos,
    cartao,
    rascunhosPendentes,
    textoRascunhos,
  };
}

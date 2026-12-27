// Contexto da folha "Mais": papel, configuração, dia, rascunhos e conexão viram grupos e cartão.
// Função pura sobre o estado que o shell já possui, sem nenhuma chamada de rede nova.
import type { Visao } from "@/components/aplicacao";
import {
  CATEGORIAS_CONFIGURACOES,
  type CadastroGestao,
  type DestinoConfiguracoes,
} from "@/components/gestao/destinos-gestao";
import {
  CATALOGO_BI,
  CATALOGO_CADASTROS,
  CATALOGO_CONFIGURACOES,
  CATALOGO_RELATORIOS,
  CATALOGO_VISOES,
  type DestinoRelatorios,
  type EntradaCatalogo,
} from "./catalogo-destinos";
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
  podePlanejarHorarios,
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

export interface ItemFolhaMais extends EntradaCatalogo {
  destino: DestinoFolhaMais;
  ativo: boolean;
  pendente?: boolean;
}

export interface GrupoFolhaMais {
  titulo: string;
  itens: ItemFolhaMais[];
}

/** Na grade, seções vizinhas de um só item viram uma, para não gastar uma fileira com cada. */
export function juntarGruposUnitarios(grupos: readonly GrupoFolhaMais[]): GrupoFolhaMais[] {
  const juntos: GrupoFolhaMais[] = [];
  let anteriorUnitario = false;
  for (const grupo of grupos) {
    const unitario = grupo.itens.length === 1;
    const ultimo = juntos.at(-1);
    if (unitario && anteriorUnitario && ultimo) {
      juntos[juntos.length - 1] = {
        titulo: `${ultimo.titulo} e ${grupo.titulo}`,
        itens: [...ultimo.itens, ...grupo.itens],
      };
      anteriorUnitario = false;
    } else {
      juntos.push(grupo);
      anteriorUnitario = unitario;
    }
  }
  return juntos;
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
  geradorParaCoordenacao: boolean;
  feriados: readonly Feriado[];
  periodosLetivos?: readonly PeriodoLetivo[];
  turmas: readonly Turma[];
  alunos: readonly Aluno[];
  /** Frequências do mês corrente; null quando não há uma leitura confirmada. */
  frequencias: readonly Frequencia[] | null;
  pendenteParcial: boolean;
  pendenteHorarios: boolean;
  pendenteGerador: boolean;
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
  const podePlanejar = podePlanejarHorarios(papel, entrada.geradorParaCoordenacao);
  const naBarra = new Set<Visao>(
    entrada.visoesNaBarra ?? (ehPapelDaEquipe(papel) ? BARRA_INFERIOR_PADRAO[papel] : []),
  );

  const grupos: GrupoFolhaMais[] = [];

  const diario: ItemFolhaMais[] = [];
  if (!naBarra.has("painel")) {
    diario.push({
      ...CATALOGO_VISOES.painel,
      destino: { visao: "painel" },
      ativo: visaoAtual === "painel",
    });
  }
  if (!somenteConsulta && !naBarra.has("chamada")) {
    diario.push({
      ...CATALOGO_VISOES.chamada,
      destino: { visao: "chamada" },
      ativo: visaoAtual === "chamada",
      pendente: entrada.rascunhoChamada || undefined,
    });
  }
  if (podeOperar && !somenteConsulta && !naBarra.has("chamada-parcial")) {
    diario.push({
      ...CATALOGO_VISOES["chamada-parcial"],
      destino: { visao: "chamada-parcial" },
      ativo: visaoAtual === "chamada-parcial",
      pendente: entrada.pendenteParcial || undefined,
    });
  }
  if (!somenteConsulta && entrada.saidaAntecipada) {
    diario.push({
      ...CATALOGO_VISOES.saidas,
      destino: { visao: "saidas" },
      ativo: visaoAtual === "saidas",
    });
  }
  if (diario.length > 0) grupos.push({ titulo: "Diário", itens: diario });

  const academico: ItemFolhaMais[] = [];
  if (!somenteConsulta) {
    academico.push({
      ...CATALOGO_VISOES.horarios,
      destino: { visao: "horarios" },
      ativo: visaoAtual === "horarios",
      pendente: entrada.pendenteHorarios || undefined,
    });
  }
  if (podePlanejar) {
    academico.push({
      ...CATALOGO_VISOES["gerador-horarios"],
      destino: { visao: "gerador-horarios" },
      ativo: visaoAtual === "gerador-horarios",
      pendente: entrada.pendenteGerador || undefined,
    });
  }
  if ((podeOperar || somenteConsulta) && entrada.provasNaNavegacao) {
    academico.push({
      ...CATALOGO_VISOES.provas,
      destino: { visao: "provas" },
      ativo: visaoAtual === "provas",
    });
  }
  if (!ehAdmin && !somenteConsulta) {
    academico.push({
      ...CATALOGO_VISOES.alunos,
      destino: { visao: "alunos" },
      ativo: visaoAtual === "alunos",
    });
  }
  if (academico.length > 0) grupos.push({ titulo: "Acadêmico", itens: academico });

  const permitidosRelatorios: readonly DestinoRelatorios[] = somenteConsulta
    ? ["grade", "aluno"]
    : (Object.keys(CATALOGO_RELATORIOS) as DestinoRelatorios[]);
  const analise: ItemFolhaMais[] = permitidosRelatorios.map((relatorio) => ({
    ...CATALOGO_RELATORIOS[relatorio],
    destino: { visao: "relatorios", relatorio },
    ativo: visaoAtual === "relatorios" && entrada.destinoRelatoriosAtual === relatorio,
  }));
  if (papel === "ADMIN" || papel === "COORDENACAO") {
    analise.push({
      ...CATALOGO_BI,
      destino: { externa: "/bi" },
      ativo: false,
    });
  }
  grupos.push({ titulo: "Análise", itens: analise });

  if (ehAdmin) {
    const itensGestao: ItemFolhaMais[] = (Object.keys(CATALOGO_CADASTROS) as CadastroGestao[]).map(
      (valor) => ({
        ...CATALOGO_CADASTROS[valor],
        destino: { visao: "gestao" as const, cadastro: valor },
        ativo: visaoAtual === "gestao" && !emConfiguracoes && entrada.cadastroAtual === valor,
        pendente: valor === entrada.cadastroAtual && entrada.pendenteHorarios ? true : undefined,
      }),
    );
    grupos.push({ titulo: "Gestão", itens: itensGestao });

    const itemDeConfiguracao = (valor: DestinoConfiguracoes): ItemFolhaMais => {
      const ativo =
        visaoAtual === "gestao" && emConfiguracoes && entrada.destinoConfiguracoesAtual === valor;
      return {
        ...CATALOGO_CONFIGURACOES[valor],
        destino: { visao: "gestao", configuracao: valor },
        ativo,
        pendente: ativo && entrada.pendenteConfiguracao ? true : undefined,
      };
    };
    // Categorias sem seções próprias se juntam em um grupo final, em vez de um grupo por item.
    const avulsos: ItemFolhaMais[] = [];
    for (const categoria of CATEGORIAS_CONFIGURACOES) {
      if ("secoes" in categoria) {
        grupos.push({
          titulo: `Configurações: ${categoria.rotulo}`,
          itens: categoria.secoes.map((secao) => itemDeConfiguracao(secao.valor)),
        });
      } else {
        avulsos.push(itemDeConfiguracao(categoria.valor));
      }
    }
    grupos.push({ titulo: "Configurações: Planilhas e dados", itens: avulsos });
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
  } else if (podePlanejar && entrada.pendenteGerador) {
    cartao = {
      tipo: "rascunho",
      titulo: "Rascunho aguardando envio",
      texto: "As alterações no gerador de horários ainda não foram salvas.",
      destino: { visao: "gerador-horarios" },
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
    (podePlanejar && entrada.pendenteGerador) ||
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

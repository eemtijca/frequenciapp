// Contexto da folha "Mais": papel, configuração, dia, rascunhos e conexão viram grupos e cartão.
// Função pura sobre o estado que o shell já possui, sem nenhuma chamada de rede nova.
import type { Visao } from "@/components/aplicacao";
import type { CadastroGestao, DestinoConfiguracoes } from "@/components/gestao/destinos-gestao";
import type { DestinoRelatorios } from "@/components/relatorios/navegacao-relatorios";
import { feriadoNaData, type Feriado } from "@/domain/calendario-letivo";
import type { Frequencia, Turma } from "@/domain/frequencia";
import { ehSomenteConsulta, temCapacidade, type Identidade } from "@/domain/usuarios";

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
  icone: string;
  destino: DestinoFolhaMais;
  ativo: boolean;
  pendente?: boolean;
}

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
  feriados: readonly Feriado[];
  turmas: readonly Turma[];
  frequencias: readonly Frequencia[];
  pendenteParcial: boolean;
  pendenteHorarios: boolean;
  pendenteConfiguracao: boolean;
  rascunhoChamada: boolean;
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

  const grupos: GrupoFolhaMais[] = [];

  if (!somenteConsulta && entrada.saidaAntecipada) {
    grupos.push({
      titulo: "Diário",
      itens: [
        {
          rotulo: "Saídas e Entradas",
          subtitulo: "Atrasos e liberações antecipadas",
          icone: "logout",
          destino: { visao: "saidas" },
          ativo: visaoAtual === "saidas",
        },
      ],
    });
  }

  if (!somenteConsulta) {
    const academico: ItemFolhaMais[] = [
      {
        rotulo: "Horários",
        icone: "calendar_month",
        destino: { visao: "horarios" },
        ativo: visaoAtual === "horarios",
        pendente: entrada.pendenteHorarios || undefined,
      },
    ];
    if (podeOperar) {
      academico.push({
        rotulo: "Provas",
        icone: "fact_check",
        destino: { visao: "provas" },
        ativo: visaoAtual === "provas",
      });
    }
    academico.push({
      rotulo: "Alunos",
      icone: "groups",
      destino: ehAdmin ? { visao: "gestao", cadastro: "alunos" } : { visao: "alunos" },
      ativo: ehAdmin
        ? visaoAtual === "gestao" && !emConfiguracoes && entrada.cadastroAtual === "alunos"
        : visaoAtual === "alunos",
    });
    grupos.push({ titulo: "Acadêmico", itens: academico });
  }

  const analise: ItemFolhaMais[] = [
    {
      rotulo: "Relatórios",
      icone: "summarize",
      destino: { visao: "relatorios", relatorio: entrada.destinoRelatoriosAtual },
      ativo: visaoAtual === "relatorios",
    },
  ];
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
    grupos.push({
      titulo: "Gestão",
      itens: [
        {
          rotulo: "Gestão",
          icone: "settings",
          destino: { visao: "gestao", cadastro: entrada.cadastroAtual },
          ativo: visaoAtual === "gestao" && !emConfiguracoes,
          pendente: entrada.pendenteHorarios || entrada.pendenteConfiguracao || undefined,
        },
        {
          rotulo: "Configurações",
          subtitulo: "Escola, horários, planilhas e acesso",
          icone: "tune",
          destino: { visao: "gestao", configuracao: entrada.destinoConfiguracoesAtual },
          ativo: visaoAtual === "gestao" && emConfiguracoes,
          pendente: entrada.pendenteConfiguracao || undefined,
        },
      ],
    });
  }

  const feriado = feriadoNaData(entrada.feriados, entrada.diaCorrente);
  const idsTurmas = new Set(entrada.turmas.map((turma) => turma.id));
  const registradas = new Set(
    entrada.frequencias
      .filter(
        (frequencia) => frequencia.dia === entrada.diaCorrente && idsTurmas.has(frequencia.turmaId),
      )
      .map((frequencia) => frequencia.turmaId),
  );
  const faltante = entrada.turmas.find((turma) => !registradas.has(turma.id));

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
      destino: { visao: "gestao", cadastro: entrada.cadastroAtual },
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
  } else if (podeOperar && !somenteConsulta && faltante) {
    const total = entrada.turmas.length;
    const feitas = registradas.size;
    cartao = {
      tipo: "chamada-hoje",
      titulo: "Chamada de hoje",
      texto:
        total === 1
          ? `${feitas} de ${total} turma já chamada hoje`
          : `${feitas} de ${total} turmas já chamadas hoje`,
      destino: {
        visao: "chamada",
        alvoChamada: { dia: entrada.diaCorrente, turmaId: faltante.id },
      },
    };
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

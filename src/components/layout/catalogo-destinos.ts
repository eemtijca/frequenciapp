// Catálogo único dos destinos de navegação: título, subtítulo, ícone e nome acessível.
// Alimenta o menu lateral do desktop e a folha "Mais", em lista ou em grade.
import {
  CADASTROS_GESTAO,
  CATEGORIAS_CONFIGURACOES,
  type CadastroGestao,
  type DestinoConfiguracoes,
} from "@/components/gestao/destinos-gestao";
import { METADADOS_DESTINO_BARRA, type DestinoBarraInferior } from "@/domain/barra-inferior";

export interface EntradaCatalogo {
  titulo: string;
  /** Explicação curta do destino; cabe em um quadro da grade de três colunas. */
  subtitulo: string;
  icone: string;
  /** Nome acessível quando o título se repete em outro grupo. */
  acessivel?: string;
}

export type DestinoRelatorios = "resumo" | "historico" | "grade" | "aluno" | "movimentacoes";

/** Tela a abrir, com a seção, o dia ou a turma quando o caminho já os conhece. */
export interface DestinoNavegacao {
  visao: DestinoBarraInferior;
  alvoChamada?: { dia: string; turmaId: string };
  alvoParcial?: { dia: string };
  relatorio?: DestinoRelatorios;
  cadastro?: CadastroGestao;
  configuracao?: DestinoConfiguracoes;
}

const SUBTITULOS_VISOES: Record<DestinoBarraInferior, string> = {
  painel: "Resumo do dia",
  chamada: "Faltas por turma",
  "chamada-parcial": "Presença em parte do dia",
  horarios: "Aulas da semana",
  "gerador-horarios": "Planejar a grade semanal",
  saidas: "Atrasos e liberações",
  relatorios: "Análises da frequência",
  provas: "Presença nas provas",
  alunos: "Consulta por turma",
  gestao: "Cadastros e ajustes",
};

/** Visões do aplicativo; título e ícone são os mesmos da barra inferior. */
export const CATALOGO_VISOES = Object.fromEntries(
  Object.entries(METADADOS_DESTINO_BARRA).map(([visao, { rotulo, icone }]) => [
    visao,
    { titulo: rotulo, subtitulo: SUBTITULOS_VISOES[visao as DestinoBarraInferior], icone },
  ]),
) as Record<DestinoBarraInferior, EntradaCatalogo>;

export const CATALOGO_RELATORIOS: Record<DestinoRelatorios, EntradaCatalogo> = {
  resumo: { titulo: "Resumo", subtitulo: "Visão geral", icone: "monitoring" },
  historico: { titulo: "Histórico", subtitulo: "Chamadas salvas", icone: "history" },
  grade: { titulo: "Grade", subtitulo: "Faltas dia a dia", icone: "table_view" },
  aluno: { titulo: "Por aluno", subtitulo: "Frequência individual", icone: "person" },
  movimentacoes: {
    titulo: "Saídas e Entradas",
    subtitulo: "Relatório do período",
    icone: "swap_horiz",
    acessivel: "Relatório de saídas e entradas",
  },
};

/** Quem só consulta (Secretaria) lê a Grade e o Por aluno; Resumo, Histórico e movimentações ficam fora. */
export const DESTINOS_DA_CONSULTA: readonly DestinoRelatorios[] = ["grade", "aluno"];

export const CATALOGO_BI: EntradaCatalogo = {
  titulo: "FrequenciBI",
  subtitulo: "Painel de indicadores",
  icone: "trending_up",
};

const DETALHES_CADASTROS: Record<CadastroGestao, Omit<EntradaCatalogo, "titulo">> = {
  series: { subtitulo: "Anos de ensino", icone: "school" },
  turmas: { subtitulo: "Turmas por série", icone: "groups" },
  alunos: { subtitulo: "Cadastro por turma", icone: "recent_actors" },
  equipe: { subtitulo: "Contas e papéis", icone: "badge" },
  diretores: { subtitulo: "Diretores de turma", icone: "admin_panel_settings" },
};

export const CATALOGO_CADASTROS = Object.fromEntries(
  Object.entries(DETALHES_CADASTROS).map(([cadastro, detalhes]) => [
    cadastro,
    { titulo: CADASTROS_GESTAO[cadastro as CadastroGestao], ...detalhes },
  ]),
) as Record<CadastroGestao, EntradaCatalogo>;

const DETALHES_CONFIGURACOES: Record<
  DestinoConfiguracoes,
  Pick<EntradaCatalogo, "subtitulo" | "icone">
> = {
  geral: { subtitulo: "Recursos da escola", icone: "tune" },
  frequencia: { subtitulo: "Alertas e benefícios", icone: "how_to_reg" },
  calendario: { subtitulo: "Dias letivos e feriados", icone: "event" },
  cadastros: { subtitulo: "Justificativas e liberações", icone: "list_alt" },
  aulas: { subtitulo: "Grade das turmas", icone: "schedule" },
  almoco: { subtitulo: "Ordem das turmas", icone: "restaurant" },
  provas: { subtitulo: "Provas bimestrais", icone: "quiz" },
  planilhas: { subtitulo: "Integração com Google", icone: "table" },
  diretores: { subtitulo: "Regras de acesso", icone: "shield_person" },
  notificacoes: { subtitulo: "Avisos da escola", icone: "notifications_active" },
  bi: { subtitulo: "Chaves de acesso", icone: "key" },
  dados: { subtitulo: "Cópia de segurança", icone: "database" },
};

/** Seções de Configurações, com a categoria no nome acessível. */
export const CATALOGO_CONFIGURACOES = Object.fromEntries(
  CATEGORIAS_CONFIGURACOES.flatMap<[DestinoConfiguracoes, EntradaCatalogo]>((categoria) => {
    const entrada = (
      { valor, rotulo }: { valor: DestinoConfiguracoes; rotulo: string },
      prefixo: string,
    ): [DestinoConfiguracoes, EntradaCatalogo] => [
      valor,
      { titulo: rotulo, acessivel: `${prefixo}: ${rotulo}`, ...DETALHES_CONFIGURACOES[valor] },
    ];
    return "secoes" in categoria
      ? categoria.secoes.map((secao) => entrada(secao, categoria.rotulo))
      : [entrada(categoria, "Configurações")];
  }),
) as Record<DestinoConfiguracoes, EntradaCatalogo>;

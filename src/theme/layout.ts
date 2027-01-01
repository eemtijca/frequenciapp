// Tokens de layout do sistema de design: breakpoints, larguras, barras,
// menu lateral, barra inferior, tabelas, diálogos, cartões, controles, ícones e listas.
/**
 * Faixas da interface: celular abaixo de 640, tablet a partir de 640 e 768,
 * menu lateral e colunas a partir de 1024 e conteúdo amplo a partir de 1280.
 */
export const BREAKPOINTS = {
  xs: 0,
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
} as const;

export const TOKENS_LAYOUT = {
  breakpoints: BREAKPOINTS,
  largura: {
    /** Configurações e leitura concentrada (5xl). */
    leitura: 1024,
    /** Telas operacionais, Gestão e Relatórios (6xl). */
    gestao: 1152,
    /** Grade, Relatórios largos e FrequenciBI (7xl). */
    excepcional: 1280,
  },
  /** Trilho lateral permanente do desktop. */
  gaveta: 240,
  /** A janela do menu lateral no celular, limitada a 84% da tela. */
  gavetaCelular: 304,
  barra: {
    celular: 56,
    desktop: 64,
    /** Barra inferior: 40 px de destinos, 4 px de folga e a borda superior. */
    inferior: 49,
  },
  navegacao: 48,
  tabela: {
    cabecalho: 40,
    linha: 52,
    /** Padding horizontal da célula; no celular, abaixo de `sm`, cai para `paddingCelular`. */
    padding: 24,
    paddingCelular: 16,
    /** Padding vertical do corpo e do cabeçalho, como nas tabelas da referência. */
    paddingVertical: 16,
    paddingCabecalho: 12,
  },
  dialogo: {
    larguraMaxima: 560,
    padding: 20,
    raio: 24,
  },
  cartao: {
    /** Padding do cartão a partir de `sm`; no celular, `paddingCelular`, como na referência. */
    padding: 24,
    paddingCelular: 16,
    raio: 16,
  },
  /** Botões, campos e seletores (ADR-113): duas alturas, um raio e um anel de foco. */
  controle: {
    medio: 44,
    pequeno: 36,
    /** Pílula em uma linha e caixa arredondada nos campos de várias linhas. */
    raio: 24,
    /** Da borda até o texto do campo, igual em seletor, busca, data e texto. */
    recuo: 20,
    foco: 2,
  },
  icone: 18,
  alvoToque: 48,
  lista: {
    umaLinha: 48,
    duasLinhas: 64,
    tresLinhas: 72,
  },
  espacamentos: [4, 8, 12, 16, 24, 32],
} as const;

/** O que cada tela do celular reserva no fim. Com o menu lateral, a raiz troca este valor. */
export const ESPACO_DA_BARRA_INFERIOR = `var(--barra-inferior, ${TOKENS_LAYOUT.barra.inferior}px)`;

// Folgas em pixels entre blocos, sem alterar a escala interna dos controles.
export const ESPACO_COMPOSICAO = {
  tituloDescricao: "0px",
  aposAbas: "16px",
  textoAcaoEmpilhada: "12px",
} as const;

export const RAIOS = {
  /** Menus, avisos internos, esqueletos e outras caixas que não são controles. */
  caixa: 8,
  dialogo: TOKENS_LAYOUT.dialogo.raio,
  pilula: 9999,
} as const;

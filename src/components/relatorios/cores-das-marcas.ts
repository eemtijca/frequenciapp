// Cores das marcas de falta nos relatórios: F cheia, FJ com fio azul e S com fio vermelho.

export const CORES_DAS_MARCAS = {
  F: { border: "1px solid transparent", bgcolor: "falta.main", color: "falta.contrastText" },
  FJ: { border: "1px solid", borderColor: "justificada.main", color: "justificada.texto" },
  S: { border: "1px solid", borderColor: "falta.main", color: "falta.texto" },
} as const;

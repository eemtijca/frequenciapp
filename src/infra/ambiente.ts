// Validação das variáveis de ambiente. Falha antecipada: a aplicação
// não sobe com configuração incompleta ou inválida.
import { z } from "zod";
import { booleanoDeAmbiente, cookiesSegurosDe } from "@/infra/booleano";
import { configuracaoPushDe } from "@/infra/configuracao-push";
import { TIPOS_TRABALHO } from "@/domain/trabalho";

const ausenteSeVazio = (valor: unknown) => (valor === "" ? undefined : valor);

/** Aceita HTTPS, ou HTTP só em localhost, sem usuário, senha, consulta ou fragmento. */
function urlOpcionalValida(valor: string, caminhoLivre: boolean): boolean {
  try {
    const url = new URL(valor);
    if (url.username || url.password || url.search || url.hash) return false;
    if (!caminhoLivre && url.pathname !== "/" && url.pathname !== "") return false;
    if (url.protocol === "https:") return true;
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return url.protocol === "http:" && local;
  } catch {
    return false;
  }
}

const esquema = z.object({
  DATABASE_URL: z
    .string()
    .min(1)
    .refine(
      (valor) => valor.startsWith("postgresql://") || valor.startsWith("postgres://"),
      "DATABASE_URL deve ser uma connection string PostgreSQL (postgresql://usuario:senha@host:porta/banco).",
    ),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET deve ter pelo menos 32 caracteres."),
  // Tamanho do pool de conexões do runtime. Instâncias serverless usam 1.
  POOL_MAX_CONEXOES: z.preprocess(
    ausenteSeVazio,
    z.coerce
      .number()
      .refine((valor) => Number.isInteger(valor) && valor >= 1 && valor <= 100, {
        message: "POOL_MAX_CONEXOES deve ser um inteiro entre 1 e 100.",
      })
      .default(10),
  ),
  PUSH_VAPID_PUBLIC_KEY: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{87}$/)
      .optional(),
  ),
  PUSH_VAPID_PRIVATE_KEY: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .optional(),
  ),
  PUSH_VAPID_SUBJECT: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .refine((valor) => {
        if (/^mailto:[^\s@]+@[^\s@]+$/.test(valor)) return true;
        try {
          const url = new URL(valor);
          return url.protocol === "https:" && !url.username && !url.password;
        } catch {
          return false;
        }
      }, "Use mailto: ou HTTPS com o contato da administração.")
      .optional(),
  ),
  CRON_SECRET: z.preprocess(ausenteSeVazio, z.string().min(32).optional()),
  // Token da coleta Prometheus. Sem ele, /api/metricas responde 404.
  METRICAS_TOKEN: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .min(32, "METRICAS_TOKEN deve ter pelo menos 32 caracteres.")
      .max(200, "METRICAS_TOKEN deve ter no máximo 200 caracteres.")
      .regex(
        /^[A-Za-z0-9_-]+$/,
        "METRICAS_TOKEN aceita apenas letras, números, hífen e sublinhado.",
      )
      .optional(),
  ),
  // Arquivo dos eventos de acesso da API. Vazio mantém o recurso desligado.
  LOGS_API_ARQUIVO: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .max(300, "LOGS_API_ARQUIVO deve ter no máximo 300 caracteres.")
      .startsWith("/", "LOGS_API_ARQUIVO deve ser um caminho absoluto.")
      .optional(),
  ),
  GOOGLE_CLIENT_ID: z.preprocess(ausenteSeVazio, z.string().optional()),
  GOOGLE_CLIENT_SECRET: z.preprocess(ausenteSeVazio, z.string().optional()),
  GOOGLE_REDIRECT_URI: z.preprocess(ausenteSeVazio, z.url().optional()),
  GOOGLE_PICKER_API_KEY: z.preprocess(ausenteSeVazio, z.string().optional()),
  GOOGLE_PROJECT_NUMBER: z.preprocess(ausenteSeVazio, z.string().regex(/^\d+$/).optional()),
  // Base de feriados. O token fica só no servidor. Sem ele, a sincronização
  // permanece desligada e o restante do aplicativo sobe normalmente.
  FERIADOS_API_URL: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .refine(
        (valor) => urlOpcionalValida(valor, false),
        "FERIADOS_API_URL deve ser HTTPS sem caminho, usuário ou consulta. HTTP só é aceito em localhost.",
      )
      .optional(),
  ),
  // Malha viária da rota da prova. Sem ela, a ordem usa linha reta. Sem chave.
  OSRM_URL: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .refine(
        (valor) => urlOpcionalValida(valor, true),
        "OSRM_URL deve ser HTTPS, sem usuário ou consulta. HTTP só é aceito em localhost.",
      )
      .optional(),
  ),
  // Busca de endereço da origem da rota. Sem ela, o mapa e o GPS continuam. Sem chave.
  NOMINATIM_URL: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .refine(
        (valor) => urlOpcionalValida(valor, true),
        "NOMINATIM_URL deve ser HTTPS, sem usuário ou consulta. HTTP só é aceito em localhost.",
      )
      .optional(),
  ),
  FERIADOS_API_TOKEN: z.preprocess(ausenteSeVazio, z.string().min(1).max(500).optional()),
  FERIADOS_UF: z.preprocess(
    (valor) => {
      if (typeof valor !== "string") return valor;
      const texto = valor.trim().toUpperCase();
      return texto === "" ? undefined : texto;
    },
    z
      .string()
      .regex(/^[A-Z]{2}$/, "FERIADOS_UF deve ter duas letras.")
      .optional(),
  ),
  FERIADOS_IBGE: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .regex(/^\d{7}$/, "FERIADOS_IBGE deve ter 7 dígitos.")
      .optional(),
  ),
  TZ_APP: z
    .string()
    .min(1)
    .default("America/Fortaleza")
    .refine((fuso) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: fuso });
        return true;
      } catch {
        return false;
      }
    }, "TZ_APP deve ser um fuso IANA válido, por exemplo America/Fortaleza."),
  // Fila de processamento. O padrão preserva o caminho simples do PostgreSQL.
  FILA_DRIVER: z.enum(["postgres", "redis"]).default("postgres"),
  FILA_PLANILHA_TRANSPORTE: z.enum(["direto", "bullmq"]).default("direto"),
  FILA_TRABALHOS_HABILITADA: z
    .string()
    .optional()
    .transform((valor) => booleanoDeAmbiente(valor, false)),
  FILA_TIPOS_HABILITADOS: z.preprocess(ausenteSeVazio, z.string().optional()),
  AGENDA_INDICADORES: z.preprocess(
    (valor) =>
      valor === undefined || valor === "" || valor === "true"
        ? true
        : valor === "false"
          ? false
          : valor,
    z.boolean().default(true),
  ),
  REDIS_URL: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .refine(
        (valor) => valor.startsWith("redis://") || valor.startsWith("rediss://"),
        "REDIS_URL deve começar com redis:// ou rediss://.",
      )
      .optional(),
  ),
  BULLMQ_PREFIX: z.preprocess(
    ausenteSeVazio,
    z
      .string()
      .regex(/^\{[A-Za-z0-9._-]+\}$/, "BULLMQ_PREFIX deve usar chaves, por exemplo {frequenciapp}.")
      .default("{frequenciapp}"),
  ),
  WORKER_PORTA: z.preprocess(
    ausenteSeVazio,
    z.coerce.number().int().min(1).max(65535).default(3001),
  ),
  WORKER_CONCORRENCIA: z.preprocess(
    ausenteSeVazio,
    z.coerce.number().int().min(1).max(32).default(2),
  ),
  WORKER_PLANILHA_CONCORRENCIA: z.preprocess(
    ausenteSeVazio,
    z.coerce.number().int().min(1).max(1).default(1),
  ),
  WORKER_TIMEOUT: z.preprocess(
    ausenteSeVazio,
    z.coerce.number().int().min(30).max(900).default(240),
  ),
  WORKER_SHUTDOWN_TIMEOUT: z.preprocess(
    ausenteSeVazio,
    z.coerce.number().int().min(5).max(120).default(30),
  ),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  // Quando verdadeiro, aceita implantação sem TLS: cookie sem Secure, sem
  // HSTS e sem upgrade-insecure-requests no CSP. Padrão falso.
  PERMITIR_HTTP: z
    .string()
    .optional()
    .transform((valor) => booleanoDeAmbiente(valor, false)),
});

const resultado = esquema.safeParse(process.env);

if (!resultado.success) {
  const problemas = resultado.error.issues
    .map((questao) => `  ${questao.path.join(".")}: ${questao.message}`)
    .join("\n");
  console.error(`Variáveis de ambiente inválidas:\n${problemas}`);
  throw new Error("Configuração de ambiente inválida. Verifique o .env contra o .env.example.");
}

const googleConfig = [
  resultado.data.GOOGLE_CLIENT_ID,
  resultado.data.GOOGLE_CLIENT_SECRET,
  resultado.data.GOOGLE_REDIRECT_URI,
  resultado.data.GOOGLE_PICKER_API_KEY,
  resultado.data.GOOGLE_PROJECT_NUMBER,
];
const pushConfig = [resultado.data.PUSH_VAPID_PUBLIC_KEY, resultado.data.PUSH_VAPID_PRIVATE_KEY];
if (pushConfig.some(Boolean) && !pushConfig.every(Boolean)) {
  throw new Error("Configure juntas as duas chaves VAPID das notificações.");
}
if (googleConfig.some(Boolean) && !googleConfig.every(Boolean)) {
  throw new Error("Configure juntas as cinco variáveis Google da integração OAuth.");
}
if (
  resultado.data.GOOGLE_REDIRECT_URI &&
  new URL(resultado.data.GOOGLE_REDIRECT_URI).pathname !== "/api/planilha/google/retorno"
) {
  throw new Error("GOOGLE_REDIRECT_URI deve apontar para /api/planilha/google/retorno.");
}
if (resultado.data.FILA_DRIVER === "redis" && !resultado.data.REDIS_URL) {
  throw new Error("FILA_DRIVER=redis exige REDIS_URL.");
}
if (
  resultado.data.FILA_PLANILHA_TRANSPORTE === "bullmq" &&
  resultado.data.FILA_DRIVER !== "redis"
) {
  throw new Error("FILA_PLANILHA_TRANSPORTE=bullmq exige FILA_DRIVER=redis.");
}
if (resultado.data.FILA_TRABALHOS_HABILITADA && resultado.data.FILA_DRIVER !== "redis") {
  throw new Error("FILA_TRABALHOS_HABILITADA=true exige FILA_DRIVER=redis.");
}
const tiposHabilitados = (resultado.data.FILA_TIPOS_HABILITADOS ?? "")
  .split(",")
  .map((tipo) => tipo.trim())
  .filter(Boolean);
const tiposInvalidos = tiposHabilitados.filter(
  (tipo) => !(TIPOS_TRABALHO as readonly string[]).includes(tipo),
);
if (tiposInvalidos.length > 0) {
  throw new Error(
    `FILA_TIPOS_HABILITADOS contém tipos desconhecidos: ${tiposInvalidos.join(", ")}.`,
  );
}

const ehProducao = resultado.data.NODE_ENV === "production";
// O valor do .env.example é público: em produção, quem o conhece decifra o
// token Google guardado no banco e forja o estado do OAuth.
if (
  ehProducao &&
  resultado.data.AUTH_SECRET === "troque-este-segredo-por-um-aleatorio-de-32-bytes"
) {
  throw new Error(
    "AUTH_SECRET ainda é o valor de exemplo do .env.example. Gere outro com openssl rand -base64 32.",
  );
}
const permitirHttp = resultado.data.PERMITIR_HTTP;
const cookiesSeguros = cookiesSegurosDe(ehProducao, permitirHttp);
// Aviso único na partida: sem TLS o tráfego fica em texto puro e o PWA não
// instala fora de localhost. O modo existe para redes internas confiáveis.
if (ehProducao && permitirHttp) {
  console.warn(
    "PERMITIR_HTTP ativo: o aplicativo aceita HTTP sem TLS. O cookie de sessão não usa Secure, o HSTS não é enviado e o tráfego fica em texto puro. Use apenas em rede confiável.",
  );
}

export const ambiente = {
  databaseUrl: resultado.data.DATABASE_URL,
  authSecret: resultado.data.AUTH_SECRET,
  poolMaxConexoes: resultado.data.POOL_MAX_CONEXOES,
  metricasToken: resultado.data.METRICAS_TOKEN,
  logs: {
    apiArquivo: resultado.data.LOGS_API_ARQUIVO,
  },
  push: {
    ...configuracaoPushDe({
      segredo: resultado.data.AUTH_SECRET,
      publicKey: resultado.data.PUSH_VAPID_PUBLIC_KEY,
      privateKey: resultado.data.PUSH_VAPID_PRIVATE_KEY,
      subject: resultado.data.PUSH_VAPID_SUBJECT,
    }),
    cronSecret: resultado.data.CRON_SECRET,
  },
  google: {
    clientId: resultado.data.GOOGLE_CLIENT_ID,
    clientSecret: resultado.data.GOOGLE_CLIENT_SECRET,
    redirectUri: resultado.data.GOOGLE_REDIRECT_URI,
    pickerApiKey: resultado.data.GOOGLE_PICKER_API_KEY,
    projectNumber: resultado.data.GOOGLE_PROJECT_NUMBER,
  },
  feriados: {
    url: resultado.data.FERIADOS_API_URL ?? "https://feriadosapi.com",
    token: resultado.data.FERIADOS_API_TOKEN,
    uf: resultado.data.FERIADOS_UF,
    ibge: resultado.data.FERIADOS_IBGE,
  },
  osrmUrl: resultado.data.OSRM_URL ?? null,
  nominatimUrl: resultado.data.NOMINATIM_URL ?? null,
  fila: {
    driver: resultado.data.FILA_DRIVER,
    planilhaTransporte: resultado.data.FILA_PLANILHA_TRANSPORTE,
    trabalhosHabilitada: resultado.data.FILA_TRABALHOS_HABILITADA,
    tiposHabilitados,
    redisUrl: resultado.data.REDIS_URL,
    prefixo: resultado.data.BULLMQ_PREFIX,
    workerPorta: resultado.data.WORKER_PORTA,
    workerConcorrencia: resultado.data.WORKER_CONCORRENCIA,
    workerPlanilhaConcorrencia: resultado.data.WORKER_PLANILHA_CONCORRENCIA,
    workerTimeout: resultado.data.WORKER_TIMEOUT,
    workerShutdownTimeout: resultado.data.WORKER_SHUTDOWN_TIMEOUT,
  },
  agenda: {
    indicadores: resultado.data.AGENDA_INDICADORES,
  },
  fuso: resultado.data.TZ_APP,
  ehProducao,
  permitirHttp,
  cookiesSeguros,
};

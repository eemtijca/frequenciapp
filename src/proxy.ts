// Proxy da aplicação (middleware do Next 16): bloqueio de mutações
// cross-site (CSRF) e cabeçalhos de segurança com CSP por nonce.
// Não autentica. /, /bi, /privacidade e /politica-de-privacidade respondem
// sem sessão; a sessão é exigida na página inicial autenticada e nas rotas de API.

import { NextResponse, type NextRequest } from "next/server";
import { criarPoliticaDeSeguranca } from "@/infra/csp";
import { normalizarIdRequisicao } from "@/infra/id-requisicao";
import { metodoDeMetrica, rotaDeMetrica } from "@/infra/metricas-rota";

function hostProprio(req: NextRequest): string {
  const hostPublico =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ??
    req.headers.get("host")?.trim() ??
    new URL(req.url).host;
  return hostPublico.toLowerCase();
}

/** Requisição chegou por HTTPS (direto ou atrás de proxy que informa o protocolo). */
function pedidoHttps(req: NextRequest): boolean {
  const encaminhado = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (encaminhado) return encaminhado === "https";
  return new URL(req.url).protocol === "https:";
}

/** Nega mutação cross-site (CSRF). GET/HEAD/OPTIONS passam. */
function negarCsrf(req: NextRequest): boolean {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return false;
  const sitio = req.headers.get("sec-fetch-site");
  if (sitio === "same-origin" || sitio === "none") return false;
  if (sitio === "cross-site" || sitio === "same-site") return true;
  const origem = req.headers.get("origin") ?? req.headers.get("referer") ?? "";
  if (!origem) return false;
  try {
    return new URL(origem).host.toLowerCase() !== hostProprio(req);
  } catch {
    return true;
  }
}

export function proxy(request: NextRequest) {
  // A borda gera o ID e sobrescreve o valor do cliente. O formato é validado
  // novamente para que um cabeçalho forjado não chegue ao contexto da rota.
  const requestId = normalizarIdRequisicao(request.headers.get("x-request-id"));
  if (negarCsrf(request)) {
    if (request.nextUrl.pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: "Origem não confiável." },
        {
          status: 403,
          headers: { "Cache-Control": "no-store", "X-Request-ID": requestId },
        },
      );
    }
    return new NextResponse("Origem não confiável.", {
      status: 403,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Request-ID": requestId,
      },
    });
  }

  // Nonce por requisição libera apenas os scripts marcados pelo layout.
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const ehDev = process.env.NODE_ENV === "development";
  // Sem TLS, forçar upgrade para HTTPS quebraria os recursos da própria página.
  const exigirHttps = !ehDev && pedidoHttps(request);

  // A política é montada por URL: a documentação interativa precisa de
  // `unsafe-eval` na validação do "Try it out" e o restante da aplicação não.
  const csp = criarPoliticaDeSeguranca({
    nonce,
    desenvolvimento: ehDev,
    exigirHttps,
    caminho: request.nextUrl.pathname,
  });

  const cabecalhosRequisicao = new Headers(request.headers);
  cabecalhosRequisicao.set("x-nonce", nonce);
  // A rota normalizada e o método alimentam as métricas HTTP em executarRota.
  // O set sobrescreve qualquer valor enviado pelo cliente.
  cabecalhosRequisicao.set("x-frequenciapp-rota", rotaDeMetrica(request.nextUrl.pathname));
  cabecalhosRequisicao.set("x-frequenciapp-metodo", metodoDeMetrica(request.method));
  cabecalhosRequisicao.set("x-request-id", requestId);
  // O Next extrai o nonce do CSP da requisição para os próprios scripts.
  cabecalhosRequisicao.set("Content-Security-Policy", csp);

  const resposta = NextResponse.next({ request: { headers: cabecalhosRequisicao } });
  resposta.headers.set("Content-Security-Policy", csp);
  resposta.headers.set("X-Request-ID", requestId);
  return resposta;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|webmanifest)$).*)",
  ],
};

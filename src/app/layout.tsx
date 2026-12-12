// Layout raiz com a tipografia do sistema de design, o tema Material UI e os avisos compartilhados.
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Instrument_Sans, Red_Hat_Mono, Wix_Madefor_Display } from "next/font/google";
import "material-symbols/outlined.css";
import "react-toastify/dist/ReactToastify.css";
import "@/components/ui/mui/avisos.css";
import InitColorSchemeScript from "@mui/material/InitColorSchemeScript";
import { ProvedorTransicaoSessao } from "@/components/entrada/transicao-sessao";
import { ProvedorAvisos } from "@/components/ui/mui/avisos";
import { CORES_NAVEGADOR } from "@/theme/paleta";
import { iniciarAnimacoes } from "@/theme/preferencia-animacoes";
import { ProvedorTema } from "@/theme/provedor-tema";

const fonteInterface = Instrument_Sans({
  variable: "--font-instrument",
  subsets: ["latin"],
  display: "swap",
  weight: ["400", "500", "600", "700"],
});

const fonteDisplay = Wix_Madefor_Display({
  variable: "--font-wix",
  subsets: ["latin"],
  display: "swap",
  weight: ["600", "700"],
});

const fonteNumeros = Red_Hat_Mono({
  variable: "--font-red-hat-mono",
  subsets: ["latin"],
  display: "swap",
  weight: ["500"],
});

export const metadata: Metadata = {
  title: {
    default: "FrequenciApp",
    template: "%s | FrequenciApp",
  },
  description:
    "Chamada diária, saídas antecipadas e indicadores da escola para a direção e a coordenação.",
  applicationName: "FrequenciApp",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "FrequenciApp",
  },
  formatDetection: {
    telephone: false,
  },
  alternates: {
    types: { "text/markdown": "/llms.txt" },
  },
  // Fora do índice de busca, mas com os links da página seguidos: a raiz
  // anônima aponta o índice para agentes de IA.
  robots: { index: false, follow: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: CORES_NAVEGADOR.claro },
    { media: "(prefers-color-scheme: dark)", color: CORES_NAVEGADOR.escuro },
  ],
};

export default async function LayoutRaiz({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // O nonce da CSP libera o script de tema; sem ele o tema escuro pisca.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <body
        className={`${fonteInterface.variable} ${fonteDisplay.variable} ${fonteNumeros.variable}`}
      >
        <InitColorSchemeScript
          attribute="data-mui-color-scheme"
          defaultMode="system"
          modeStorageKey="theme"
          nonce={nonce}
        />
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: iniciarAnimacoes }} />
        <ProvedorTema nonce={nonce}>
          <ProvedorTransicaoSessao>{children}</ProvedorTransicaoSessao>
          <ProvedorAvisos />
        </ProvedorTema>
      </body>
    </html>
  );
}

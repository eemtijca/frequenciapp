// Confere as pontes de loopback aceitas no modelo do proxy do host.
import { describe, expect, it } from "vitest";

// @ts-expect-error: o validador é JavaScript sem declaração de tipos e fica fora do tsconfig.
import { validarModeloProxy } from "../../../scripts/servidor/proxy-compose.mjs";

const PORTA_PROXY = 18080;
const PROXY = { modo: "sistema", porta: PORTA_PROXY };
const MENSAGEM_PONTE = /Apenas os painéis do Prometheus e do Grafana/;

function porta(
  host: string | undefined,
  publicada: string,
  destino: number,
  protocolo = "tcp",
): Record<string, unknown> {
  return {
    ...(host === undefined ? {} : { host_ip: host }),
    published: publicada,
    target: destino,
    protocol: protocolo,
  };
}

function loopback(publicada: string, destino: number, protocolo = "tcp"): Record<string, unknown> {
  return porta("127.0.0.1", publicada, destino, protocolo);
}

function modelo(servicos: Record<string, unknown> = {}) {
  return {
    services: {
      app: {
        ports: [loopback(String(PORTA_PROXY), 3000)],
      },
      db: {},
      ...servicos,
    },
  };
}

describe("validarModeloProxy no modo sistema", () => {
  it("aceita as pontes do Prometheus e do Grafana apenas em loopback", () => {
    expect(() =>
      validarModeloProxy(
        modelo({
          "prometheus-ui": { ports: [loopback("9090", 9090)] },
          "grafana-ui": { ports: [loopback("3001", 3000)] },
        }),
        PROXY,
      ),
    ).not.toThrow();

    expect(() =>
      validarModeloProxy(
        modelo({
          "grafana-ui": { ports: [loopback("3901", 3000)] },
        }),
        PROXY,
      ),
    ).not.toThrow();
  });

  it("recusa a ponte do Grafana fora do loopback ou com porta igual à do proxy", () => {
    const casos: Array<[string, Array<Record<string, unknown>>]> = [
      ["host público", [porta("0.0.0.0", "3001", 3000)]],
      ["sem host_ip", [porta(undefined, "3001", 3000)]],
      ["host IPv6", [porta("::1", "3001", 3000)]],
      ["mesma porta do proxy", [loopback(String(PORTA_PROXY), 3000)]],
    ];
    for (const [nome, portas] of casos) {
      expect(
        () => validarModeloProxy(modelo({ "grafana-ui": { ports: portas } }), PROXY),
        nome,
      ).toThrow(MENSAGEM_PONTE);
    }
  });

  it("recusa a ponte do Grafana com mais de uma porta ou destino diferente", () => {
    expect(() =>
      validarModeloProxy(
        modelo({
          "grafana-ui": {
            ports: [loopback("3001", 3000), loopback("3002", 3000)],
          },
        }),
        PROXY,
      ),
    ).toThrow(MENSAGEM_PONTE);

    for (const destino of [3001, 3100, 9090]) {
      expect(() =>
        validarModeloProxy(modelo({ "grafana-ui": { ports: [loopback("3001", destino)] } }), PROXY),
      ).toThrow(MENSAGEM_PONTE);
    }
  });

  it("recusa protocolo e porta publicada inválidos na ponte do Grafana", () => {
    for (const publicado of ["0", "65536", "abc", "03001"]) {
      expect(() =>
        validarModeloProxy(modelo({ "grafana-ui": { ports: [loopback(publicado, 3000)] } }), PROXY),
      ).toThrow(MENSAGEM_PONTE);
    }
    expect(() =>
      validarModeloProxy(
        modelo({ "grafana-ui": { ports: [loopback("3001", 3000, "udp")] } }),
        PROXY,
      ),
    ).toThrow(MENSAGEM_PONTE);
  });

  it("preserva as regras do Prometheus", () => {
    for (const portas of [
      [porta("0.0.0.0", "9090", 9090)],
      [loopback(String(PORTA_PROXY), 9090)],
      [loopback("9090", 3000)],
      [loopback("9090", 9090, "udp")],
      [loopback("9090", 9090), loopback("9091", 9090)],
    ]) {
      expect(() =>
        validarModeloProxy(modelo({ "prometheus-ui": { ports: portas } }), PROXY),
      ).toThrow(MENSAGEM_PONTE);
    }
  });

  it("recusa qualquer outro serviço com portas, inclusive em loopback", () => {
    for (const nome of ["grafana", "outro", "loki", "constructor"]) {
      expect(
        () => validarModeloProxy(modelo({ [nome]: { ports: [loopback("3002", 3000)] } }), PROXY),
        nome,
      ).toThrow(MENSAGEM_PONTE);
    }
  });
});

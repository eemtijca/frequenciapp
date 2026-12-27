// Guarda o contrato da stack opcional de logs correlacionados e suas bordas.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RAIZ = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const ler = (arquivo: string) => readFile(path.join(RAIZ, arquivo), "utf8");

describe("stack opcional de logs correlacionados", () => {
  it("mantém os serviços do perfil logs fora do padrão e sem portas públicas", async () => {
    const compose = await ler("compose.logs.yml");
    const base = await ler("compose.yml");

    expect(base).not.toContain("compose.logs");
    expect(base).not.toContain("grafana");
    expect(compose).toContain('profiles: ["logs"]');
    expect(compose).toContain('"127.0.0.1:${GRAFANA_PORTA:-3001}:3000"');
    expect(compose.match(/ports:/g)).toHaveLength(1);
    expect(compose).toContain('      - "127.0.0.1:${GRAFANA_PORTA:-3001}:3000"');
    expect(compose).toContain("logs_interna:\n    internal: true");
    expect(compose).toContain("logs_ingestao:\n    internal: true");
    expect(compose).not.toContain("ipam:");
    expect(compose).not.toContain("ipv4_address:");
    expect(compose).not.toContain("/var/run/docker.sock");
    expect(compose).not.toContain("loki.source.docker");
    expect(compose).toMatch(/grafana\/loki:[\d.]+@sha256:[a-f0-9]{64}/);
    expect(compose).toMatch(/grafana\/alloy:v[\d.]+@sha256:[a-f0-9]{64}/);
    expect(compose).toMatch(/grafana\/grafana:[\d.]+@sha256:[a-f0-9]{64}/);
  });

  it("desliga anonimato, cadastro e telemetria do Grafana", async () => {
    const compose = await ler("compose.logs.yml");
    for (const trecho of [
      'GF_AUTH_ANONYMOUS_ENABLED: "false"',
      'GF_USERS_ALLOW_SIGN_UP: "false"',
      'GF_ANALYTICS_REPORTING_ENABLED: "false"',
      'GF_ANALYTICS_CHECK_FOR_UPDATES: "false"',
      'GF_PLUGINS_PREINSTALL_DISABLED: "true"',
      "GF_SECURITY_ADMIN_PASSWORD__FILE: /run/secrets/grafana_admin_password",
      "GF_SECURITY_SECRET_KEY__FILE: /run/secrets/grafana_secret_key",
    ]) {
      expect(compose, trecho).toContain(trecho);
    }

    const fonte = await ler("infra/observabilidade/logs/grafana/provisioning/datasources/loki.yml");
    expect(fonte).toContain("uid: frequenciapp-logs");
    expect(fonte).toContain("type: loki");
    expect(fonte).toContain("url: http://loki:3100");
    expect(fonte).toContain("editable: false");
  });

  it("configura retenção, compactor e limites do Loki", async () => {
    const loki = await ler("infra/observabilidade/logs/loki/loki.yml");

    expect(loki).toContain("auth_enabled: false");
    expect(loki).toContain("store: tsdb");
    expect(loki).toContain("object_store: filesystem");
    expect(loki).toContain("schema: v13");
    expect(loki).toContain("retention_enabled: true");
    expect(loki).toContain("delete_request_store: filesystem");
    expect(loki).toContain("retention_period: ${LOKI_RETENCAO:-168h}");
    expect(loki).toContain("max_query_lookback: ${LOKI_RETENCAO:-168h}");
    expect(loki).toContain("ingestion_rate_mb:");
    expect(loki).toContain("discover_service_name: []");
  });

  it("faz o Alloy ler somente fontes autorizadas e reconstruir o evento mínimo", async () => {
    const alloy = await ler("infra/observabilidade/logs/alloy/config.alloy");

    expect(alloy).toContain("loki.source.file");
    expect(alloy).toContain("loki.source.syslog");
    expect(alloy).toContain('syslog_format = "rfc3164"');
    expect(alloy).not.toContain("loki.source.docker");
    expect(alloy).toContain("stage.label_keep");
    expect(alloy).toContain('values = ["servico", "origem"]');
    expect(alloy).toContain("drop_malformed = true");
    expect(alloy).toContain("evento_invalido");
    expect(alloy).toContain("stage.output");
    expect(alloy).toContain("loki.write");
    expect(alloy).not.toContain("structured_metadata");
  });

  it("normaliza e minimiza os eventos do Caddy antes do arquivo", async () => {
    const snippet = await ler("infra/observabilidade/logs/caddy/log-api.caddy");
    const caddyfile = await ler("infra/observabilidade/logs/Caddyfile");

    expect(snippet).toContain("request_header @api_log X-Request-ID {http.request.uuid}");
    expect(snippet).toContain("header @api_log X-Request-ID {http.request.uuid}");
    expect(snippet).toContain("log_append @api_log request_id {http.request.uuid}");
    expect(snippet).toContain("log_append @api_log rota {rota_api_log}");
    expect(snippet).toContain("request delete");
    expect(snippet).toContain("resp_headers delete");
    expect(snippet).toContain("roll_size");
    expect(snippet).toContain("roll_keep");
    expect(snippet).toContain("roll_uncompressed");
    expect(snippet).not.toContain("request>uri");
    expect(caddyfile).toContain("import /etc/caddy/rotas.caddy");
    expect(caddyfile).toContain("import acesso_api_log");
  });

  it("envia eventos mínimos do Nginx por syslog interno", async () => {
    const nginx = await ler("infra/observabilidade/logs/nginx/logs-api.conf");
    const https = await ler("infra/servidor/nginx/frequenciapp-https-logs.conf");
    const entrypoint = await ler("infra/servidor/nginx/docker-entrypoint.d/50-frequenciapp.sh");

    expect(nginx).toContain("map $request_method $metodo_api_log");
    expect(nginx).toContain("map $uri $registrar_api_log");
    expect(nginx).toContain("include /etc/nginx/rotas.nginx");
    expect(nginx).toContain("syslog:server=${LOGS_ALLOY_IP}:5514");
    expect(nginx).not.toContain("syslog:server=alloy:5514");
    expect(nginx).toContain("request_id");
    expect(nginx).toContain("rota_api_log");
    expect(nginx).not.toContain("$request_uri");
    expect(nginx).not.toContain("$args");
    expect(nginx).not.toContain("$http_cookie");
    expect(nginx).not.toContain("$remote_addr");
    expect(https).toContain("proxy_set_header X-Request-ID $request_id;");
    expect(https).toContain("proxy_hide_header X-Request-ID;");
    expect(entrypoint).toContain("LOGS_API_HABILITADOS");
    expect(entrypoint).toContain('sufixo="-logs"');
  });

  it("ativa somente o proxy correspondente e mantém os volumes declarados", async () => {
    for (const arquivo of [
      "compose.logs-caddy.yml",
      "compose.logs-nginx.yml",
      "compose.logs-proxy-host.yml",
    ]) {
      const conteudo = await ler(arquivo);
      expect(conteudo, arquivo).toContain("LOGS_API_ARQUIVO");
      expect(conteudo, arquivo).toContain("logs_app");
      expect(conteudo, arquivo).not.toContain(
        "source: logs_app\n        target: /var/log/frequenciapp/api\n        volume:\n          nocopy: true",
      );
    }

    const dockerfile = await ler("Dockerfile");
    const criacao = dockerfile.indexOf(
      "install -d -o node -g node -m 0755 /var/log/frequenciapp/api",
    );
    const trocaUsuario = dockerfile.indexOf("\nUSER node\n");
    expect(criacao).toBeGreaterThan(-1);
    expect(trocaUsuario).toBeGreaterThan(criacao);
    expect(dockerfile).toContain("test -w /var/log/frequenciapp/api");

    const caddy = await ler("compose.logs-caddy.yml");
    expect(caddy).toContain("logs_caddy");
    expect(caddy).toContain("infra/observabilidade/logs/Caddyfile");

    const nginx = await ler("compose.logs-nginx.yml");
    expect(nginx).toContain("logs_ingestao");
    expect(nginx).toContain("${LOGS_INGESTAO_SUBREDE:-10.240.0.0/24}");
    expect(nginx).toContain("ipv4_address: ${LOGS_ALLOY_IP:-10.240.0.2}");
    expect(nginx).toContain("ipv4_address: ${LOGS_NGINX_IP:-10.240.0.3}");
    expect(nginx).toContain("LOGS_ALLOY_IP: ${LOGS_ALLOY_IP:-10.240.0.2}");
    expect(nginx).toContain("/etc/nginx/templates/00-logs-api.conf.template");
    expect(nginx).toContain("rotas.nginx");

    const externo = await ler("compose.logs-proxy-host.yml");
    expect(externo).toContain("LOGS_PROXY_EXTERNO_DIR");
    expect(externo).toContain("/logs/externos");
  });
});

# Ensaios do servidor

Os ensaios de `tests/servidor/` exercitam as rotinas de auto-hospedagem, os proxies, as planilhas, o mapa e a geografia sem tocar em uma instalação real. Eles usam Git, Docker, PostgreSQL 17, GPG e rclone em diretórios e projetos descartáveis, com dados sintéticos.

## Comandos

```bash
node --test tests/servidor/rollback-fila.test.mjs
node --test tests/servidor/ambiente-seguro.test.mjs tests/servidor/configuracao-segura.test.mjs tests/servidor/contexto-docker.test.mjs tests/servidor/migrar-incompleta.test.mjs
bash tests/servidor/rollback-fila.sh
bash tests/servidor/concorrencia.sh
bash tests/servidor/locks-operador.sh
bash tests/servidor/nginx-acme.sh
bash tests/servidor/privilegios-preview.sh
bash tests/servidor/backup-planilhas-imagem.sh
node tests/servidor/logs-correlacionados.mjs
bash tests/servidor/executar.sh
```

`rollback-fila.test.mjs` usa dublês de Docker e Compose, sem serviços reais. Os testes Node de ambiente, configuração e migrador sintético não precisam de daemon Docker. Os demais ensaios exigem Docker e são executados no fluxo `Servidor` do GitHub Actions, junto com a validação do chart em `tests/kubernetes/validar.sh`.

Os ensaios do instalador e do cron real ficam em `tests/instalador/` e `tests/servidor/manutencao/` e rodam nos workflows `instalador.yml` e `manutencao.yml`.

## Contrato dos dublês

- O dublê de Docker registra cada chamada em `DOCKER_LOG` e simula `config`, `build`, `pull`, `ps` e `up`.
- Nenhum ensaio usa dados de alunos, credenciais de produção, chaves reais ou o banco da escola.

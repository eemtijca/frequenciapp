---
name: frequenciapp-manutencao
description: Orienta a manutenção operacional do FrequenciApp pela CLI frequenciapp-manutencao-lab em Linux. Usar para situação, backup, restauração, diagnóstico e quando o pedido mencionar VPS, manutenção, backup, restauração ou CLI. Começar por situacao --json e nunca usar Docker, psql, pg_dump ou rclone diretamente.
compatibility: Requer Linux com a CLI frequenciapp-manutencao-lab instalada, perfil de manutenção protegido e ferramentas do host.
metadata:
  versao: "1"
  cli-minima: "0.1.0-dev"
---

# Manutenção do FrequenciApp

Esta skill orienta decisões e uso da CLI. Ela não concede privilégio. As guardas
da CLI e as permissões do sistema operacional continuam valendo mesmo sem a
skill ou com instruções alteradas.

## Primeiro passo

Executar sempre:

```bash
frequenciapp-manutencao-lab situacao --json
```

Interpretar o resultado antes de qualquer ação. Distinguir:

- inventário conhecido de inventário desconhecido;
- ausência de backup confirmado de falha de leitura;
- conjunto pendente ou incerto de conjunto confirmado;
- trava livre de autorização para escrever.

A observação da trava não autoriza mutação.

## Regras de segurança

- Leitura primeiro, preparo depois, execução somente com autorização.
- Não usar `docker`, `psql`, `pg_dump`, `pg_restore` ou `rclone` diretamente.
- Não usar `frequenciapp-manutencao` para mutação; a escrita fica em `frequenciapp-manutencao-lab`.
- Não usar `--forcar`, `--latest` ou qualquer atalho fora do contrato da CLI.
- Não criar, sugerir ou aceitar arquivo de aprovação. Pedir decisão humana.
- Não passar segredo, token, chave ou URL de banco em argumento.
- Não restaurar produção.
- Não apagar backups.
- O caminho Vercel está retirado; não reative workflows ou credenciais daquele caminho.
- Não confundir o app Node com a manutenção Go.

## Quando parar

Parar e informar o motivo em:

- `aprovacao_necessaria`;
- `trava_ocupada`;
- `estado_incerto`;
- `inventario_desconhecido`;
- `pendencia_aberta`;
- `conjunto_divergente`;
- `destino_nao_autorizado`;
- mensagem de perfil não autorizado;
- qualquer resultado `4`, `5` ou `7`.

Em `4` ou `7`, não repetir a operação sem conciliação.

## Mapa de comandos

- `situacao --json`: leitura do estado conhecido.
- `backup criar --simular --json`: plano sem efeito.
- `backup criar --json`: backup manual confirmado; somente em perfil admitido.
- `backup listar --json`: inventário de conjuntos, inclusive pendentes e incertos.
- `backup verificar --conjunto ID --remoto --json`: integridade sem restaurar.
- `backup conciliar --tentativa ID --decisao recusar --json`: encerra uma pendência sem promover o conjunto.
- `restaurar --conjunto ID --origem local|remoto --destino PERFIL --confirmar --json`:
  restauração de laboratório.
- `versao --json`: versão e revisão do motor.

Consultar a ajuda e o contrato antes de usar uma opção nova:

```bash
frequenciapp-manutencao-lab --ajuda
```

Detalhes em [references/comandos.md](references/comandos.md).

## Diagnóstico inicial

1. Executar `situacao --json`.
2. Se o inventário for desconhecido, conferir perfil e estado; não inferir vazio.
3. Se houver pendência, ler operação, conjunto e destino; não iniciar mutação concorrente no mesmo escopo. Pedir decisão humana antes de `backup conciliar`.
4. Se o pedido for backup, usar a skill `frequenciapp-backup-restauracao`.
5. Se o pedido for atualização, parar: o atualizador ainda não faz parte deste
   recorte.
6. Registrar o resultado e a decisão.

## Gotchas

- `status` legado lê retrato exportado; `situacao` lê a instalação.
- `backup listar` não autoriza restauração.
- `--simular` não cria estado, trava ou conjunto.
- `--json` não interage com terminal.
- O manifesto remoto pode estar ausente mesmo com a cópia local confirmada.
- A idade do ponto recuperável usa o início da captura, não o fim do upload.
- Uma pendência de backup bloqueia nova cópia até `backup conciliar`; uma pendência de restauração bloqueia novo efeito no mesmo destino até a conciliação explícita.

## Limite

Este recorte não agenda, não instala, não atualiza, não retém, não promove o
motor e não executa Dropbox real. Pedidos fora dele devem ser encaminhados ao
plano do PR correspondente.

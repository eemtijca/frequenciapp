---
name: frequenciapp-manutencao
description: Suspensa até a publicação da CLI frequenciapp-manutencao. A CLI frequenciapp-manutencao-lab e o módulo Go antigo saíram do repositório; reconhecer a indisponibilidade e não inventar comandos nem outro executor.
compatibility: Indisponível nesta revisão. A CLI nova será definida nas etapas seguintes da manutenção mínima.
metadata:
  versao: "2"
  estado: "suspensa"
---

# Manutenção do FrequenciApp (suspensa)

Esta skill está suspensa. A CLI `frequenciapp-manutencao-lab` e o módulo Go
antigo de manutenção foram removidos do repositório, e a nova CLI
`frequenciapp-manutencao` ainda não foi publicada.

## Regra para o agente

- Reconhecer que não há CLI de manutenção disponível nesta revisão.
- Não executar `frequenciapp-manutencao-lab`, não inventar comandos de
  `frequenciapp-manutencao` e não tentar outro executor, script ou mudança de
  formato de backup como substituto.
- Se o pedido depender de operação de manutenção, informar a indisponibilidade
  e aguardar a publicação da nova CLI e a reescrita desta skill.
- Não mutar a instalação por conta própria e não contornar as guardas com
  `docker`, `psql`, `pg_dump`, `pg_restore`, `rclone` ou edição direta de estado.
- A skill não concede privilégio.

Detalhes da futura interface em [references/comandos.md](references/comandos.md).

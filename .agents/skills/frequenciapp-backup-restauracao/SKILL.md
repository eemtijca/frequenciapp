---
name: frequenciapp-backup-restauracao
description: Suspensa até a publicação da CLI frequenciapp-manutencao. A CLI frequenciapp-manutencao-lab e o módulo Go antigo saíram do repositório; reconhecer a indisponibilidade e não inventar comandos nem outro executor.
compatibility: Indisponível nesta revisão. A CLI nova será definida nas etapas seguintes da manutenção mínima.
metadata:
  versao: "2"
  estado: "suspensa"
---

# Backup e restauração (suspensa)

Esta skill está suspensa. A CLI `frequenciapp-manutencao-lab` e o módulo Go
antigo de manutenção foram removidos do repositório, e a nova CLI
`frequenciapp-manutencao` ainda não foi publicada.

## Regra para o agente

- Reconhecer que não há CLI de backup e restauração disponível nesta revisão.
- Não executar `frequenciapp-manutencao-lab`, não inventar comandos de
  `frequenciapp-manutencao` e não tentar outro executor, script ou mudança de
  formato de backup como substituto.
- Não selecionar o último backup, não restaurar produção e não executar backup,
  verificação ou restauração por caminho alternativo.
- Se o pedido depender dessas operações, informar a indisponibilidade e aguardar
  a publicação da nova CLI e a reescrita desta skill.
- Não contornar as guardas com `docker`, `psql`, `pg_dump`, `pg_restore` ou
  `rclone`.
- A skill não concede privilégio.

Detalhes da futura interface em [../frequenciapp-manutencao/references/comandos.md](../frequenciapp-manutencao/references/comandos.md).

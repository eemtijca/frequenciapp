# ADR-098: retirada do caminho Vercel

## Estado

Aceita em 2026-12-07. Substitui a ADR-075.

## Contexto

A ADR-075 manteve a Vercel como caminho de produção, com um workflow próprio de migração e publicação. A produção da escola passou a ficar no VPS, e a coexistência de dois destinos criava dois bancos, duas agendas e duas origens de dados para o mesmo domínio. O estado `disabled_manually` no GitHub não remove o caminho versionado nem reduz a superfície de credenciais.

## Decisão

- A VPS é o único destino de produção.
- Os workflows de implantação e migração Vercel, o orquestrador, o `vercel.json` e os testes exclusivos desse caminho saem do repositório.
- O disparo de deployment de preview a partir do preparo de schema também sai; o schema descartável e a validação de propostas permanecem.
- A publicação de imagens, os checks obrigatórios, os ensaios com PostgreSQL descartável e as agendas externas opcionais permanecem.
- Nenhum fallback de agenda aponta para um domínio Vercel. A URL da instalação precisa ser configurada explicitamente.
- Integrações, webhooks, credenciais e projetos externos da Vercel são inventariados e revogados em ação administrativa separada.
- O histórico da ADR-075 e das entradas anteriores do CHANGELOG é preservado.

## Alternativas

- Manter a Vercel desligada por variável: reduz o custo imediato, mas conserva workflows, credenciais e caminhos de migração que podem ser reativados por engano.
- Remover apenas o workflow de produção e manter o preview: preserva a integração de Git e o disparo de deployments, contrariando a decisão de destino único.
- Trocar o fallback de agenda pelo endereço da VPS no mesmo PR: arrisca disparos duplicados e mistura a retirada com a configuração da instalação.

## Consequências

- Um push ou release não publica nem migra produção pela Vercel.
- A atualização da produção segue a via assistida da auto-hospedagem.
- A retirada de credenciais externas continua pendente e precisa de inventário próprio.
- O repositório deixa de instalar a CLI da Vercel e de manter o script de build da plataforma.

## Referências

- [ADR-075](075-vercel-continuo-e-auto-hospedagem-com-backup.md)
- [Auto-hospedagem](../auto-hospedagem.md)
- [Deploy](../deploy.md)

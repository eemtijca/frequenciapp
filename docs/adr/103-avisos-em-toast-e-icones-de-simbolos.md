# ADR-103: avisos em toast e ícones de símbolos

## Estado

Aceita em 2026-12-11.

## Contexto

Os avisos globais usavam Snackbar e Alert do Material UI, com aparência divergente do restante do sistema de design. Os ícones da interface vinham de `@mui/icons-material`, um segundo conjunto visual ao lado dos desenhos usados nas demais superfícies. O novo sistema de design define ícones de símbolos com eixo de preenchimento para o estado ativo da navegação, superfícies tonais e pares de status próprios.

## Decisão

- Os avisos passam a usar React-Toastify, mantendo a API de `src/lib/avisos.ts`, a fila curta de três avisos, as durações por severidade, o escopo por sessão e a ação de repetir. O conteúdo do toast usa selo tonal, título, descrição e ação nos tokens do tema; o alerta embutido de tela continua em Alert do Material UI.
- Os ícones da interface passam a usar o pacote `material-symbols`, somente o estilo outlined, importado pelo componente `Simbolo` e servido localmente. O componente `Simbolo` concentra nome, tamanho, preenchimento e peso da fonte variável, com `aria-hidden` por padrão.
- `@mui/icons-material` sai do `package.json` e de todos os imports próprios. Ícones internos de componentes do Material UI (seta de seleção, limpar e popup do Autocomplete, setas de calendário e ícone padrão de alerta) são substituídos por adaptadores de `Simbolo` nos slots do tema.
- A fonte completa é o padrão. Se o spike de performance reprovar o peso na primeira carga, o pacote de peso fixo `@material-symbols/font-400` pode substituí-la sem redesenho, com registro no pull request.
- Os avisos e os ícones seguem o mesmo tema claro/escuro, respeitam movimento reduzido e não roubam o foco; erros são anunciados de forma assertiva e sucessos e informações de forma cortês.

## Alternativas

- Manter Snackbar e Alert e só repintar: preserva a aparência anterior dos avisos, divergente do sistema, e não resolve a fila visual.
- Manter os ícones do Material UI e aproximá-los por cor e tamanho: perde o eixo de preenchimento do item ativo e mantém duas famílias de desenho na mesma interface.
- Carregar a fonte de símbolos por CDN: quebra o uso offline do PWA e o auto-hospedado exigido pela CSP.
- Trocar todos os ícones por SVG local: exigiria gerar e manter centenas de arquivos e um pipeline novo de build, sem ganho sobre a fonte variável.

## Consequências

- No celular, os toasts ficam acima da barra inferior. Com o rodapé de rascunho de Configurações visível, ficam no topo para não cobrir as ações das listas; em diálogos abertos, ficam acima do rodapé do diálogo.
- O `pnpm-lock.yaml` deixa de conter `@mui/icons-material`; qualquer resíduo futuro precisa ser apenas transitivo dos componentes do Material UI e documentado.
- A primeira carga baixa uma fonte de ícones maior, cacheada pelo service worker depois do primeiro uso; o peso é conferido no relatório de build.
- A atualização da fonte de símbolos acompanha as atualizações do pacote, e as capturas do README guardam o resultado visual.

## Referências

- [Design system](../design-system.md)
- [Interface](../interface.md)
- [ADR-081](081-material-ui-e-tema-dos-templates.md)

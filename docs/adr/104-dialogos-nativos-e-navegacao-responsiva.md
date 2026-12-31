# ADR-104: diálogos nativos e navegação responsiva

## Estado

Aceita. Alterada em parte pela [ADR-113](113-forma-dos-controles-e-barra-do-topo.md) quanto à posição das janelas no celular, ao conteúdo da barra superior e ao contorno das abas.

## Contexto

O trilho de 240 px, os formulários e as listas de chamada disputavam espaço nas larguras intermediárias. Diálogos baseados na sobreposição do Material UI também precisavam coordenar portais, foco, rolagem e avisos por código da aplicação.

## Decisão

- A barra inferior e a folha Mais atendem larguras abaixo de 1024 px. A partir de 1024 px, um trilho permanente ocupa 240 px. `sm` e `md` reorganizam o conteúdo sem trocar a navegação. O esqueleto da sessão e os rodapés usam a mesma fronteira. No celular, Tema e Animações ficam no menu da conta; Atualizar tela e Notificações, na barra superior. Nas abas de conteúdo, um contorno identifica a seleção sem se confundir com o anel externo de foco.
- As superfícies modais usam `<dialog>` e `showModal()`. O navegador torna o fundo inerte. Diálogos centrais e folhas têm altura definida pelo conteúdo e limitada à janela; a variante de tela inteira é explícita. No diálogo ativo, Tab e Shift+Tab retornam ao começo ou ao fim da sequência para não mandar o foco à barra do navegador. A superfície contém a rolagem sem alterar `overflow` do documento; o fechamento coordenado mantém o foco na origem ou no destino da navegação.
- Menus e calendários ancorados podem manter os componentes do Material UI. Seus portais montam no diálogo ativo, quando houver. Os seletores móveis do MUI X usam o slot de diálogo para a superfície nativa.
- A fila de avisos conserva um único `ToastContainer`. O hospedeiro do portal usa `popover="manual"`, quando disponível, e pode mudar de camada sem remontar a fila. O aviso de atualização do PWA oferece a ação de atualizar na mesma camada em que o usuário interage.

## Consequências

A navegação precisa ser verificada dos dois lados da fronteira de 1024 px, inclusive ao ampliar com a folha aberta. Mudanças em sobreposições exigem testes com diálogo pai e filho, Escape, foco de retorno e acionamento de controles portados. Sem suporte ao atributo `closedby`, o componente mantém o pedido de fechamento pelo evento `cancel`, pelo controle explícito e pelo clique no véu quando permitido.

Os controles, fontes e símbolos continuam usando a pilha existente, sem segunda biblioteca de componentes. A implementação não amplia papéis ou ações nem altera contratos de frequência.

## Referências

- [Design system](../design-system.md)
- [ADR-103: avisos e símbolos](103-avisos-em-toast-e-icones-de-simbolos.md)
- [HTMLDialogElement.showModal](https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/showModal)
- [Padrão de diálogo modal do W3C](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)
- [Atributo popover](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/popover)

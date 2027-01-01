# ADR-116: menu lateral opcional no celular

## Estado

Aceita. Complementa a navegação abaixo de 1024 px da [ADR-104](104-dialogos-nativos-e-navegacao-responsiva.md). A barra inferior e a folha Mais da [ADR-107](107-barra-inferior-configuravel.md) continuam valendo.

## Contexto

Abaixo de 1024 px, a barra inferior mostra os botões que a administração escolhe para cada classe, e o botão Mais abre a folha com os demais destinos. No computador, os mesmos destinos ficam em um menu lateral com níveis.

Houve o pedido de usar o menu lateral também no celular, porque ele repete a organização do computador e devolve à Chamada os 49 px da barra. A barra inferior, porém, chegou no fim do ano letivo de 2026 e teve pouca oportunidade de uso. Não há evidência que justifique mudar a navegação de todos.

## Decisão

- A barra inferior continua como padrão abaixo de 1024 px. O desenho, os botões configuráveis, a folha Mais e o contrato da API não mudam.
- Cada aparelho pode trocar a barra pelo menu lateral em Navegação, no menu da conta aberto pelo celular. A escolha vale na hora, fica guardada no navegador e se desfaz no mesmo lugar.
- Com o menu lateral, o botão Abrir menu fica à esquerda do nome da tela e abre uma janela de 304 px, limitada a 84% da largura, com o conteúdo da coluna do computador. Ela começa sempre pelos destinos principais. Em Configurações, o botão ocupa o lugar de Voltar para Mais.
- Sem a barra, cada tela vai até a borda do aparelho. A barra de salvar e os avisos descem, e o fundo da barra de salvar cobre a área segura.
- A raiz do documento recebe a escolha antes da primeira pintura, como já acontece com o tema e as animações. O CSS mostra uma navegação ou a outra, sem renderizar as telas.
- Uma mudança do padrão, se proposta depois, será decidida com base em uso real.

## Alternativas

- Trocar a barra pelo menu lateral para todos: retiraria da administração os botões configuráveis e mudaria o hábito de quem usa a barra, sem avaliação de uso.
- Configurar a navegação por escola: imporia a mesma escolha a toda a equipe, e a preferência é de quem usa o aparelho.

## Consequências

- Quem não escolhe nada continua com a mesma navegação.
- Com o menu lateral, trocar de tela passa de um para dois toques, contando o que abre o menu.
- Os botões configurados para a barra não têm efeito nos aparelhos com o menu lateral, que mostra todos os destinos permitidos à pessoa.
- A janela do celular e a coluna do computador são o mesmo componente: um destino novo no menu lateral aparece nas duas.
- A escolha é do aparelho, não da conta: entrar em outro celular começa pela barra inferior.

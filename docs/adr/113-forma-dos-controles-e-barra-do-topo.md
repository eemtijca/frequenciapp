# ADR-113: forma dos controles e barra do topo

## Estado

Aceita. Altera as medidas de botões, campos e diálogos do [ADR-081](081-material-ui-e-tema-dos-templates.md), os níveis do menu lateral do [ADR-082](082-navegacao-lateral-gestao.md) e a barra superior e o diálogo central do [ADR-104](104-dialogos-nativos-e-navegacao-responsiva.md). Proposta e protótipo aprovados na [issue #643](https://github.com/eemtijca/frequenciapp/issues/643).

## Contexto

Botões e campos tinham cantos de 8 px, três alturas, três tamanhos de rótulo e o mesmo desenho plano dos cartões e selos. No celular, a barra do topo mostrava a marca, e cada tela gastava a primeira linha do conteúdo com o próprio nome. No computador, o nome aparecia duas vezes. As janelas abriam no centro da tela, longe do polegar.

O design system proibia sombra em controles.

## Decisão

- Botões, seletores e campos de uma linha têm forma de pílula. Botões só com ícone são redondos. Um campo de várias linhas usa o mesmo raio de 24 px. Os selos têm cantos de 6 px, para não parecerem botões.
- Os controles têm duas alturas: 44 px por padrão e 36 px dentro de cartões e tabelas. O rótulo tem 14 px nas duas. O alvo de toque continua com 48 px.
- Botões e seletores recebem a sombra curta do tema, só no esquema claro. É a única exceção à proibição de sombra em controles. Campos de texto, botões suaves e o esquema escuro ficam sem sombra, e gradientes continuam proibidos.
- O botão suave, sem contorno nem sombra, marca a ação de apoio ao lado da principal.
- Abas e preferências usam o mesmo trilho em pílula. A opção ligada tem um fio com contraste de 3:1, porque a diferença de fundo sozinha não chega a esse valor.
- A barra do topo fica sobre o fundo da página, sem linha nem marca, e mostra o nome da tela em qualquer largura. A cor do navegador e a do manifesto acompanham esse fundo. O conteúdo não repete esse nome. O título de nível 1 continua no conteúdo, visível só para leitores de tela, porque recebe o foco na navegação.
- O horário da última leitura fica no botão Atualizar tela, em qualquer tela.
- Tema, animações e tamanho do conteúdo ficam juntos no menu da conta, que no celular é uma janela.
- A Chamada e as Configurações usam a mesma barra de salvar, no fim da tela. Os avisos flutuantes aparecem acima dela.
- Abaixo de 768 px, as janelas abrem junto à borda inferior, com margem de 12 px. O botão Fechar é redondo e os botões do rodapé dividem a largura.

## Alternativas

- Manter os cantos de 8 px e só reduzir as alturas: resolveria a duplicação de tamanhos, mas o botão continuaria com o desenho dos selos e cartões.
- Sombra também no esquema escuro: sobre fundo quase preto, ela não aparece; ali o contorno já separa o controle.
- Levar o título de nível 1 para a barra: o foco da navegação sairia da área rolável, e as teclas de rolagem deixariam de funcionar logo depois da troca de tela.

## Consequências

- As fontes, as cores, a família de ícones, a barra inferior e a folha Mais não mudam.
- O tamanho grande de botão deixa de existir. Quem criar um controle novo escolhe entre a medida padrão e a pequena.
- O rótulo pequeno passou de 11 para 14 px, então linhas com várias ações quebram antes. As ações que não cabem lado a lado descem para a linha seguinte.
- O menu lateral tem um componente só, montado pelo catálogo de destinos, no lugar de um por nível.

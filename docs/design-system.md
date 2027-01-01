# Design system

Contrato visual do FrequenciApp sobre Material UI v9, com tokens próprios em `src/theme`. A base do tema está no [ADR-081](adr/081-material-ui-e-tema-dos-templates.md), os avisos e ícones no [ADR-103](adr/103-avisos-em-toast-e-icones-de-simbolos.md), a camada modal e a navegação no [ADR-104](adr/104-dialogos-nativos-e-navegacao-responsiva.md) e a forma dos controles no [ADR-113](adr/113-forma-dos-controles-e-barra-do-topo.md). O comportamento das telas continua descrito em [interface.md](interface.md).

## Princípios

- Uma única fonte de verdade para cor, tipografia, espaçamento, largura, raio e elevação.
- Sistema de design próprio sobre Material UI v9, com tokens únicos em `src/theme`.
- Verde institucional na marca, sem substituir as cores semânticas de falta, justificada, alerta, sucesso, informação, aviso e erro.
- Toda tela usa os mesmos componentes de página, cartão, formulário, tabela e diálogo.
- Acessibilidade faz parte do componente, não é um ajuste posterior.
- Nenhuma tela define largura, grid, cor ou espaçamento próprios.

## Grade responsiva

Use a grade de `src/theme/layout.ts` com 4 colunas no celular, 8 a partir de 640 px e até 12 nas telas que comportam mais colunas. `LayoutConteudo` centraliza o conteúdo e aplica margens internas de 16 px, 24 px a partir de 640 px e 32 px a partir de 1024 px.

- Os tokens de composição são 4, 8, 12, 16, 24 e 32 px. `theme.spacing(1)` vale 8 px; `espaco` em `src/theme/sistema.ts` fornece valores CSS explícitos.
- Não comprima colunas de tabelas para caber. Use rolagem horizontal local e, quando necessário, fixe a primeira coluna. Em telas estreitas, cartões podem substituir a tabela mantendo o mesmo conteúdo e os mesmos comandos.
- Formulários reorganizam as colunas pelo espaço disponível. Um painel de ações usa a seção de conteúdo, sem se sobrepor ao campo com foco.

## Breakpoints e larguras

| Token | Valor   | Uso                                                                             |
| ----- | ------- | ------------------------------------------------------------------------------- |
| `xs`  | 0 px    | Celular, barra inferior e uma coluna.                                           |
| `sm`  | 640 px  | Faixa intermediária com mais espaço para filtros e cartões.                     |
| `md`  | 768 px  | Faixa intermediária ampla; a barra inferior continua ativa.                     |
| `lg`  | 1024 px | Trilho de 240 px, barra superior de 64 px e composição lado a lado onde couber. |
| `xl`  | 1280 px | Faixa ampla, ainda sujeita à largura máxima de cada vista.                      |

| Largura externa | Uso                                                     |
| --------------- | ------------------------------------------------------- |
| 1024 px         | Leitura concentrada e Configurações.                    |
| 1152 px         | Painel, Chamada, Chamada Parcial e cadastros da Gestão. |
| 1280 px         | Relatórios largos, Grade e FrequenciBI.                 |

As larguras incluem as margens internas do contêiner. Escolha a faixa por `LayoutConteudo`, não por um limite ad hoc de página. O menu lateral, a barra inferior, o esqueleto, o rodapé da Chamada e o de Configurações compartilham a fronteira de 1024 px. O antigo ponto de 905 px reserva os 240 px cedo demais para a lista e os controles lado a lado.

## Tipografia

A família de texto é Instrument Sans, carregada por `next/font/google` com a variável `--font-instrument`. Títulos e destaques usam Wix Madefor Display em `--font-wix`. Valores monoespaçados usam Red Hat Mono em `--font-red-hat-mono`, sempre com numerais tabulares onde há alinhamento.

| Variante    | Tamanho | Peso | Altura de linha | Uso                                      |
| ----------- | ------- | ---- | --------------- | ---------------------------------------- |
| `h1`        | 28 px   | 700  | 1.214           | título de página com Wix Madefor Display |
| `h2`        | 22 px   | 600  | 1.273           | título de seção com Wix Madefor Display  |
| `h3`        | 20 px   | 600  | 1.4             | seção ampla                              |
| `h4`        | 18 px   | 600  | 1.333           | indicador principal e título de cartão   |
| `h5`        | 16 px   | 600  | 1.375           | subtítulo de seção                       |
| `h6`        | 15 px   | 600  | 1.333           | título de bloco                          |
| `subtitle1` | 15 px   | 600  | 1.333           | apoio de título                          |
| `subtitle2` | 14 px   | 600  | 1.286           | rótulo de grupo                          |
| `body1`     | 15 px   | 400  | 1.467           | texto corrente                           |
| `body2`     | 14 px   | 400  | 1.429           | texto secundário                         |
| `caption`   | 12 px   | 400  | 1.333           | legenda, ajuda e metadado                |
| `button`    | 14 px   | 600  | 1.286           | rótulo de botão, sem caixa alta          |

Regras:

- `h1` e `h2` usam Wix Madefor Display; o restante usa Instrument Sans. Destaques maiores, como o título da Entrada no desktop, usam 40 px com altura de linha de 46 px.
- Cada página tem um único `h1`. No aplicativo, a barra do topo mostra o nome da tela e o `h1` do conteúdo existe só para leitores de tela, com o mesmo nome.
- `textTransform` é `none`. Nenhum botão ou aba usa caixa alta automática.
- Números de tabela, contadores, datas, percentuais e indicadores usam `font-variant-numeric: tabular-nums`, com Red Hat Mono quando a coluna precisa de alinhamento rígido.
- O texto corrente não desce abaixo de 14 px. Texto de 12 px fica restrito a legenda, ajuda e metadado.

## Cores e semântica

### Escala verde e superfícies tonais

| Token       | Valor     | Uso principal                                        |
| ----------- | --------- | ---------------------------------------------------- |
| `brand.50`  | `#FFFFFF` | texto sobre verde escuro                             |
| `brand.100` | `#D9F9E1` | fundo suave de seleção (`secondary-container` claro) |
| `brand.200` | `#B9EACB` | borda suave                                          |
| `brand.300` | `#8AD7A9` | `primary.main` no tema escuro                        |
| `brand.400` | `#35A06B` | apoio de gráficos e estados                          |
| `brand.500` | `#1B6B46` | `primary-container` claro e `primary.light` escuro   |
| `brand.600` | `#14603E` | estado e apoio do botão verde                        |
| `brand.700` | `#005232` | `primary.main` no tema claro e fundo do botão verde  |
| `brand.800` | `#00422A` | texto e contraste                                    |
| `brand.900` | `#003921` | texto sobre o verde claro do tema escuro             |

As superfícies claras vão de `#F7FAF5` (fundo) a `#FFFFFF` (cartão elevado), passando por `#F1F5EF`, `#EBEFE9` e `#E6E9E4`. As escuras vão de `#0B0F0C` (página) a `#272B28` (superfície alta), passando por `#101411`, `#181D19` e `#1C211D`. O contorno estrutural é `#C4C7C2` no claro e `#3F4942` no escuro.

### Papéis semânticos

| Papel         | Cor                                      | Uso                                   |
| ------------- | ---------------------------------------- | ------------------------------------- |
| `primary`     | `#005232` no claro e `#8AD7A9` no escuro | marca, seleção e foco                 |
| `secondary`   | `#496553` no claro e `#AFCEB8` no escuro | compatibilidade com ações já migradas |
| `falta`       | vermelho                                 | falta sem justificativa               |
| `justificada` | azul próprio                             | falta justificada e informação        |
| `alerta`      | âmbar                                    | atenção, limite e benefício           |
| `success`     | verde de presença                        | confirmação, conclusão e Presente (P) |
| `info`        | azul separado                            | informação neutra                     |
| `warning`     | âmbar do pendente                        | aviso e atenção                       |
| `error`       | vermelho do template                     | erro e ação destrutiva                |

Os estados de frequência usam pares fundo suave e texto forte: Presente em `#DCFCE7` e `#14532D`, Falta em `#FEE2E2` e `#7F1D1D`, Falta justificada em `#DBEAFE` e `#1E3A8A` e pendente em `#FEF3C7` e `#78350F`, com equivalentes escuros sobre superfícies escuras dos mesmos matizes.

Regras:

- O tema claro usa fundo `#F7FAF5`, papel `#FFFFFF` e texto `#181D19`. O escuro usa fundo `#0B0F0C`, cartões `#181D19` e texto `#E0E3DE`.
- `divider` separa superfícies e seções. `bordaControle` delimita campos: precisa de contraste suficiente mesmo em repouso.
- `secondary` usa a mesma família verde, com contraste validado.
- `justificada` e `info` usam azul próprio e nunca o verde da marca.
- `success` é distinguível de `primary` em ambos os temas.
- `warning` e `alerta` usam a escala âmbar.
- `error` e `falta` usam a escala vermelha. O vermelho é estritamente semântico e não decora a interface.
- Nenhuma cor é escrita diretamente no componente. Cores vêm de `theme.vars.palette` e dos tokens de `src/theme/paleta.ts`.

### Contraste

- Texto normal tem no mínimo 4,5:1.
- Texto grande, componentes, bordas funcionais, ícones e foco têm no mínimo 3:1.
- A ação principal usa `#005232` com texto branco no claro e `#8AD7A9` com texto verde escuro no escuro. O anel de foco é independente do preenchimento.
- `success` é comparado com `primary`, não com um passo isolado da escala.
- `justificada` é comparada com `primary` e com `falta` nos dois temas, inclusive sob simulação de daltonismo.
- O contorno sólido de foco usa a cor primária do tema e deve atingir 3:1 contra o fundo adjacente.
- Nenhum estado usa cor como único sinal. Falta, justificada, alerta e sucesso também têm rótulo textual, ícone ou padrão.

## Botões

`Botao` e `BotaoIcone`, em `src/components/ui/mui/botao.tsx`, são os únicos botões do aplicativo.

| Variante     | Aparência                                    | Uso                                                       |
| ------------ | -------------------------------------------- | --------------------------------------------------------- |
| `principal`  | verde institucional sólido, com sombra curta | ação principal, como Entrar ou Salvar                     |
| `contorno`   | fundo do controle, fio de 1 px e sombra      | padrão; com `aria-pressed` ligado, vira a opção escolhida |
| `suave`      | fundo neutro, sem fio nem sombra             | apoio ao lado da principal, como Cancelar                 |
| `texto`      | só o rótulo, sublinhado sob o ponteiro       | ação discreta dentro de um texto ou cartão                |
| `destrutivo` | vermelho semântico sólido, com sombra curta  | ação destrutiva, como Excluir                             |

Regras:

- Botões têm forma de pílula. `BotaoIcone` é redondo.
- São duas alturas: 44 px por padrão e 36 px (`pequeno`) dentro de cartões e tabelas. O rótulo tem 14 px nas duas.
- O rótulo que não cabe na linha quebra dentro do botão, e o ícone mantém o tamanho. Um grupo de botões que quebra linha usa `useFlexGap`, para a segunda linha ter o mesmo espaço e começar na mesma margem.
- O alvo de toque é de 48 px, mesmo quando a caixa visível é menor.
- A sombra curta existe só no tema claro. No escuro, o contorno separa o controle do fundo.
- O foco visível tem 2 px com a cor primária; em cores forçadas, use um indicador do sistema independente do fundo.
- `textTransform` é `none`.
- Cada região tem uma única ação principal. Dois botões `principal` na mesma região não são permitidos.
- Em carregamento, o botão fica ocupado, ignora toque duplo e mantém o rótulo legível.
- O botão de ícone tem rótulo acessível.
- O botão com `href` usa `NextLink` por dentro. `href` e `onClick` não coexistem.
- Abas e preferências usam o trilho de `src/components/ui/mui/trilho.ts`: as opções têm a mesma largura, a de nome longo cresce, a que não cabe desce de linha, e a ligada ganha fundo, sombra curta e um fio com contraste de 3:1.
- Selos têm cantos de 6 px, para não parecerem botões.

## Campos e formulários

- `Campo` liga rótulo, controle, texto de apoio, contador e erro. O rótulo fica acima, a 8 px do controle. O placeholder é exemplo, não rótulo.
- `TextField` usa `variant="outlined"`.
- Campos e seletores têm 44 px de altura e forma de pílula. Em telas de toque, a caixa mantém a altura e o controle aceita o toque em 48 px. Um campo de várias linhas tem raio de 24 px.
- Seletores que abrem uma lista, um calendário ou uma janela têm a sombra curta dos botões. Campos em que se digita não têm sombra.
- Fundo de campo e borda funcional de 1 px. Os seletores de data e hora usam no tema os mesmos papéis de fundo, borda e foco do `OutlinedInput`.
- Cartões usam raio de 16 px e padding de 16 px no celular e 24 px a partir de 640 px.
- O foco tem contorno de 2 px.
- O erro usa `error` e `helperText`, com `aria-describedby` ligando o campo à mensagem.
- O campo obrigatório é identificado no rótulo e no texto de apoio.
- O campo desabilitado mantém contraste e não usa `opacity` global. No tema claro, o contorno dele é mais claro que o do campo ativo.
- O campo de senha tem botão Mostrar e Ocultar com rótulo alternado.
- O campo de busca tem `InputAdornment` no início e botão de limpar no fim, com rótulo acessível.
- No celular, o formulário tem uma coluna. No desktop, tem duas colunas com gap de 24 px.
- Numa janela, as ações dividem a largura do rodapé, com Cancelar em `suave`. Em um formulário na página, ficam alinhadas à direita.

## Tabelas

- `TableContainer` usa `Paper` ou `Card`.
- O cabeçalho tem 40 px como medida de base.
- As linhas têm 52 px.
- A célula tem 24 px na horizontal e 16 px na vertical; o cabeçalho, 12 px na vertical. Abaixo de 640 px, a horizontal cai para 16 px, como a margem da página. As tabelas compactas usam densidade menor.
- Números ficam alinhados à direita e usam numerais tabulares.
- A tabela tem `caption` acessível e cabeçalhos com `scope`.
- A primeira coluna fica fixa em tabelas largas, como Grade, Relatórios e Gestão.
- O cabeçalho fica fixo em listas longas, com `stickyHeader`.
- No celular, a tabela vira cartões ou rola na horizontal com a primeira coluna fixa.
- Nunca se comprime uma coluna para caber. O conteúdo mantém a largura mínima legível.
- Cada linha de cartão no celular é um cartão de primeiro nível. Não existe cartão dentro de cartão.
- A ordenação e os filtros têm rótulo acessível e estado anunciado.

## Diálogos e sobreposições

- `SuperficieModal` usa `<dialog>` com `showModal()`. `Dialogo` é a janela do sistema, com título, frase de apoio, conteúdo rolável e ações; `DialogoConfirmacao` é a mesma janela com cancelar e confirmar. A largura máxima é de 560 px, o raio de 24 px e a altura definida pelo conteúdo, limitada à tela.
- Abaixo de 768 px, a janela abre junto à borda inferior, com margem de 12 px. Formulários longos podem ocupar a tela. A partir de 768 px, abre no centro.
- A janela ignora o ponteiro nos primeiros 300 ms e qualquer acionamento ao sair: no toque duplo, o segundo toque não confirma o que acabou de abrir nem repete a ação. O foco fica nela até a saída terminar. A lista de opções dos seletores tem a mesma espera ao abrir, porque pode cobrir o próprio campo.
- Nome por `aria-labelledby` ou `aria-label` e descrição quando houver. Confirmações bloqueantes usam `alertdialog` e focam a ação segura. Cancele com Escape, com o botão de fechamento e, quando permitido, com clique no véu. Operações em andamento não fecham acidentalmente.
- A camada superior torna o fundo inerte. O conteúdo tem rolagem própria e contém a propagação, sem alterar `overflow` da página. Ao sair, o foco volta ao controle de origem ou ao destino da navegação.
- Menus, seletores e calendários dentro do diálogo montam seus portais na própria superfície ativa. O seletor de data e hora do MUI X usa o mesmo diálogo no modo móvel. Painéis que não são modais continuam ancorados, sem tornar o entorno inerte.
- Os avisos mantêm um `ToastContainer` com fila de até três. O hospedeiro dos avisos usa `popover="manual"` quando disponível e acompanha o diálogo do topo, sem remontar a fila. A atualização do PWA permanece acessível até atualizar ou fechar.

## Layout e navegação

| Item                      | Medida                             |
| ------------------------- | ---------------------------------- |
| Barra superior no celular | 56 px                              |
| Barra superior no desktop | 64 px                              |
| Menu lateral              | 240 px                             |
| Menu lateral no celular   | 304 px, até 84% da largura da tela |
| Barra inferior no celular | 49 px + área segura                |
| Folha Mais                | até 92% da altura da janela        |
| Item de navegação         | 48 px de altura e 16 px de padding |
| Lista de uma linha        | 48 px                              |
| Lista de duas linhas      | 64 px                              |
| Lista de três linhas      | 72 px                              |
| Ícone                     | 24 px                              |

Regras:

- O menu lateral é permanente a partir de 1024 px, com 240 px reservados uma vez ao lado do conteúdo e os destinos agrupados em Diário, Acadêmico, Análise e Gestão. O esqueleto de carregamento reserva a mesma coluna a partir desse ponto, para o conteúdo não saltar quando o shell aparece. Abaixo de 1024 px, a barra inferior adaptativa e a folha Mais substituem o menu lateral. Quem escolhe Menu lateral em Navegação, no menu da conta, troca a barra pelo botão Abrir menu, que abre o mesmo menu em uma janela.
- A barra do topo fica sobre o fundo da página, sem linha nem marca, e mostra o nome da tela em qualquer largura, alinhado ao conteúdo. À direita ficam Atualizar tela, que informa a hora da última leitura, e Notificações. Tema, Animações da interface e Tamanho do conteúdo ficam no menu da conta, que no celular tem também Navegação.
- O menu lateral tem quatro níveis (principal, Relatórios, Gestão e Configurações), montados pelo catálogo de destinos. Trocar de nível não troca a tela.
- O item ativo usa `aria-current="page"` e o destaque verde suave. Se a seção ativa estiver recolhida, a categoria visível assume essa indicação até a seção reaparecer.
- A folha Mais contém o foco. Escape, o botão Fechar menu, o toque fora e o deslize para baixo a partir do cabeçalho devolvem o foco ao botão Mais. Escolher um destino final ou ampliar para desktop leva o foco ao título ativo. Avisos de pendência e ações da conta transferem o foco ao próprio diálogo. A folha achata os destinos de Relatórios, os cadastros da Gestão e as seções de Configurações, com visibilidade por papel e configuração, cartão de contexto por rascunho, feriado ou cobertura do dia e estado de conexão ao vivo. Ela não repete Atualizar, Notificações nem Tema, que ficam na barra superior ou no menu da conta.
- O conteúdo começa abaixo da barra superior, que participa do layout.
- A faixa offline fica abaixo da barra superior e acima do conteúdo.
- `BarraSalvamento` atende a Chamada e as Configurações: a situação de um lado e as ações do momento do outro, no fim da tela e com a largura do conteúdo. No celular, encosta na barra inferior ou, com o menu lateral, na borda da tela, com o fundo sobre a área segura. Ela publica a própria altura, e os avisos e a rolagem do foco param acima dela.
- Cartões têm borda discreta sobre o fundo tonal; a sombra suave fica restrita a cartões no tema claro, menus, popovers, diálogos e avisos.

### Componentes de composição

| Componente           | Papel                                                          |
| -------------------- | -------------------------------------------------------------- |
| `LayoutPagina`       | shell com menu lateral, barra inferior, `main` e faixa offline |
| `BarraTopo`          | nome da tela e ações redondas                                  |
| `LayoutConteudo`     | largura de leitura, gestão ou larga, com margem da grade       |
| `BarraSalvamento`    | situação e ações de salvar, no fim da tela                     |
| `CabecalhoPagina`    | título, descrição curta e ações das páginas sem o shell        |
| `SecaoConteudo`      | assunto com título, descrição, ações e conteúdo                |
| `GradeCartoes`       | grade de 12 colunas para indicadores e gráficos                |
| `Cartao`             | superfície de 16 px de raio; `CartaoCabecalho` é a faixa dele  |
| `LinhaAtalho`        | linha inteira que leva a outra tela, com seta                  |
| `ListaDados`         | pares de rótulo e valor em janelas e resumos                   |
| `FaixaBlocos`        | escolha entre poucos blocos, como os dias da semana            |
| `BarraMarcas`        | proporção de presenças, faltas e faltas justificadas           |
| `navegacao-periodo`  | seletor de dia ou de mês, com ou sem setas ao lado             |
| `FormularioPadrao`   | formulário de uma ou duas colunas com rodapé de ações          |
| `TabelaPadrao`       | tabela com caption, cabeçalho fixo e primeira coluna fixa      |
| `Dialogo`            | janela com título, frase de apoio, conteúdo e ações            |
| `DialogoConfirmacao` | janela de cancelar e confirmar, com o foco em cancelar         |
| `EstadoVazio`        | ícone, título, descrição e ação para listas sem dados          |

Regras de composição:

- O aplicativo autenticado compartilha o shell; as páginas independentes reutilizam as mesmas primitivas de composição.
- Toda página usa `LayoutConteudo`.
- `CabecalhoPagina` aparece uma vez por página, nas telas fora do shell. Dentro do shell, a barra do topo já dá o nome; só um item aberto na própria tela, como uma prova, tem cabeçalho, de nível 2.
- Indicadores e gráficos em colunas iguais usam `GradeCartoes`.
- Formulários usam `FormularioPadrao`. Nenhuma tela monta grid de formulário próprio.
- Tabelas usam `TabelaPadrao`.
- Janelas usam `Dialogo` e `DialogoConfirmacao`. Nenhuma tela monta a própria.
- Texto só para leitores de tela usa `somenteLeitor`; o realce sob o ponteiro em linhas usa `veuDoPonteiro`; uma barra fixa alinha com o conteúdo por `faixaDoConteudo`.
- Listas vazias usam `EstadoVazio`.

## Padrões por tela

### Entrada

- Painel verde forest à esquerda no desktop, com marca, frase de apresentação e três destaques alinhados à esquerda; cartão de entrada à direita, com título Acessar painel e botão Entrar no sistema.
- No celular, cabeçalho verde com cantos inferiores arredondados, marca, frase de apresentação e cartão sobreposto ao cabeçalho.
- Seletor de tema no canto superior direito, branco sobre o verde no celular.
- Campos de e-mail ou identificador, senha, manter conectado e aviso de erro.
- Links do repositório, documentação da API, Sobre, privacidade e FrequenciBI.
- Nenhum login social, texto de demonstração ou dado fictício.

### Painel

- Ordem: dia de hoje, cartão Chamada de hoje, Pendências, A semana, desistentes e Infrequência por período. A partir de 1024 px, Pendências e desistentes ficam na coluna da direita.
- Chamada de hoje tem o número de turmas que faltam, um anel com as salvas sobre o total e uma `LinhaAtalho` para a próxima turma sem chamada.
- A semana alterna entre Dia e Semana no mesmo trilho das abas. Dia mostra a infrequência e uma linha por turma, com o selo do nível. Semana mostra uma tabela de turmas por dias, com o tracejado de chamada pendente e o destaque de quem passou do esperado.
- Pendências só aparece com registros por enviar à Seduc. Desistentes só aparece quando há algum.
- Infrequência por período fica recolhida e só consulta o servidor em Gerar gráfico.
- Estados de carregamento, erro, feriado e sem dados.
- Atualização automática a cada minuto e ao voltar para a aba, sem tentar sem rede.

### Chamada

- Uma linha com turma e data, a lista de alunos e a barra de salvar. Nada mais vem antes da lista.
- Turma abre uma janela com as turmas agrupadas por série, cada uma com a situação do dia. Data abre o calendário, com um ponto nos dias salvos. Não há setas de dia.
- O topo da lista fica preso na rolagem, com a contagem, a barra de proporção e o botão Resumo, que abre os filtros. As linhas passam por trás dele e da barra de salvar, então nada dentro delas define `z-index`.
- Linhas de 52 px com número, nome, P e F. A partir de 768 px, os alunos ficam em duas colunas, com a numeração descendo a primeira.
- A marca usa `aria-pressed`. O alvo mínimo é 48 dp. O desistente aparece por extenso, sem marcação.
- O cartão da justificativa abre abaixo do aluno. A lista de motivos só abre por um toque nela.
- A barra de salvar traz uma ação por vez: Salvar chamada, Editar, Ir para a próxima turma pendente, Desbloquear sábado letivo, Recarregar versão salva ou Tentar novamente.
- A confirmação de salvar lista quem está com falta e a justificativa.
- No domingo, a lista dá lugar ao resumo semanal, com a mesma largura.

### Chamada Parcial

- Cabeçalho com título, subtítulo em telas largas e ação de enviar para a planilha, quando disponível.
- Painel único com turma, data entre setas, busca e situação na Seduc. A volta para hoje fica no calendário. A lista apresenta a contagem de resultados.
- Controles lado a lado quando houver espaço e empilhados em telas estreitas.
- Tabela no desktop e cartões no celular, com nome, situação, registro e ações.
- Formulário de personalização com Dia inteiro, Manhã, Tarde ou aulas e justificativa antecipada.
- Confirmação antes de salvar e preservação do comportamento de `colunas-parcial`.

### Horários

- Consulta diária e semanal, com Manhã e Tarde.
- Intervalos, almoço e ordem do almoço aparecem na ordem do horário.
- Cartão Provas bimestrais acima da grade, agrupado por data, com disciplina, horário e a marca hoje.
- Tabela no desktop e cartões por dia no celular.
- A edição de horários fica na Gestão e usa `TimePicker` em 24 horas.
- Aviso de alterações pendentes ao navegar ou sair.

### Saídas e Entradas

- Abas Saídas e Entradas, com a aba ativa na URL.
- Data entre setas, abaixo das abas. Só o trilho das abas divide espaço com a ação Planilha.
- Formulário com busca de aluno e ação de registro no rodapé. Abaixo de 768 px usa uma coluna; a partir de 768 px, Turma e Aluno, Momento e Horário só ficam lado a lado se cada campo tiver pelo menos 240 px. A justificativa ocupa toda a largura.
- Histórico do dia em uma seção distinta, com contagem após a leitura bem-sucedida, alunos separados por divisores e remoção confirmada. O histórico de saídas começa bloqueado; o de entradas mantém o filtro por turma.
- `SecaoConteudo` e `EstadoVazio` compõem o histórico. A região de status permanece montada e anuncia a contagem após a leitura. Durante o carregamento ou uma falha, a lista, a contagem e as ações de remoção ficam ocultas. Tentar novamente consulta apenas o dia e, em Entradas, a turma selecionada.
- Na revisão, os rótulos e valores se empilham abaixo de 640 px; em telas mais largas ficam lado a lado.
- Resumo de domingo com todas as turmas e registro do dia.
- Envio para Google Planilhas com prévia e confirmação.

### Relatórios

- Resumo, Histórico, Grade, Por aluno e Saídas e Entradas são destinos do menu lateral e da folha Mais, sem barra de abas no conteúdo. O destino ativo usa `aria-current`. Voltar ao menu principal não troca a seção; reescolher a seção ativa preserva filtros e rolagem.
- Filtros de mês, série, turma e período.
- No Resumo, mês, Série e Turma compartilham o grupo de período e escopo. Os campos ficam lado a lado quando a largura do painel permite, sem reduzir os alvos. Nomes longos podem receber reticências no valor fechado; a descrição acessível e o menu mantêm o nome inteiro.
- Os quatro indicadores do Resumo compartilham um cartão, com destaque tipográfico para a taxa de infrequência. Comparação vem antes da evolução no painel estreito. No painel largo, ficam lado a lado, com mais largura para o gráfico e a tabela diária.
- Ver dados diários mantém o controle nativo de expansão, com foco visível. A tabela distingue taxa zero de dia sem registro e, quando necessário, rola localmente com cabeçalho semântico e coluna Dia fixa.
- O ranking do Resumo mantém os critérios de faltas, faltas sem justificativa e faltas justificadas, com estado pressionado e área de toque de 48 px nas opções e no botão de expansão.
- A Grade mostra P, F, FJ e S em uma coluna por dia com chamada, com os totais do período e o Histórico no fim. Fim de semana e feriado sem chamada não ocupam coluna. O botão Exportar reúne as quatro saídas em uma janela, cada uma com nome e descrição.
- Tocar no aluno, na Grade e em Por aluno, abre a mesma janela, com o calendário do mês e as ocorrências.
- A tabela da Grade acompanha a largura do conteúdo: o espaço livre fica fora da tabela, sem alargar Aluno nem Total. Só a coluna Aluno fica fixa na horizontal. Quando a tabela excede a largura disponível, a região de rolagem aceita arraste pelo conteúdo com o botão principal do mouse. O gesto pode inverter no próprio limite e termina ao soltar o botão principal, mesmo fora da tabela. Tab seguido das setas, a barra de rolagem e o toque continuam disponíveis.
- No Histórico, o agrupador de séries não tem sombra atrás dos botões. Cada opção mantém seu próprio contorno e estado de seleção.
- Por aluno mostra uma turma por vez, com turma, mês e busca acima da lista. Cada linha traz o nome e, com ocorrência no mês, os totais. Nomes quebram sem corte e o foco fica dentro do cartão para não ser recortado.
- O relatório de saídas e entradas tem período independente do mês das outras seções. Período e agrupamento são dois grupos com alvos de 48 px; ocupam a mesma faixa quando há espaço e se empilham quando não há. Os totais de saídas e entradas compartilham uma faixa, com rótulos ao lado dos valores.
- Gráficos em MUI X e tabelas com cabeçalho de 40 px e linha-base de 52 px.

### Alunos

- Lista agrupada por turma atual ou por turma de origem.
- Contagem de alunos junto do agrupamento e da busca por nome.
- Nomes longos quebram sem corte. Origem ou turma atual aparece quando difere; a situação é indicada por texto.
- Consulta apenas para a coordenação, sem ação de escrita.
- O cadastro e a importação ficam na Gestão.

### Gestão

- Séries, Turmas, Alunos, Equipe, Diretores e Configurações são destinos do grupo Gestão no menu lateral e na folha Mais. O destino ativo usa `aria-current`.
- Formulários em diálogo e tabelas com ações.
- Séries e Turmas mantêm `TabelaPadrao`: nomes longos quebram sem corte, Ordem e Aulas respeitam a largura legível do conteúdo, e as ações podem ocupar mais de uma linha no celular sem perder a identificação do registro nem reduzir os alvos de toque.
- Nova série, Nova turma e Reorganizar turmas ficam no cabeçalho dos respectivos cadastros. Os estados sem registros mantêm os atalhos secundários Criar série e Criar turma, quando aplicáveis. Editar, excluir e abrir Horários ficam junto da linha correspondente.
- No editor de Turmas, o seletor Série mostra tanto o rótulo selecionado quanto as opções por inteiro. Títulos longos do editor e das confirmações de exclusão quebram dentro do diálogo.
- Em Alunos, Novo aluno tem a maior ênfase no cabeçalho. Importar, exportar, definir e restaurar origem ficam no mesmo contexto, separados das ações de cada linha.
- Alunos mantém `TabelaPadrao` em região de rolagem local acessível por teclado. Só Aluno fica fixo na horizontal; nomes quebram e as ações podem ocupar duas linhas no celular. Não há ganho demonstrado de Data Grid Community nesse cadastro.
- O diálogo de cadastro e edição de aluno ocupa a tela no celular. Os seletores mantêm a busca e mostram os rótulos completos das turmas selecionadas e das opções.
- Equipe e Diretores mantêm uma única tabela. Abaixo de 640 px de largura útil, identificação e ações se empilham no mesmo registro, sem reduzir o alvo de toque. Nomes, e-mails, identificadores e vínculos podem quebrar em mais de uma linha. Nova conta e Novo diretor são as ações principais de seus cadastros.
- Nas listas de Equipe e Diretores, papel, situação e validade são comunicados também por texto. Os diálogos quebram títulos longos; emitir, regenerar e revogar a palavra-chave mantêm o diretor identificado e os passos de confirmação existentes.
- Em Configurações, Escola, Horários, Planilhas, Acesso e avisos e Dados agrupam as seções. No desktop, o menu lateral agrupa destinos; no celular, as seções ficam acessíveis na folha Mais e os atalhos de Configurações permanecem no conteúdo. Escolher um destino fecha a folha sem esperar o conteúdo. Só esperas perceptíveis mostram um esqueleto não modal no conteúdo.
- A preferência Animações da interface, na conta, persiste no navegador: Sistema segue o dispositivo e Ativadas ou Desativadas prevalecem quando escolhidas explicitamente. Sem movimento, a troca e o foco são imediatos e o carregamento mantém uma indicação estática. Desativar durante o fechamento de uma superfície conclui a transição em curso sem esperar pela duração anterior. Ver [ADR-104](adr/104-dialogos-nativos-e-navegacao-responsiva.md).
- Rascunho único, revisão, conflito e confirmação antes de salvar. As ações ficam na mesma barra de salvar da Chamada.
- Em Horários, Provas usa data, início, fim, disciplina e seleção de turmas por série, com checkbox tri-state e contagem.
- A gravação das provas é imediata, fora do rascunho único.
- O layout segue o CRUD do template, sem cartão aninhado e sem ação administrativa perdida.

### Minhas turmas

- Shell próprio do diretor com largura de leitura, sem a navegação da equipe. No celular, Atualizar fica junto à identidade e os outros comandos ficam abaixo, na ordem de Tab, com alvos de 48 dp.
- O menu Aparência reúne Tema, Animações da interface e Tamanho do conteúdo em controles segmentados.
- Seleção de turma e forma de exibição com contornos contrastantes e borda mais espessa na opção ativa, cujo estado também é acessível. O seletor de mês não oferece mês futuro.
- Três indicadores: alunos acompanhados, em risco e ausência da turma. No celular, cada valor divide a linha com seu rótulo, que pode quebrar sem truncamento.
- Gráfico de barras horizontais por aluno e gráfico semanal da turma. Cada aluno ocupa uma faixa distinta, mesmo quando o nome se repete; a dica mostra o nome completo. No gráfico por aluno, o limite tem traço com halo para destacar a referência sobre as barras, e o texto fica acima dos dados.
- Tabela alternativa com os mesmos números e o selo em risco. A região de rolagem tem nome e recebe foco. Só a coluna de aluno fica fixa; os nomes quebram em linhas para deixar espaço para os valores.
- Uma nova seleção de turma ou mês oculta a leitura anterior até confirmar o novo resultado. Nenhuma ação de escrita.
- Cada gráfico tem descrição acessível, legenda e dica ao tocar.

### FrequenciBI

- A ação de visibilidade identifica a chave de acesso, sem alterar os rótulos dos campos de senha das outras telas.
- Abaixo de `sm`, a Visão geral recolhe os filtros sem desmontar os campos e mantém o período aplicado no cabeçalho.
- Meta ou limiar usa o mesmo rótulo acima do campo no Explorador e no diálogo.

- Moldura, filtros e controles em MUI.
- Editor com filtros, período, série, turma e medidas.
- Gráficos de rosca, linha, área, barras agrupadas, barras horizontais e dispersão.
- Mapa de calor próprio e tabela de apoio.
- Exportação preservada.
- Recharts permanece apenas neste módulo, conforme a exceção documentada.
- Nenhuma ação de escrita e nenhum dado real.

## Estados

- Carregamento: `Skeleton` no formato do conteúdo, sem bloquear a tela inteira.
- Erro: `Alert` com ação Tentar novamente e mensagem em linguagem simples.
- Vazio: ícone, título, descrição e ação, com `EstadoVazio`.
- Offline: `Alert` fixo abaixo da barra superior, com os dados atuais preservados.
- Falha regional: a região afetada mostra o aviso e o restante da tela continua utilizável.
- Avisos globais usam React-Toastify com leitura acessível; alertas de contexto ficam no próprio conteúdo.
- Os avisos ficam no canto inferior direito no desktop e acima da navegação inferior no celular. Com a barra de salvar na tela, ficam acima dela; com uma janela aberta, no topo.
- Nenhum estado usa apenas cor. Todo estado tem texto, ícone ou padrão.

## Acessibilidade

- HTML semântico com `main`, `nav`, `aside`, `section`, `header`, `footer`, listas e tabelas.
- Atalho para pular para o conteúdo.
- Foco visível em todos os controles, com contorno padrão de 2 px e contraste de 3:1; em cores forçadas, o indicador usa as cores do sistema.
- Foco contido em diálogos e na folha Mais, com a navegação por teclado preservada nos menus.
- Retorno de foco ao gatilho.
- `aria-current` na navegação e `aria-pressed` nas linhas de aluno.
- `aria-live` em avisos e resultados assíncronos.
- Rótulos visíveis ou `sr-only` em todos os campos e botões de ícone.
- Botão de mostrar senha com rótulo alternado.
- Tabelas com `caption` e `scope`.
- Gráficos com `role="img"`, descrição e alternativa textual ou tabela de apoio.
- Contraste de 4,5:1 para texto e de 3:1 para componentes e foco.
- Alvo de toque de 48 dp.
- Zoom de 200% sem perda de conteúdo ou rolagem horizontal indevida.
- Navegação completa por teclado, sem armadilha de foco.
- `prefers-reduced-motion` reduz transições e não remove informação essencial.
- `forced-colors` usa as cores do sistema e mantém bordas, seleção e foco visíveis.
- Nenhum dado real em captura, teste ou exemplo.

## Proibições

- Tailwind CSS, classes utilitárias, `className` com utilitário e `tailwind-merge`.
- Radix UI e qualquer primitiva `@radix-ui/*`.
- Famílias paralelas de ícones. Use `Simbolo` com `material-symbols` outlined.
- Notificações paralelas. Use a fila de avisos e os alertas embutidos existentes.
- `next-themes`. O tema usa `useColorScheme` e `InitColorSchemeScript`.
- `motion`. Transições usam os componentes e as transições do MUI.
- Larguras locais, `max-w-*`, `w-[...]`, `maxWidth` por tela e contêiner próprio.
- Cartão dentro de cartão.
- Grade de colunas própria para cartões ou formulários, fora de `GradeCartoes` e `FormularioPadrao`.
- `position: absolute` ou `fixed` fora de overlays, barras fixas e elementos previstos.
- Margem, padding ou altura fora da grade de 8 dp.
- Cor hexadecimal, `oklch` ou `rgb` fixa no componente.
- Gradiente em botões e sombra em controles fora do que define o [ADR-113](adr/113-forma-dos-controles-e-barra-do-topo.md).
- Posicionamento, largura ou animação própria de diálogo.
- Recharts fora de `src/components/bi/**`.
- Pacotes Data Grid Pro, Tree View Pro e Charts Pro.
- Texto de demonstração, login social e dados fictícios dos templates.

A violação de uma proibição é tratada como regressão de arquitetura, não como exceção visual. As regras de ESLint e os testes estáticos cobrem imports proibidos, larguras locais, grids próprios e classes Tailwind.

## Exceção do FrequenciBI

O Recharts permanece somente em `src/components/bi/**` porque os gráficos, o mapa de calor, as medidas e a personalização do BI têm lógica própria, fora do escopo da migração visual. A moldura, os filtros, os cartões, os controles e a tabela de apoio usam MUI.

A exceção é verificada por `no-restricted-imports` no ESLint e por teste estático. Nenhum outro módulo pode importar Recharts, mesmo que use apenas um gráfico simples. Um gráfico novo fora do BI usa MUI X Charts.

## Licença e origem dos templates

- Os templates oficiais da MUI no tag `v9.5.0` são MIT, com copyright de 2014 da Call-Em-All.
- O texto integral está em [LICENSE no tag v9.5.0](https://github.com/mui/material-ui/blob/v9.5.0/LICENSE).
- Arquivos derivados de `shared-theme`, `dashboard`, `sign-in-side` e `crud-dashboard` mantêm no cabeçalho a origem, o tag, a licença MIT e a indicação de adaptação.
- O código copiado é traduzido, adaptado ao domínio e às regras editoriais do repositório.
- Nenhum dado, nome, marca ou texto de demonstração dos templates é reaproveitado.
- Nenhum recurso Pro é instalado.

A decisão completa, as alternativas e as consequências estão no [ADR-081](adr/081-material-ui-e-tema-dos-templates.md).

## Referências

- [ADR-081: Material UI e o tema dos templates oficiais](adr/081-material-ui-e-tema-dos-templates.md).
- [Issue #532](https://github.com/eemtijca/frequenciapp/issues/532): decisões de layout, medidas, cores, acessibilidade e licença.
- [AppTheme.tsx no tag v9.5.0](https://github.com/mui/material-ui/blob/v9.5.0/docs/data/material/getting-started/templates/shared-theme/AppTheme.tsx): variáveis CSS, esquemas de cor e provider.
- [themePrimitives.ts no tag v9.5.0](https://github.com/mui/material-ui/blob/v9.5.0/docs/data/material/getting-started/templates/shared-theme/themePrimitives.ts): tipografia, forma, paleta e sombras. O template usa Inter; o projeto mantém Instrument Sans, Wix Madefor Display e Red Hat Mono.
- [inputs.tsx no tag v9.5.0](https://github.com/mui/material-ui/blob/v9.5.0/docs/data/material/getting-started/templates/shared-theme/customizations/inputs.tsx): botões de 36 e 40 px, foco de 3 px e campos.
- [feedback.tsx no tag v9.5.0](https://github.com/mui/material-ui/blob/v9.5.0/docs/data/material/getting-started/templates/shared-theme/customizations/feedback.tsx): diálogo com raio 10, alerta e progresso.
- [dataDisplay.tsx no tag v9.5.0](https://github.com/mui/material-ui/blob/v9.5.0/docs/data/material/getting-started/templates/shared-theme/customizations/dataDisplay.tsx): chips, tabelas e ícones.
- [navigation.tsx no tag v9.5.0](https://github.com/mui/material-ui/blob/v9.5.0/docs/data/material/getting-started/templates/shared-theme/customizations/navigation.tsx): navegação, abas e menus.
- [surfaces.tsx no tag v9.5.0](https://github.com/mui/material-ui/blob/v9.5.0/docs/data/material/getting-started/templates/shared-theme/customizations/surfaces.ts): cartões e superfícies.
- [Breakpoints do MUI](https://mui.com/material-ui/customization/breakpoints/), versão 9.5.0: valores customizados em `theme.breakpoints.values`.
- [Grid do MUI](https://mui.com/material-ui/react-grid/), versão 9.5.0: 12 colunas, `spacing` e breakpoints.
- [Text Field do MUI](https://mui.com/material-ui/react-text-field/), versão 9.5.0: variante outlined, `InputAdornment` e senha com mostrar e ocultar.
- [Table do MUI](https://mui.com/material-ui/react-table/), versão 9.5.0: `stickyHeader`, `scope` e acessibilidade.
- [Dialog do MUI](https://mui.com/material-ui/react-dialog/), versão 9.5.0: `maxWidth`, `fullScreen`, `role="alertdialog"` e foco.
- [MUI X Charts](https://mui.com/x/react-charts/), versão 9.18.1: gráficos comunitários.
- [MUI X Date Pickers](https://mui.com/x/react-date-pickers/), versão 9.18.0: adaptadores, localização e campos de data e hora.
- [HTML `dialog`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog): semântica e camada superior para diálogos.
- [Recharts](https://recharts.org/): exceção restrita ao FrequenciBI.

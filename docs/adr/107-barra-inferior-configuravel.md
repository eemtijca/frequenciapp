# ADR-107: botões configuráveis da barra inferior por classe de usuário

## Estado

Aceita.

## Contexto

A barra inferior móvel exibia um conjunto fixo de destinos por papel (`Painel`, `Chamada` e `Chamada Parcial` para administração e coordenação; `Painel` e `Relatórios` para secretaria), além do botão `Mais`. Escolas com rotinas diferentes precisam priorizar atalhos distintos no celular, como `Saídas e Entradas`, `Horários`, `Alunos` ou `Gestão`, sem perder o acesso às demais áreas.

## Decisão

- A coluna anulável `configuracoes.barra_inferior` (`JSONB`) armazena a lista ordenada de até 4 botões configuráveis para cada classe da equipe (`ADMIN`, `COORDENACAO` e `SECRETARIA`). O valor nulo preserva os padrões atuais.
- A administração edita a seleção e a ordem em Gestão, Configurações, Escola, Geral, seção recolhível Barra inferior, dentro do rascunho único e da mesma revisão otimista de `configuracao`.
- Cada classe aceita apenas os destinos permitidos pelas capacidades do próprio papel. O botão `Mais` permanece sempre fixo ao final da barra.
- Recursos opcionais (`Saídas e Entradas` e `Provas`) podem continuar listados na configuração quando desligados; em tempo de execução a interface filtra pelas visões ativas e preserva a preferência ao religar o recurso.
- Sempre que `Painel`, `Chamada` ou `Chamada Parcial` é removido da barra inferior de uma classe, o item aparece automaticamente no grupo Diário da folha Mais para manter todas as telas acessíveis.
- O diretor de turma continua na tela própria sem barra inferior nem folha Mais.
- Cópias antigas sem o campo continuam válidas e a importação não substitui a configuração vigente da barra inferior.

## Consequências

- A migração é aditiva e preserva integralmente o comportamento existente para instalações atuais.
- Nenhuma capacidade de acesso é ampliada: a configuração só reorganiza os atalhos móveis entre destinos já autorizados para cada classe.
- A barra inferior comporta até 5 botões (4 configuráveis mais `Mais`) com rótulos curtos e truncamento seguro em telas de 320 px.

# ADR-111 | Disponibilidade dos professores pelo Google Forms

## Estado

Aceita.

## Contexto

Professores que dividem a semana entre escolas precisam indicar compromissos e deslocamentos. A digitação desses bloqueios pela coordenação exige transcrever muitas respostas. O [planejamento semanal](110-gerador-de-horarios.md) já aceita bloqueios por dia e tempo e distingue a edição do rascunho da publicação.

## Decisão

- A escola distribui um único formulário. A coleta de e-mail verificado é configurada no Forms pela escola. O rascunho passa a aceitar um e-mail único e opcional por professor. O endereço serve apenas à associação com as respostas.
- A administração vincula pelo Google Picker uma planilha exclusiva e escolhe a aba pelo identificador. A conexão da frequência já permite acessar os arquivos escolhidos com o escopo `drive.file`. A administração pode revogar o vínculo separadamente.
- A leitura ocorre a pedido da equipe autorizada. O servidor confere o acesso, a conexão e a origem antes de entregar as respostas. O cabeçalho deve corresponder à semana inteira, com os mesmos dias e intervalos. O navegador recebe apenas os números das linhas, endereços válidos e bloqueios ou indicações de erro.
- A conferência exige uma única resposta completa por e-mail. Os bloqueios selecionados substituem os anteriores após confirmação. A edição segue as mesmas regras de remoção de aulas e revisão de rascunho do fluxo manual.

## Alternativas

A leitura direta pela API do Google Forms exigiria outra autorização da conta da escola. Uma planilha pública exporia os horários dos professores. O uso de nomes para associar respostas traz risco de homônimos.

## Consequências

A administração precisa manter o [modelo do formulário](../operacao.md#importar-disponibilidade-pelo-google-forms) alinhado à semana da escola e controlar quem pode editar o arquivo. O aplicativo não consegue atestar as configurações de coleta ou a autoria de uma linha editada na planilha. Os e-mails cadastrados acompanham as cópias de segurança do planejamento. A escola mantém o controle das respostas originais no Google.

# ADR-105: Folha de frequência em A4 paisagem

- Status: aceita
- Data: 2026-12-02
- Substituído em parte pelo [ADR-114](114-telas-com-menos-passos.md): as saídas da Grade ficam na janela Exportar.

## Contexto

A coordenação pediu uma folha de frequência para impressão, em A4 paisagem, com o brasão da EEMTI José Cláudio de Araújo, uma marca por dia e destaque dos desistentes. O relatório detalhado da [ADR-084](084-relatorio-pdf-da-grade.md) continua necessário: ele explica aulas e justificativas em A4 retrato e não cabe no mesmo desenho.

A folha precisa nascer do mesmo retrato da Grade. Montá-la só com os dados já carregados na tela repetiria o risco de retrato costurado que a ADR-084 afastou. O modelo guardava as ocorrências de F, FJ e S, mas não dizia em quais dias a marca é P e em quais a célula fica vazia.

## Decisão

- A Grade oferece dois downloads. O relatório detalhado permanece em A4 retrato, com o mesmo conteúdo. A folha de frequência sai em A4 paisagem.
- Os dois usam `GET /api/relatorios/grade/retrato`, o diálogo protegido da [ADR-031](031-downloads-protegidos.md) e o registro `relatorio` com o hash do retrato.
- Cada aluno do modelo ganha `marcas`, na mesma ordem de `dias`, com `P`, `F`, `FJ`, `S` ou vazio. O hash do retrato passa a cobrir essas marcas. O relatório detalhado não as desenha.
- A folha é desenhada no navegador com `jspdf` e `jspdf-autotable`, carregados sob demanda. O brasão fica em `public/brasao-escola.png` e entra no PDF quando o navegador consegue lê-lo.
- Um mês típico, com até cerca de 43 alunos e os dias do período, cabe em uma página. Períodos mais longos repetem o cabeçalho em páginas novas, sem cortar colunas nem quebrar o nome do aluno.
- A marca S aparece na célula e na legenda quando o período tem presença parcial.
- O nome interno do ZIP da folha é `folha.pdf` e o externo é `frequenciapp-folha.zip`. O relatório detalhado mantém `relatorio.pdf` e `frequenciapp-relatorio.zip`.

## Alternativas

- Segunda rota de retrato: rejeitada. A transação e o hash já existem. Uma leitura a mais aumentaria a chance de os dois PDFs divergirem.
- Tratar dia sem ocorrência como presença: rejeitado. Dia sem frequência ficaria igual a presença.
- PDF no servidor: rejeitado pelos mesmos motivos da ADR-084.
- Incluir a folha no service worker: rejeitado. O desenho depende do retrato, que não é cacheado, e o brasão só é necessário na hora do download.

## Consequências

- O hash de um retrato novo não coincide com o hash que o modelo anterior produziria para os mesmos fatos, porque `marcas` entra no recibo. Retratos já auditados continuam válidos como recibo do arquivo baixado na época.
- A folha mostra o código curto e o instante no cabeçalho e o hash completo no rodapé.
- Sem o arquivo do brasão, a folha sai com o cabeçalho textual.
- Dias sem frequência permanecem em branco. O período da Grade inclui os dias civis pedidos, não apenas os dias com chamada.
- Não há nome de escola no cadastro. O cabeçalho usa o nome institucional da EEMTI José Cláudio de Araújo, como na folha aprovada.
- O PDF não é marcado para acessibilidade. A Grade continua sendo a via acessível.

## Referências

- ADR-084, retrato consistente e relatório em PDF da Grade.
- ADR-031, downloads protegidos.

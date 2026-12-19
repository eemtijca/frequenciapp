# ADR-092: manutenção protegida em Go para a instalação Compose

## Estado

Substituída pela [ADR-100](100-manutencao-minima-em-tres-modulos.md). O módulo Go de manutenção descrito nesta ADR foi removido do repositório; a direção vigente é a manutenção mínima em três módulos (`agenda/`, `manutencao/` e `backup-planilhas/`).

## Contexto

A manutenção auto-hospedada ainda depende de scripts Bash e Node para diagnóstico, backup, restauração, atualização e retenção. A instalação precisa de uma rotina única, com seleção autenticada, trava operacional, journal durável e observação independente antes de qualquer efeito. Ao mesmo tempo, uma substituição ampla demais aumentaria o risco de interromper a operação antes de as provas de adoção estarem concluídas.

O [ADR-071](071-agendas-independentes-e-timeout.md) separa as rotinas da agenda. O [ADR-090](090-rota-da-prova.md) e o [ADR-091](091-geografia-auto-hospedada.md) mantêm serviços opcionais fora do caminho padrão. Esta decisão segue a mesma direção: a manutenção em Go existe, é ensaiada e fica sem autoridade de escrita até que a adoção seja comprovada.

## Decisão

- A manutenção nova vive em `infra/servidor/manutencao`, em Go, com módulo próprio. O binário de diagnóstico lê retratos exportados e não abre conexão com o alvo. O supervisor protegido é uma entrada one-shot separada, sem configuração escolhida por argumento ou ambiente.
- A seleção de gerações, a autoridade operacional e o diagnóstico são separados. A entrada estável recebe uma autoridade nula nesta entrega; sem prova independente, qualquer escrita responde `autoridade_nao_comprovada`.
- O supervisor não é instalado, o timer não é criado e os modelos systemd permanecem inativos. Os pontos de entrada Bash e Node continuam no repositório durante a transição.
- A cópia cifrada, a restauração, o transporte local/Dropbox e a retenção ficam disponíveis como bibliotecas e ensaios opt-in. O supervisor estável não lê a configuração de age, ambiente ou Dropbox nesta entrega.
- O journal, os pins, os recibos e os formatos persistidos são preservados. A intenção é gravada antes do efeito; uma perda de autoridade depois da intenção deixa pendência para conciliação e não repete a operação.
- A replicação de validação usa PostgreSQL 17, GPG ou age, Engine privado descartável e dados sintéticos. O CI fixa Go 1.26.11 e executa a matriz de troca, preparo de DDL, transição de DDL e troca com DDL. Os ensaios que exigem contato cgroup, DDL manual e ciclos completos são opt-in.
- A ativação futura exige prova independente de revogação persistente dos escritores legados, continuidade do journal, drenagem dos processos, janela e dia civil, além de autorização separada. Nenhum resultado de ensaio descartável autoriza adoção em produção.

## Alternativas

- Manter apenas o caminho Bash/Node: reduz o escopo imediato, mas preserva os problemas de autoridade, journal e observação que motivaram a entrega.
- Substituir todos os scripts de uma vez: encurta a transição, mas elimina a ponte antes de a adoção estar qualificada e aumenta o risco de interrupção.
- Um único binário com diagnóstico e escrita: simplifica o empacotamento, mas mistura as autoridades que o desenho quer separar.
- Deixar a manutenção apenas como documentação: evita a superfície nova, mas não permite ensaiar o contrato nem preparar a retirada do legado.

## Consequências

### Positivas

- A instalação ganha um núcleo Go testável, com journal, trava e recusas explícitas, sem alterar o caminho operacional atual.
- O diagnóstico pode ser exercitado sem escrever no alvo.
- A matriz hospedada cobre os caminhos de troca e DDL com Engine e PostgreSQL descartáveis.
- A retirada do legado fica condicionada a provas, não a uma troca cega.

### Negativas e riscos

- A entrega adiciona uma superfície grande e inativa, com custo de revisão e manutenção.
- Os ensaios opt-in não substituem a qualificação em uma instalação real.
- A ativação exige um provisionador confiável, uma chave de seleção, revogação persistente e drenagem comprovada.
- O caminho de cópia ainda não está ligado ao supervisor estável; a exposição de age, ambiente e Dropbox fica para uma etapa posterior.

## Testes

- `go test ./...` no módulo de manutenção, com testes de recusa de identidade, permissão, symlink, hardlink, FIFO e journal.
- A matriz `Servidor` em Compose descartável para `troca`, `preparo-ddl`, `transicao-ddl` e `troca-ddl`.
- Ensaios opt-in em PostgreSQL 17 para restauração Go e legada, despacho protegido, retenção e dois backups com gerações assinadas.
- Os testes não usam dados reais de alunos, segredos operacionais ou chaves reais.

## Referências

- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [Controlador de manutenção](../controlador-manutencao.md)
- [Backup do servidor](../backup-servidor.md)

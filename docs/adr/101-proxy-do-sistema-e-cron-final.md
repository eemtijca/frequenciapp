# ADR-101: proxy do sistema e instalação do cron final

## Estado

Proposta.

## Contexto

Um servidor pode hospedar outros sites atrás de Caddy ou Nginx nativo. O instalador precisa funcionar nesse ambiente sem competir por portas nem exigir uma sobreposição particular fora do checkout. A composição autossuficiente continua válida para hosts sem proxy prévio.

O cron final do Go já aceita um par ativo. Na instalação limpa, é preciso estabelecer a identidade, publicar o par e conferir o primeiro backup sem agendar o produtor de transição. Instalações existentes também precisam operar o par e a agenda sem reaplicar a pilha nem reutilizar registros de outra instalação.

## Decisão

- Oferecer uma sobreposição versionada para `sistema`, com a única porta do app publicada em `127.0.0.1`. O proxy do host mantém a autoridade sobre TLS, virtual hosts e renovação. O banco não ganha publicação; `container` permanece padrão.
- Exigir seleção explícita de modo. O instalador não escolhe uma nova autoridade com base em um pacote instalado nem altera a configuração global do proxy.
- Permitir instalação limpa no perfil simples com `--estagio-cron final`. Publicar o par Go depois da partida e da saúde da pilha; conferir conjunto, manifesto e membro antes da agenda.
- Separar publicação do par e publicação do cron na adoção. Conferir projeto, arquivos de ambiente, identidade, configuração de `db`, cluster e histórico por leitura. Usar caminhos por projeto e não executar migrações ou recriar serviços.
- Iniciar a agenda nova com atualização e migrações automáticas desligadas. O instalador não remove crontabs anteriores. Com montagem de backup declarada, o executor a confere antes de produzir.
- Preservar os perfis e as receitas legadas durante a transição. A [ADR-100](100-manutencao-minima-em-tres-modulos.md) continua definindo observação e recuperação dos formatos históricos antes da retirada.

## Alternativas

- Gerar um Compose por servidor: cria receitas privadas divergentes e enfraquece a conferência da origem dos arquivos.
- Detectar e reconfigurar o proxy do host sem autorização: pode tomar as portas ou romper os outros sites.
- Reusar `aplicar` para adotar uma pilha em serviço: amplia o escopo para banco, contêineres e estado sem necessidade.

## Consequências

- No modo sistema, o operador prepara o virtual host e verifica HTTPS, sondas e o bloqueio público de `/api/metricas`.
- Renderizar o Compose ou ler a agenda não prova execução do cron nem restauração. Instalação limpa e adoção têm provas diferentes.
- Suporte ao formato legado não autoriza dois produtores simultâneos nem converte o acervo existente.

# Serviços geográficos auto-hospedados

Este guia descreve a pilha Compose opcional de rotas e busca de endereços. O FrequenciApp usa as APIs existentes do OSRM e do Nominatim. O pacote não altera o banco escolar, a fila, o proxy público ou o instalador.

## Preparar uma geração

Use Docker Engine e Compose com suporte a bridges internas em modo `isolated`. A receita pressupõe que o cliente Docker, os arquivos e o daemon estão na mesma máquina. Use um sistema de arquivos dedicado, com cota definida pelo operador e espaço para manter duas gerações. O piso de espaço do preparador não substitui uma cota. Não use o armazenamento do banco escolar, o contexto de build ou a árvore Git para guardar os índices.

Escolha um extrato público com cobertura de todas as origens, paradas e vias que ligam esses pontos. Um extrato como o [Nordeste da Geofabrik](https://download.geofabrik.de/south-america/brazil/nordeste.html) não é requisito. O perfil `car` do OSRM sugere trajetos para carro, não certifica restrições do ônibus. O roteador pode ajustar um ponto à via mais próxima, inclusive perto da borda do extrato. Avalie locais representativos antes do uso.

Obtenha o PBF fora dos contêineres de atendimento. Registre fonte, data e SHA-256 e compare com o checksum publicado quando disponível. A receita fixa as imagens do [OSRM](https://github.com/Project-OSRM/osrm-backend) e do [Nominatim empacotado pela MediaGIS](https://github.com/mediagis/nominatim-docker); o Nominatim usa PostgreSQL 16/PostGIS em diretório próprio e só aceita conexões locais por socket. Confira os pins em `compose.preparo.yml` e obtenha as imagens na janela aprovada antes do preparo. A execução de importação não usa rede ou serviços públicos e não efetua pull no meio da operação.

```bash
bash scripts/servidor/geografia/preparar.sh "$PBF" "$SHA256" "$ORIGEM_HTTPS" "$DATA_DO_EXTRATO" "$GERACAO_NOVA" "$MEMORIA_GIB" "$PRAZO_MINUTOS"
```

`GERACAO_NOVA` é um caminho absoluto que não existe, sob um diretório dedicado já criado pelo operador. Os dois importadores rodam em série, com limite de duas CPUs, memória e prazo por etapa. Sucesso produz `manifesto.txt`, com o perfil, os pins, a identidade do extrato e o identificador gravado nos dois índices. Não misture diretórios entre gerações. Ao mudar os pins ou o formato, prepare outra geração; o identificador é uma proteção contra trocas acidentais, não uma assinatura dos índices. Se houver falha, o diretório fica preservado sem manifesto de conclusão. Não use essa geração nem a reutilize como destino. Dimensione o extrato regional em ambiente separado antes de compartilhar uma máquina com o banco escolar. Meça pico de memória, pressão de I/O, espaço e latência.

## Iniciar a pilha privada

Mantenha `geografia.env` e os certificados fora do repositório. Use `infra/servidor/geografia/geografia.env.example` como ponto de partida. `GEO_DADOS` aponta para a geração concluída. Providencie um certificado para `GEO_HOST`, com a cadeia necessária. A chave só chega ao proxy, por montagem somente para leitura; deixe-a legível para o UID/GID `65532` no contêiner do proxy, sem torná-la pública. `GEO_CA` contém apenas os certificados públicos confiáveis para o Node do app. O pacote não emite certificados, não altera a confiança do host e não desabilita verificação TLS.

Use uma rede privada exclusiva para o app e o proxy geográfico. Crie e confira essa rede antes da subida; um nome sem confirmação de membros e configuração não comprova isolamento:

```bash
(
  set -euo pipefail
  docker network create --driver bridge --internal \
    --opt com.docker.network.bridge.gateway_mode_ipv4=isolated "$GEO_REDE"
  compose=(docker compose --env-file "$GEO_ENV" -p "$GEO_PROJETO" -f infra/servidor/geografia/compose.yml)
  "${compose[@]}" config --format json | node scripts/servidor/geografia/verificar.mjs "$PROJETO_APP"
  "${compose[@]}" up -d --pull never
)
```

Use um nome de projeto exclusivo. O `Caddyfile` versionado não contém segredos e deve ser legível pelo UID/GID `65532`, inclusive em cópias preparadas com umask restritiva. Nenhum serviço novo publica portas no host. Na rede dos motores só entram o proxy e os dois motores. Verifique que as redes são internas e que nenhum contêiner de atendimento tem rota de saída, portas publicadas ou montagens do banco escolar. O runtime serve o grafo e o banco já preparados; não reimporta dados na partida. O proxy limita o acesso às rotas HTTP que o aplicativo usa e não grava URLs ou consultas. Para verificar a pilha, faça consultas de locais públicos ou de uma massa sintética com validação TLS, a partir de um cliente autorizado na rede dedicada. Confira as duas matrizes, o traçado e um endereço conhecido no extrato. Motor ou proxy em execução não prova que a consulta funciona.

## Conectar, atualizar e desativar

Só depois de validar a pilha, acrescente `infra/servidor/geografia/compose.app.yml` ao final da composição do FrequenciApp. Use a mesma configuração de `GEO_HOST`, `GEO_REDE` e `GEO_CA` na interpolação. Repita o pipeline `config ... | node ...` com a composição geográfica efetiva imediatamente antes de ligar o app ou trocar sua rede, sem alterar os arquivos ou contexto Docker entre a checagem e o uso. Se falhar, pare. Confira também o Compose efetivo do app: a rede externa e o hostname devem coincidir com os da pilha conferida; apenas o app recebe `OSRM_URL`, `NOMINATIM_URL`, a CA pública e a rede nova. A conexão com o PostgreSQL escolar, redes e volumes existentes não devem mudar. O processo Node lê a CA na partida. Siga o procedimento de reconfiguração aprovado para a instalação; não combine esta troca com migrações nem reaplique o instalador por inferência. Esta receita não qualifica a transição do controlador ou do atualizador protegido. Se o procedimento suportado não estiver definido e ensaiado para a instalação, mantenha a integração desligada.

Valide uma rota e uma busca no aplicativo, usando pontos públicos, dentro do prazo de 8 segundos por chamada. Sem OSRM o cálculo indica estimativa em linha reta; sem Nominatim a busca não fica disponível. As chamadas geográficas são feitas pelo servidor, sem envio das coordenadas ou da busca a APIs públicas. As imagens do mapa de fundo conservam o fluxo documentado na [ADR-086](adr/086-mapa-openstreetmap-para-locais-de-prova.md). Preserve a [atribuição e a licença dos dados do OpenStreetMap](https://www.openstreetmap.org/copyright).

Para trocar os índices, prepare outra geração e valide-a com projeto, rede, nome e certificado distintos, antes de mudar o aplicativo. Para retornar, reaponte o app à composição anterior e valide novamente; não descarte os índices anteriores até concluir o aceite. Para desativar, retire a sobreposição geográfica e deixe as duas URLs vazias pelo procedimento da instalação. Antes de recriar o app da mesma revisão, confira que o Compose efetivo mantém `MIGRAR_NA_PARTIDA=false` nessa operação e preserva rede, banco, imagem, volumes e política de bootstrap. Nunca use esse seletor para implantar outra revisão ou contornar o atualizador protegido. Se a instalação não tiver uma transição qualificada, não aplique o Compose diretamente. Uma parada da pilha geográfica não deve incluir serviços ou volumes do aplicativo.

## Ensaio sintético no GitHub Actions

O workflow `Servidor` usa uma VM hospedada pelo GitHub para importar os dois índices com imagens fixadas por digest e exercitar a API autenticada do FrequenciApp. O job constrói a imagem localmente, sem publicá-la, e não recebe credenciais de produção nem dados escolares. A massa usa o recorte versionado e um PostgreSQL descartável. O ensaio troca e desativa a integração recriando apenas o app e confere o histórico de migrações antes e depois. Esse ensaio não qualifica o controlador protegido de uma instalação existente.

<!-- Define o contrato do observador físico e os limites da prova sintética. -->

# Observação física do Docker Engine

`Observar(ctx, Esperado)` é somente leitura e não implementa `implantacao.Runtime`. Recebe a identidade esperada de uma autoridade administrativa independente, nunca dos próprios `inspect` que vai conferir. Retorna um retrato mínimo ou erro com retrato zero. Não executa Docker CLI, não recebe comandos ou URLs, não usa variáveis de ambiente do cliente Docker e não entrega corpos brutos, variáveis do app ou credenciais.

- O socket explícito deve ter caminho canônico sem symlinks. Cada conexão confere tipo, UID, dispositivo e inode; usa o descritor fixado e exige o mesmo UID do peer antes de enviar HTTP. O caminho é conferido também no fechamento. Não há socket padrão; não use o alias `/var/run` quando ele for um symlink. O chamador deve obter e proteger a pinagem e controlar os escritores concorrentes. Os GETs não formam um snapshot atômico.
- Usa as rotas GET de `/v1.47` para `info`, lista filtrada por projeto com `all=1`, inspeção de contêineres, imagens e redes. O cabeçalho `API-Version` é o máximo anunciado pelo servidor e pode ser superior à versão da rota. Não segue redirects, não usa proxy e impõe prazo total, prazo de cabeçalho e limites de cabeçalho, corpo e inventário. Respostas incompletas, ambíguas ou malformadas não produzem retrato.
- Confere ID do daemon e raiz informada pelo Engine, instância única por serviço esperado e projeto, IDs completos, estado `running` e `StartedAt`. Recusa recursos Compose avulsos, órfãos ou parados, inclusive duplicatas paradas. App e db não podem ter portas publicadas ou atalhos de rede. O app não tem montagens e deve estar `healthy` no Engine, com a revisão, a imagem e as guardas de migração e bootstrap conferidas. O db tem exatamente a montagem local persistente adotada. As imagens locais do app e da candidata não podem declarar volumes; a candidata é conferida pela referência completa por digest e pelo ID esperado, que podem ter hashes diferentes.
- O perfil é deliberadamente restrito: redes bridge locais com endereços IPv4, configuração e membros cruzados entre o inspect de cada contêiner e o inspect independente da rede. Rede, nome do contêiner, endpoint, IP/prefixo e MAC precisam coincidir; peers não adotados, redes extras e outro anúncio do nome `db` nas redes do app são recusados. O resultado inclui os IPs observados para app e db na rede esperada, não uma autorização geral para discar serviços.

## Integração ainda necessária

O futuro adaptador de `Runtime.Observar` deve montar `Esperado` sob a trava a partir da autoridade adotada e da evidência da imagem, não da candidata nem do retrato. Antes da troca, fixe também ID e instante de partida do app antigo. Depois, o app pode não ter ID prévio, mas a integração deve exigir um novo ID e conservar o daemon, as redes e os demais serviços, com seus instantes de partida.

`Esperado.Qualificacao` acrescenta a conferência da imagem do db, de pins independentes para `Config` e `HostConfig` do app e db e do destino das URLs PostgreSQL do app. Use [o retrato de qualificação](../retratoapp/README.md) para compor essas leituras com PostgreSQL e saúde HTTP. A correspondência dos pins aos modelos selados e aos defaults atestados da imagem pertence à autoridade. Este pacote não atesta bytes OCI, IPAM, DNS em execução nem o endpoint usado pelo pool do app. Não há mudança em CLI, partidas ou diário.

`HostnameAppAutomatico` é opt-in no contrato protegido. A autoridade só o habilita para a imagem e o modelo que não definem hostname; o plano restrito do app rejeita a chave `hostname`. O esperado do `Config` do app usa a chave `Hostname` com valor vazio. O observador exige primeiro que o valor vivo seja exatamente os 12 primeiros caracteres do ID completo do próprio app, como no [padrão do Moby](https://github.com/moby/moby/blob/645f1c4c50c2d98934d5b099d65811f0f0e71129/daemon/container.go#L123-L132), e só então substitui esse campo por vazio para conferir o hash. Todos os demais campos, o `Config` do banco e os dois `HostConfig` continuam conferidos.

## Prova local

```bash
cd infra/servidor/manutencao
GOTOOLCHAIN=local go test -count=1 ./internal/observador
```

O teste usa `net.ListenUnix` e `http.Server` reais em diretório temporário privado, com respostas sintéticas versionadas. Exercita o caminho completo e recusas de identidade, topologia, imagem, socket, HTTP, JSON e cancelamento. Não depende de Docker, de PostgreSQL ou de uma porta TCP. A prova vale para o transporte Unix e para o contrato representado pelas respostas; não é um ensaio contra daemon real nem uma qualificação de implantação.

<!-- Contrato local do núcleo de seleção de gerações do supervisor. -->

# Seleção de gerações

`geracoes` é um pacote interno Go para Linux. Seleciona o motor de manutenção em uma raiz privada e durável, sem dar acesso produtivo ao binário, acessar rede, Docker ou PostgreSQL, nem escrever no estado operacional. Não é uma CLI nem o serviço de manutenção.

## Confiança e prova

- `Abrir` recebe a raiz, a política local e um `Probador` obrigatório e confiável. O alvo, o contrato de estado e a chave pública Ed25519 são fixados pela entrada estável. A chave privada fica fora do supervisor. A raiz deve pertencer ao UID efetivo, ter modo `0700` e estar em caminho protegido. O arquivo regular privado `trava` é provisionado uma vez e não deve ser trocado ou removido.
- A assinatura destacada, nos 64 bytes brutos, cobre a saída exata de `json.Marshal(Manifesto)`: `formato: 1`, `papel: "motor-manutencao"`, `alvo`, `contrato`, `versao` e `sha256`, nessa ordem. O valor de `sha256` é hexadecimal minúsculo e cobre o binário não vazio, limitado a 64 MiB. A versão é um inteiro positivo crescente. O pacote não define descoberta, distribuição ou rotação de chaves.
- `Inicializar` ensaia a primeira geração; `Promover` só admite uma versão acima do piso persistido. Ambos entregam ao `Probador` os bytes conferidos e cópias dos manifestos. O chamador confiável ainda precisa prover sandbox, prazo e verificação de saúde e compatibilidade nos dois sentidos, sem dar acesso de escrita à candidata. A igualdade do número de contrato é uma guarda, não uma prova autônoma de compatibilidade.

## Publicação e retorno

1. Sob a mesma trava, conferir a ativa e a release, preservar os bytes da candidata por SHA-256 e gravar a intenção com o novo piso. Cada publicação escreve em temporário no mesmo diretório, sincroniza o arquivo, renomeia e sincroniza o diretório. A raiz exige um sistema de arquivos local que ofereça essas garantias.
2. Ensaiar a candidata sem torná-la ativa. Prova recusada limpa a intenção e mantém a seleção anterior. Prova aceita só publica depois de reconferir a candidata e a ativa: um único `selecao.json` passa a registrar nova ativa, geração de retorno e piso, sem intenção pendente.
3. Após interrupção ou erro de publicação, `Recuperar` relê sob a trava. Se houver intenção sem confirmação, descarta a intenção sem refazer a prova. Se a troca foi publicada, confere a ativa registrada. Em ambos os casos conserva o piso. `Estado` permite diagnóstico sem adquirir a trava e não autoriza partida. `Selecionada` recusa intenção pendente e só fornece cópia dos bytes autenticados de uma ativa confirmada; não concede autoridade para lançamento após soltar a trava.
4. `Reverter` verifica a anterior registrada e seleciona somente essa geração, mesmo que o binário ativo esteja danificado. Não reduz o piso, não alterna de volta para a geração substituída e não apaga binários, journal, pins, evidências ou dados. Se a anterior falhar na conferência, não altera a seleção. O piso protege contra reaplicação pelo fluxo normal, não contra perda ou restauração administrativa da própria raiz.

## Diagnóstico executado sem acesso produtivo

`ProvaDiagnosticoLinux` executa o subcomando de diagnóstico de um ELF autossuficiente via Bubblewrap, como usuário sem privilégios. Só os bytes conferidos e um retrato sintético montado somente leitura entram no namespace, além de `/proc`, `/dev` e `/tmp` isolados. O observador exige código de saída e relatório exatos tanto para journal vazio como para operação incerta. Prazo e saída são limitados. A prova não é uma autorização para iniciar operações: ainda faltam o ensaio do contrato de escrita nos dois sentidos, limites de cgroup e a adoção do ponto de entrada protegido.

`TestSelecaoComMotorRealEmSandbox` é opt-in via `FREQUENCIAPP_PROVA_GERACOES_QA`. Usa dois builds estáticos do diagnóstico e um ELF de controle que não implementa o contrato, em uma raiz de ensaio privada. O recorte não instala o supervisor, não adota a trava operacional legada nem prova a partida do serviço. A prova de interrupção usa `SIGKILL` antes da publicação e depois de ela retornar; isso não simula perda de energia física nem falha do armazenamento.

## Retomada entre gerações em processos reais

Execute `bash internal/geracoes/ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO` a partir do módulo. O script requer Linux com Bubblewrap e Go 1.26, executa sem root, compila sem rede e grava os logs e códigos de saída em uma pasta nova no scratch. O build normal não inclui as ações de ensaio.

`TestRetomadaEntreGeracoesAssinadasQA` assina dois ELFs distintos e só executa os bytes autenticados da seleção. A primeira geração registra uma tentativa pelo motor Go, escreve um efeito descartável e morre por `SIGKILL` com a tentativa ainda pendente. A segunda lê o mesmo journal via `status-go`, reconhece o mesmo inode de trava e recusa nova execução. A retomada não tem acesso ao aplicador. Um testemunho com outro hash não encerra a tentativa; a observação conferida pelo supervisor de ensaio e montada somente leitura permite registrar um único desfecho vinculado à intenção original. Ao retornar, a primeira geração lê esse desfecho sem alterar journal, trava, pin ou evidência. Bytes trocados e uma candidata assinada sem o diagnóstico esperado não assumem a seleção.

A seleção e os aplicadores usam apenas dados de ensaio. O namespace do motor não tem rede externa, socket Docker, configuração do host nem PostgreSQL. O aplicador e o observador têm montagens distintas. A autoridade legada é sintética, e o `SIGKILL` seguido da espera pelo processo comprova quiescência apenas desse aplicador, que não delega efeitos. O ensaio não integra `retomar` à entrada estável, não qualifica a prova de efeitos de Docker ou do banco e não comprova a exclusão de escritores legados em produção.

## Dois disparos sem intervenção

O mesmo runner executa `TestDoisDisparosComSelecaoIndependenteQA`. A cada disparo, o supervisor de ensaio reabre a seleção protegida e executa somente os bytes autenticados, em um novo namespace. Uma chave Ed25519 efêmera assina as duas gerações distintas; nem a chave nem a raiz de seleção são montadas no motor. A segunda geração substitui a primeira após a sonda independente. Uma terceira, assinada mas incompatível, não toma a seleção.

Os dois processos usam o mesmo inode de trava operacional e journal, sem sobreposição ou intervenção humana. Um observador externo confere os efeitos em arquivo sintético e a intenção persistida sob a trava, exige a recusa de um disparo concorrente e entrega um testemunho por montagem somente leitura. O journal termina com duas operações distintas, ligadas aos respectivos testemunhos, sem reescrever o primeiro desfecho. Este recorte não configura um agendador ou inicia um backup real. A recusa de escrita da entrada estável sem prova permanece coberta pelo [ensaio do lançador](../lancador/README.md).

O [coordenador de backup](../ciclomanutencao/README.md) mantém a trava de seleção e refaz a autenticação e o diagnóstico da ativa via `SobAtivaDiagnosticada` antes de recorrer à autoridade de operação. Seu ensaio tem efeitos reais em PostgreSQL descartável; a release selecionada só é executada para diagnóstico, sem acesso ao banco.

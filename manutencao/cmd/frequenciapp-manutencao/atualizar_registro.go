// Journal durável, estado bloqueado e persistência da referência de imagem da atualização.
package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

var regexTokenTransacao = regexp.MustCompile(`^[a-f0-9]{32}$`)
var regexBancoScratch = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,45}-restore-[0-9a-f]{8}$`)

const (
	estadoTransacaoEmAndamento = "em_andamento"
	estadoTransacaoBloqueada   = "bloqueada"
	estadoTransacaoAplicada    = "aplicada"
	estadoTransacaoRevertida   = "revertida"
	estadoTransacaoConciliada  = "conciliada"
	estadoTransacaoRetida      = "retida"
)

type instanciaSubida struct {
	ID        string `json:"id"`
	StartedAt string `json:"startedAt,omitempty"`
}

type evidenciaSubida struct {
	Tentativa  string            `json:"tentativa,omitempty"`
	Servico    string            `json:"servico"`
	IniciadaEm string            `json:"iniciadaEm"`
	Instancias []instanciaSubida `json:"instancias"`
}

type backupTransacao struct {
	Conjunto         string `json:"conjunto"`
	ManifestoSha256  string `json:"manifestoSha256"`
	RemotoConfirmado bool   `json:"remotoConfirmado"`
	Confirmacao      string `json:"confirmacao,omitempty"`
}

type destinoMigrador struct {
	Host    string `json:"host"`
	Banco   string `json:"banco"`
	Usuario string `json:"usuario"`
	Schema  string `json:"schema"`
}

type eventoRecuperacao struct {
	Tipo             string `json:"tipo"`
	Conjunto         string `json:"conjunto,omitempty"`
	Origem           string `json:"origem,omitempty"`
	ManifestoSha256  string `json:"manifestoSha256,omitempty"`
	MembroSha256     string `json:"membroSha256,omitempty"`
	RemotoConfirmado bool   `json:"remotoConfirmado,omitempty"`
	BancoRestaurado  string `json:"bancoRestaurado,omitempty"`
	OidRestaurado    uint32 `json:"oidRestaurado,omitempty"`
	Em               string `json:"em"`
	Executor         string `json:"executor"`
}

type registroAtualizacao struct {
	Esquema                int                 `json:"esquema"`
	Estado                 string              `json:"estado"`
	Motivo                 string              `json:"motivo,omitempty"`
	Mensagem               string              `json:"mensagem,omitempty"`
	Id                     string              `json:"id"`
	PlanoHash              string              `json:"planoHash"`
	CriadoEm               string              `json:"criadoEm"`
	AtualizadoEm           string              `json:"atualizadoEm"`
	Executor               string              `json:"executor"`
	Canal                  string              `json:"canal"`
	Tag                    string              `json:"tag,omitempty"`
	Referencia             string              `json:"referencia,omitempty"`
	Atual                  estadoAtual         `json:"atual"`
	Candidato              candidatoPreparado  `json:"candidato"`
	MigracoesNovas         []string            `json:"migracoesNovas"`
	MigracaoTarefa         string              `json:"migracaoTarefa,omitempty"`
	MigradorNaoDespachado  bool                `json:"migradorNaoDespachado,omitempty"`
	WorkerEsperado         bool                `json:"workerEsperado"`
	DestinoMigrador        destinoMigrador     `json:"destinoMigrador"`
	LedgerAnterior         []ledgerEntrada     `json:"ledgerAnterior"`
	LedgerEsperado         []ledgerEntrada     `json:"ledgerEsperado"`
	LedgerFingerprint      string              `json:"ledgerFingerprint,omitempty"`
	HashLogMigracao        string              `json:"hashLogMigracao,omitempty"`
	Backup                 backupTransacao     `json:"backup"`
	Eventos                []eventoRecuperacao `json:"eventos,omitempty"`
	Fase                   string              `json:"fase,omitempty"`
	Subida                 *evidenciaSubida    `json:"subida,omitempty"`
	EstadoLauncherExistia  bool                `json:"estadoLauncherExistia"`
	EstadoLauncherAnterior []byte              `json:"estadoLauncherAnterior,omitempty"`
	EnvComposeLinhas       map[string][]string `json:"envComposeLinhas,omitempty"`
	EnvOperacaoLinhas      map[string][]string `json:"envOperacaoLinhas,omitempty"`
	Decisao                string              `json:"decisao,omitempty"`
	Evidencias             []string            `json:"evidencias,omitempty"`
	Operador               string              `json:"operador,omitempty"`
}

func caminhoTransacaoAtualizacao(cfg *config) string {
	return filepath.Join(cfg.DiretorioEstado, "transacao-atualizacao.json")
}

func caminhoEstadoAtualizacao(cfg *config) string {
	return filepath.Join(cfg.DiretorioEstado, "estado-atualizacao.json")
}

func agoraUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func novoIdTransacao() (string, error) {
	dados := make([]byte, 16)
	if _, err := rand.Read(dados); err != nil {
		return "", novaFalha(codigoOperacional, "falha_operacional", "Não foi possível gerar o identificador da transação.")
	}
	return fmt.Sprintf("%x", dados), nil
}

func lerRegistroAtualizacao(caminho string) (*registroAtualizacao, []byte, error) {
	var reg registroAtualizacao
	dados, err := lerJSONPrivado(caminho, limiteManifestoBytes*4, &reg)
	if err != nil {
		return nil, nil, err
	}
	if err := validarRegistroAtualizacao(&reg); err != nil {
		return nil, nil, err
	}
	return &reg, dados, nil
}

func bancoScratchValido(nome string) bool {
	return len(nome) <= 63 && regexBancoScratch.MatchString(nome)
}

func validarRegistroAtualizacao(reg *registroAtualizacao) error {
	if reg.Esquema != 1 || !regexTokenTransacao.MatchString(reg.Id) || !validarSha256(reg.PlanoHash) ||
		(reg.Estado != estadoTransacaoEmAndamento && reg.Estado != estadoTransacaoBloqueada && reg.Estado != estadoTransacaoAplicada &&
			reg.Estado != estadoTransacaoRevertida && reg.Estado != estadoTransacaoConciliada && reg.Estado != estadoTransacaoRetida) {
		return novaFalha(codigoRecusa, "formato_invalido", "O registro da transação de atualização é inválido.")
	}
	if _, err := time.Parse(time.RFC3339, reg.CriadoEm); err != nil {
		return novaFalha(codigoRecusa, "formato_invalido", "O instante de criação da transação é inválido.")
	}
	if _, err := time.Parse(time.RFC3339, reg.AtualizadoEm); err != nil {
		return novaFalha(codigoRecusa, "formato_invalido", "O instante de atualização da transação é inválido.")
	}
	if !regexRevisao.MatchString(reg.Atual.Revisao) || !regexRevisao.MatchString(reg.Candidato.Revisao) ||
		reg.Candidato.Esquema != 1 || (reg.Candidato.Canal != "release" && reg.Candidato.Canal != "main") ||
		!origemValida(reg.Candidato.Imagem, reg.Candidato.Revisao) || !origemValida(reg.Candidato.ImagemBackup, reg.Candidato.Revisao) {
		return novaFalha(codigoRecusa, "formato_invalido", "As identidades de imagem da transação são inválidas.")
	}
	if err := validarNomeConjunto(reg.Backup.Conjunto); err != nil || !validarSha256(reg.Backup.ManifestoSha256) {
		return novaFalha(codigoRecusa, "formato_invalido", "O backup da transação é inválido.")
	}
	if reg.LedgerFingerprint != "" && !validarSha256(reg.LedgerFingerprint) {
		return novaFalha(codigoRecusa, "formato_invalido", "O fingerprint do ledger da transação é inválido.")
	}
	if reg.HashLogMigracao != "" && !validarSha256(reg.HashLogMigracao) {
		return novaFalha(codigoRecusa, "formato_invalido", "O hash do log da migração é inválido.")
	}
	if reg.Subida != nil {
		if !regexServico.MatchString(reg.Subida.Servico) ||
			len(reg.Subida.Servico) > 128 {
			return novaFalha(codigoRecusa, "formato_invalido", "O serviço da evidência de subida é inválido.")
		}
		if reg.Subida.Tentativa != "" && !regexTokenTransacao.MatchString(reg.Subida.Tentativa) {
			return novaFalha(codigoRecusa, "formato_invalido", "A tentativa da evidência de subida é inválida.")
		}
		if _, err := time.Parse(time.RFC3339, reg.Subida.IniciadaEm); err != nil {
			return novaFalha(codigoRecusa, "formato_invalido", "O instante da evidência de subida é inválido.")
		}
		for _, instancia := range reg.Subida.Instancias {
			if !regexSha256.MatchString(instancia.ID) {
				return novaFalha(codigoRecusa, "formato_invalido", "A instância anterior da subida é inválida.")
			}
			if instancia.StartedAt != "" {
				if _, err := time.Parse(time.RFC3339Nano, instancia.StartedAt); err != nil {
					return novaFalha(codigoRecusa, "formato_invalido", "O início da instância anterior da subida é inválido.")
				}
			}
		}
	}
	for _, entrada := range reg.LedgerAnterior {
		if !regexMigracao.MatchString(entrada.Nome) || !validarSha256(entrada.Checksum) {
			return novaFalha(codigoRecusa, "formato_invalido", "O histórico de migrações anterior da transação é inválido.")
		}
	}
	for _, entrada := range reg.LedgerEsperado {
		if !regexMigracao.MatchString(entrada.Nome) || !validarSha256(entrada.Checksum) {
			return novaFalha(codigoRecusa, "formato_invalido", "O histórico de migrações esperado da transação é inválido.")
		}
	}
	for _, evento := range reg.Eventos {
		if err := validarEventoRecuperacao(evento); err != nil {
			return err
		}
	}
	return nil
}

func validarEventoRecuperacao(evento eventoRecuperacao) error {
	if (evento.Tipo != "recuperacao_backup" && evento.Tipo != "recuperacao_restauracao") ||
		evento.Conjunto != "" && regexConjunto.FindString(evento.Conjunto) != evento.Conjunto ||
		(evento.Origem != "" && evento.Origem != "local" && evento.Origem != "remoto") ||
		(evento.ManifestoSha256 != "" && !validarSha256(evento.ManifestoSha256)) ||
		(evento.MembroSha256 != "" && !validarSha256(evento.MembroSha256)) ||
		(evento.BancoRestaurado != "" && !bancoScratchValido(evento.BancoRestaurado)) {
		return novaFalha(codigoRecusa, "formato_invalido", "Um evento de recuperação da transação é inválido.")
	}
	if _, err := time.Parse(time.RFC3339, evento.Em); err != nil {
		return novaFalha(codigoRecusa, "formato_invalido", "O instante de um evento de recuperação é inválido.")
	}
	return nil
}

func gravarRegistroAtualizacao(caminho string, reg *registroAtualizacao, substituir bool) error {
	dados, err := json.MarshalIndent(reg, "", "  ")
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível serializar o registro da transação de atualização.")
	}
	dados = append(dados, '\n')
	if len(dados) > limiteManifestoBytes*4 {
		return novaFalha(codigoRecusa, "formato_invalido", "O registro da transação de atualização excede o limite permitido.")
	}
	return escreverArquivoAtomico(caminho, dados, 0o600, substituir)
}

func removerRegistroAtualizacao(caminho string) error {
	if err := os.Remove(caminho); err != nil && !errors.Is(err, os.ErrNotExist) {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível remover o registro da transação de atualização.")
	}
	if _, err := os.Stat(filepath.Dir(caminho)); err == nil {
		if err := sincronizarDiretorio(filepath.Dir(caminho)); err != nil {
			return err
		}
	}
	return nil
}

func registroAtivo(cfg *config) (reg *registroAtualizacao, caminho string, ativo bool, errBloqueio *falha) {
	transacao := caminhoTransacaoAtualizacao(cfg)
	if _, err := os.Lstat(transacao); err == nil {
		reg, _, erro := lerRegistroAtualizacao(transacao)
		if erro != nil {
			return nil, transacao, true, bloqueioRegistroInvalido(transacao)
		}
		return reg, transacao, true, nil
	} else if !os.IsNotExist(err) {
		return nil, transacao, true, bloqueioRegistroInvalido(transacao)
	}
	estado := caminhoEstadoAtualizacao(cfg)
	info, err := os.Lstat(estado)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, "", false, nil
		}
		return nil, estado, true, bloqueioRegistroInvalido(estado)
	}
	_ = info
	reg, _, erro := lerRegistroAtualizacao(estado)
	if erro != nil {
		return nil, estado, true, bloqueioRegistroInvalido(estado)
	}
	if reg.Estado == estadoTransacaoBloqueada || reg.Estado == estadoTransacaoEmAndamento {
		return reg, estado, true, nil
	}
	return reg, estado, false, nil
}

func bloqueioRegistroInvalido(caminho string) *falha {
	f := falhaComDica(codigoRecusa, "estado_incerto", "Há uma atualização anterior sem registro íntegro ou não foi possível inspecioná-la.", "Inspecione o registro e use atualizar conciliar somente depois de comprovar o estado real.")
	f.dados = map[string]any{"estadoBloqueado": true, "registro": caminho}
	return f
}

func recusarEstadoBloqueado(cfg *config) *falha {
	if _, caminho, ativo, erro := registroAtivo(cfg); erro != nil {
		return erro
	} else if ativo && caminho != "" {
		f := falhaComDica(codigoRecusa, "estado_incerto", "Há uma atualização anterior sem desfecho seguro.", "Inspecione o estado e use atualizar conciliar quando houver quiescência comprovada.")
		f.dados = map[string]any{"estadoBloqueado": true, "registro": caminho}
		return f
	}
	return nil
}

func gravarEstadoBloqueado(cfg *config, reg *registroAtualizacao, mensagem string) error {
	reg.Estado = estadoTransacaoBloqueada
	reg.Motivo = "estado_incerto"
	reg.Mensagem = mensagem
	reg.AtualizadoEm = agoraUTC()
	if err := gravarRegistroAtualizacao(caminhoEstadoAtualizacao(cfg), reg, true); err != nil {
		return err
	}
	if err := removerRegistroAtualizacao(caminhoTransacaoAtualizacao(cfg)); err != nil {
		return err
	}
	return sincronizarDiretorio(cfg.DiretorioEstado)
}

func gravarDesfechoAtualizacao(cfg *config, reg *registroAtualizacao, estado, motivo, mensagem string) error {
	reg.Estado = estado
	reg.Motivo = motivo
	reg.Mensagem = mensagem
	reg.AtualizadoEm = agoraUTC()
	if err := gravarRegistroAtualizacao(caminhoEstadoAtualizacao(cfg), reg, true); err != nil {
		return err
	}
	if err := removerRegistroAtualizacao(caminhoTransacaoAtualizacao(cfg)); err != nil {
		return err
	}
	return sincronizarDiretorio(cfg.DiretorioEstado)
}

func registrarEventoRecuperacao(cfg *config, idTransacao string, evento eventoRecuperacao) error {
	reg, caminho, ativo, falhaBloqueio := registroAtivo(cfg)
	if falhaBloqueio != nil || !ativo || reg == nil {
		return falhaComDica(codigoRecusa, "sem_bloqueio", "Não há transação bloqueada correspondente para registrar a recuperação.", "Confira o identificador da transação.")
	}
	if reg.Id != idTransacao {
		return falhaComDica(codigoRecusa, "transacao_divergente", "A transação informada não corresponde ao registro bloqueado.", "Use o identificador exato do registro de atualização.")
	}
	evento.Em = agoraUTC()
	evento.Executor = assinaturaExecutor()
	if err := validarEventoRecuperacao(evento); err != nil {
		return err
	}
	reg.Eventos = append(reg.Eventos, evento)
	reg.AtualizadoEm = agoraUTC()
	return gravarRegistroAtualizacao(caminho, reg, true)
}

// Persistência da referência de imagem no estado do lançador legado, preservando campos existentes.
func (c *config) diretorioEstadoLauncher() (string, error) {
	valores := c.seletoresLauncher()
	if valor, presente := valores["ESTADO_DIR"]; presente && valor != "" {
		if strings.TrimSpace(valor) != valor || !filepath.IsAbs(valor) || strings.ContainsAny(valor, "\r\n\x00") {
			return "", novaFalha(codigoUso, "configuracao_invalida", "O ESTADO_DIR dos env-files precisa ser um caminho absoluto.")
		}
		return filepath.Clean(valor), nil
	}
	return c.DiretorioEstado, nil
}

func (c *config) caminhoEstadoLauncher() (string, error) {
	diretorio, err := c.diretorioEstadoLauncher()
	if err != nil {
		return "", err
	}
	return filepath.Join(diretorio, "estado.json"), nil
}

func (c *config) lerEstadoLauncherBruto() ([]byte, bool, error) {
	caminho, err := c.caminhoEstadoLauncher()
	if err != nil {
		return nil, false, err
	}
	info, err := os.Lstat(caminho)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, false, nil
		}
		return nil, false, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível consultar o estado do lançador.")
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Size() > limiteConfigBytes {
		return nil, false, novaFalha(codigoRecusa, "formato_invalido", "O estado do lançador precisa ser um arquivo regular de até 1 MiB.")
	}
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return nil, false, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ler o estado do lançador.")
	}
	var mapa map[string]any
	if err := json.Unmarshal(dados, &mapa); err != nil {
		return nil, false, novaFalha(codigoRecusa, "formato_invalido", "O estado do lançador não é um objeto JSON válido.")
	}
	return dados, true, nil
}

func (c *config) gravarEstadoLauncher(plano *planoAtualizacao, atual estadoAtual, revisao, imagem, imagemBackup string, anterior []byte, existia bool) error {
	caminho, err := c.caminhoEstadoLauncher()
	if err != nil {
		return err
	}
	mapa := make(map[string]any)
	if existia {
		if json.Unmarshal(anterior, &mapa) != nil || mapa == nil {
			mapa = map[string]any{}
		}
	}
	mapa["modo"] = plano.Canal
	ref := plano.Alvo.Tag
	if ref == "" {
		ref = plano.Alvo.Referencia
	}
	mapa["ref"] = ref
	mapa["commit"] = revisao
	mapa["imagem"] = imagem
	mapa["imagemBackup"] = imagemBackup
	mapa["atualizadoEm"] = agoraUTC()
	dados, err := json.MarshalIndent(mapa, "", "  ")
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível serializar o estado do lançador.")
	}
	dados = append(dados, '\n')
	diretorio := filepath.Dir(caminho)
	if err := os.MkdirAll(diretorio, 0o700); err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o diretório do estado do lançador.")
	}
	if err := exigirDiretorioEstadoPrivado("estado do lançador", diretorio); err != nil && !os.IsNotExist(err) {
		// O diretório pode pertencer a uma instalação legada com modo diferente;
		// só recusa se não for um diretório regular sem escrita coletiva.
		if _, erro := exigirDiretorioCanonico("estado do lançador", diretorio, true); erro != nil {
			return erro
		}
	}
	return escreverArquivoAtomico(caminho, dados, 0o600, true)
}

func (c *config) restaurarEstadoLauncher(anterior []byte, existia bool) error {
	caminho, err := c.caminhoEstadoLauncher()
	if err != nil {
		return err
	}
	if existia {
		mode := os.FileMode(0o600)
		if info, err := os.Lstat(caminho); err == nil && info.Mode().IsRegular() {
			mode = info.Mode().Perm()
		}
		return escreverArquivoAtomico(caminho, anterior, mode, true)
	}
	if err := os.Remove(caminho); err != nil && !os.IsNotExist(err) {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível remover o estado do lançador criado pela transação.")
	}
	if _, err := os.Stat(filepath.Dir(caminho)); err == nil {
		if err := sincronizarDiretorio(filepath.Dir(caminho)); err != nil {
			return err
		}
	}
	return nil
}

type retencaoAtualizacao struct {
	Motivo                 string `json:"motivo"`
	Mensagem               string `json:"mensagem"`
	AtualizadoEm           string `json:"atualizadoEm"`
	Canal                  string `json:"canal,omitempty"`
	Revisao                string `json:"revisao,omitempty"`
	Automacao              string `json:"automacao,omitempty"`
	Etapa                  string `json:"etapa,omitempty"`
	RevisaoInstalada       string `json:"revisaoInstalada,omitempty"`
	ImagemIdentidade       string `json:"imagemIdentidade,omitempty"`
	ImagemBackupIdentidade string `json:"imagemBackupIdentidade,omitempty"`
	PlanoHash              string `json:"planoHash,omitempty"`
	ConfiguracaoSha256     string `json:"configuracaoSha256,omitempty"`
	EvidenciaSha256        string `json:"evidenciaSha256,omitempty"`
}

func caminhoRetencaoAtualizacao(cfg *config) string {
	return filepath.Join(cfg.DiretorioEstado, "atualizacao-retencao.json")
}

func etapaRetencaoPadrao(motivo string) string {
	switch motivo {
	case "qualificacao_reprovada", "aguardando_aplicacao", "migracoes_sem_qualificacao":
		return "qualificacao"
	case "migracoes_retidas":
		return "politica"
	case "preparacao_necessaria":
		return "preparo"
	default:
		return "politica"
	}
}

func registrarRetencaoDetalhada(cfg *config, plano *planoAtualizacao, motivo, etapa, mensagem string, preencher func(*retencaoAtualizacao)) error {
	if err := prepararDiretorioEstado(cfg); err != nil {
		return err
	}
	if etapa == "" {
		etapa = etapaRetencaoPadrao(motivo)
	}
	automacao := cfg.Atualizacao.Automacao
	if automacao == "" {
		automacao = "manual"
	}
	retencao := retencaoAtualizacao{
		Motivo: motivo, Mensagem: mensagem, AtualizadoEm: agoraUTC(),
		Automacao: automacao, Etapa: etapa,
	}
	if plano != nil {
		retencao.Canal = plano.Canal
		retencao.Revisao = plano.Alvo.Revisao
	}
	if preencher != nil {
		preencher(&retencao)
	}
	dados, err := json.MarshalIndent(retencao, "", "  ")
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível serializar a pendência da atualização.")
	}
	return escreverArquivoAtomico(caminhoRetencaoAtualizacao(cfg), append(dados, '\n'), 0o600, true)
}

func registrarRetencaoAtualizacao(cfg *config, plano *planoAtualizacao, motivo, mensagem string) error {
	return registrarRetencaoDetalhada(cfg, plano, motivo, "", mensagem, nil)
}

func hashConfiguracaoAtualizacao(cfg *config) string {
	if cfg == nil {
		return ""
	}
	dados, err := json.Marshal(cfg)
	if err != nil {
		return ""
	}
	return hashBytes(dados)
}

func limparRetencaoAtualizacao(cfg *config) {
	_ = os.Remove(caminhoRetencaoAtualizacao(cfg))
}

func lerRetencaoAtualizacao(cfg *config) *retencaoAtualizacao {
	var retencao retencaoAtualizacao
	if _, err := lerJSONPrivado(caminhoRetencaoAtualizacao(cfg), limiteConfigBytes, &retencao); err != nil {
		return nil
	}
	if retencao.Motivo == "" {
		return nil
	}
	return &retencao
}

var chavesImagemPersistente = []string{"APP_IMAGEM", "APP_IMAGEM_BACKUP", "COMMIT_SHA"}

func chaveLinhaImagem(linha string) (prefixo, chave, valor string, ok bool) {
	resto := strings.TrimLeft(linha, " \t")
	if depois, existe := strings.CutPrefix(resto, "export "); existe {
		prefixo = linha[:strings.Index(linha, "export ")+len("export ")]
		resto = depois
	} else {
		prefixo = linha[:len(linha)-len(resto)]
	}
	indice := strings.IndexByte(resto, '=')
	if indice <= 0 {
		return "", "", "", false
	}
	chave = resto[:indice]
	for _, esperada := range chavesImagemPersistente {
		if chave == esperada {
			return prefixo, chave, resto[indice+1:], true
		}
	}
	return "", "", "", false
}

func capturarLinhasImagemAmbiente(caminho string) (map[string][]string, error) {
	info, err := os.Lstat(caminho)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "O arquivo de ambiente precisa ser um arquivo regular para atualizar a referência de imagem.")
	}
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ler o arquivo de ambiente para atualizar a referência de imagem.")
	}
	linhas := make(map[string][]string)
	for _, linha := range strings.Split(string(dados), "\n") {
		if _, chave, _, ok := chaveLinhaImagem(linha); ok {
			linhas[chave] = append(linhas[chave], linha)
		}
	}
	return linhas, nil
}

func escreverArquivoPreservandoDono(caminho string, dados []byte) error {
	info, err := os.Lstat(caminho)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return novaFalha(codigoUso, "configuracao_invalida", "O arquivo de ambiente precisa ser regular, sem link simbólico.")
	}
	diretorio := filepath.Dir(caminho)
	temporario, err := os.CreateTemp(diretorio, "."+filepath.Base(caminho)+".tmp.")
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível criar o temporário do arquivo de ambiente.")
	}
	nome := temporario.Name()
	defer os.Remove(nome)
	fechar := func(erro error) error {
		if erroFechar := temporario.Close(); erroFechar != nil {
			return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível fechar o temporário do arquivo de ambiente.")
		}
		return erro
	}
	if _, err := temporario.Write(dados); err != nil {
		return fechar(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível gravar o temporário do arquivo de ambiente."))
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok && os.Geteuid() == 0 {
		if err := os.Chown(nome, int(st.Uid), int(st.Gid)); err != nil {
			return fechar(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preservar o dono do arquivo de ambiente."))
		}
	}
	if err := temporario.Chmod(info.Mode().Perm()); err != nil {
		return fechar(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preservar o modo do arquivo de ambiente."))
	}
	if err := temporario.Sync(); err != nil {
		return fechar(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível sincronizar o arquivo de ambiente."))
	}
	if err := temporario.Close(); err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível fechar o temporário do arquivo de ambiente.")
	}
	if err := os.Rename(nome, caminho); err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível publicar o arquivo de ambiente atualizado.")
	}
	return sincronizarDiretorio(diretorio)
}

func atualizarLinhasImagemAmbiente(caminho string, valores map[string]string, adicionarAusentes bool) (bool, error) {
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return false, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ler o arquivo de ambiente.")
	}
	texto := string(dados)
	terminaNovaLinha := strings.HasSuffix(texto, "\n")
	linhas := strings.Split(strings.TrimSuffix(texto, "\n"), "\n")
	if texto == "" {
		linhas = nil
	}
	encontrados := make(map[string]bool)
	alterou := false
	for i, linha := range linhas {
		prefixo, chave, valorAtual, ok := chaveLinhaImagem(linha)
		if !ok {
			continue
		}
		novo, deve := valores[chave]
		if !deve {
			continue
		}
		encontrados[chave] = true
		if valorAtual == novo {
			continue
		}
		linhas[i] = prefixo + chave + "=" + novo
		alterou = true
	}
	if adicionarAusentes {
		for _, chave := range chavesImagemPersistente {
			novo, deve := valores[chave]
			if !deve || encontrados[chave] {
				continue
			}
			linhas = append(linhas, chave+"="+novo)
			alterou = true
			encontrados[chave] = true
		}
	}
	if !alterou {
		return false, nil
	}
	saida := strings.Join(linhas, "\n")
	if len(linhas) > 0 || terminaNovaLinha && saida != "" {
		saida += "\n"
	}
	if err := escreverArquivoPreservandoDono(caminho, []byte(saida)); err != nil {
		return false, err
	}
	return true, nil
}

func (c *config) atualizarReferenciaImagemPersistente(appRef, backupRef, revisao string) error {
	valores := map[string]string{"APP_IMAGEM": appRef, "APP_IMAGEM_BACKUP": backupRef, "COMMIT_SHA": revisao}
	linhasComposeAntes, err := capturarLinhasImagemAmbiente(c.ArquivoEnvCompose)
	if err != nil {
		return err
	}
	linhasOperacaoAntes, err := capturarLinhasImagemAmbiente(c.ArquivoEnvOperacao)
	if err != nil {
		return err
	}
	if _, err := atualizarLinhasImagemAmbiente(c.ArquivoEnvCompose, valores, false); err != nil {
		return err
	}
	valoresOperacao := make(map[string]string)
	for chave, valor := range valores {
		_, emCompose := linhasComposeAntes[chave]
		_, emOperacao := linhasOperacaoAntes[chave]
		if emOperacao || !emCompose {
			valoresOperacao[chave] = valor
		}
	}
	if len(valoresOperacao) > 0 {
		if _, err := atualizarLinhasImagemAmbiente(c.ArquivoEnvOperacao, valoresOperacao, true); err != nil {
			return err
		}
	}
	return nil
}

func (c *config) restaurarReferenciaImagemPersistente(reg *registroAtualizacao) error {
	restaurar := func(caminho string, antigas map[string][]string) error {
		dados, err := os.ReadFile(caminho)
		if err != nil {
			return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ler o arquivo de ambiente durante o rollback.")
		}
		texto := string(dados)
		terminaNovaLinha := strings.HasSuffix(texto, "\n")
		linhas := strings.Split(strings.TrimSuffix(texto, "\n"), "\n")
		if texto == "" {
			linhas = nil
		}
		filtradas := make([]string, 0, len(linhas))
		for _, linha := range linhas {
			if _, _, _, ok := chaveLinhaImagem(linha); ok {
				continue
			}
			filtradas = append(filtradas, linha)
		}
		for _, chave := range chavesImagemPersistente {
			filtradas = append(filtradas, antigas[chave]...)
		}
		saida := strings.Join(filtradas, "\n")
		if len(filtradas) > 0 || terminaNovaLinha && saida != "" {
			saida += "\n"
		}
		if saida == texto {
			return nil
		}
		return escreverArquivoPreservandoDono(caminho, []byte(saida))
	}
	if err := restaurar(c.ArquivoEnvCompose, reg.EnvComposeLinhas); err != nil {
		return err
	}
	return restaurar(c.ArquivoEnvOperacao, reg.EnvOperacaoLinhas)
}

func mesmaListaDeLinhas(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func mesmosMapasDeLinhas(a, b map[string][]string) bool {
	for _, chave := range chavesImagemPersistente {
		if !mesmaListaDeLinhas(a[chave], b[chave]) {
			return false
		}
	}
	return true
}

func (c *config) conferirExtremoPersistenteAntigo(reg *registroAtualizacao) error {
	if err := c.conferirMigracaoNaPartidaEfetiva(); err != nil {
		return err
	}
	compose, err := capturarLinhasImagemAmbiente(c.ArquivoEnvCompose)
	if err != nil {
		return err
	}
	operacao, err := capturarLinhasImagemAmbiente(c.ArquivoEnvOperacao)
	if err != nil {
		return err
	}
	if !mesmosMapasDeLinhas(compose, reg.EnvComposeLinhas) || !mesmosMapasDeLinhas(operacao, reg.EnvOperacaoLinhas) {
		return novaFalha(codigoRecusa, "divergencia_hash", "Os env-files não correspondem à configuração anterior da transação.")
	}
	caminho, err := c.caminhoEstadoLauncher()
	if err != nil {
		return err
	}
	if !reg.EstadoLauncherExistia {
		if _, erroLstat := os.Lstat(caminho); !os.IsNotExist(erroLstat) {
			return novaFalha(codigoRecusa, "divergencia_hash", "O estado do lançador não corresponde à ausência anterior da transação.")
		}
		return nil
	}
	info, err := os.Lstat(caminho)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Size() > limiteConfigBytes {
		return novaFalha(codigoRecusa, "divergencia_hash", "O estado do lançador não corresponde ao estado anterior da transação.")
	}
	dados, err := os.ReadFile(caminho)
	if err != nil || len(reg.EstadoLauncherAnterior) == 0 || string(dados) != string(reg.EstadoLauncherAnterior) {
		return novaFalha(codigoRecusa, "divergencia_hash", "O estado do lançador não corresponde ao estado anterior da transação.")
	}
	return nil
}

func (c *config) conferirExtremoPersistenteCandidato(reg *registroAtualizacao) error {
	if err := c.conferirMigracaoNaPartidaEfetiva(); err != nil {
		return err
	}
	appRef := referenciaExataPreparada(reg.Candidato.Imagem)
	backupRef := referenciaExataPreparada(reg.Candidato.ImagemBackup)
	esperados := map[string]string{
		"APP_IMAGEM":        appRef,
		"APP_IMAGEM_BACKUP": backupRef,
		"COMMIT_SHA":        reg.Candidato.Revisao,
	}
	vistos := make(map[string]bool)
	for _, caminho := range []string{c.ArquivoEnvCompose, c.ArquivoEnvOperacao} {
		linhas, err := capturarLinhasImagemAmbiente(caminho)
		if err != nil {
			return err
		}
		for _, chave := range chavesImagemPersistente {
			for _, linha := range linhas[chave] {
				_, _, valor, ok := chaveLinhaImagem(linha)
				if !ok || valor != esperados[chave] {
					return novaFalha(codigoRecusa, "divergencia_hash", "Os env-files não mantêm a referência persistente da candidata.")
				}
				vistos[chave] = true
			}
		}
	}
	for _, chave := range chavesImagemPersistente {
		if !vistos[chave] {
			return novaFalha(codigoRecusa, "divergencia_hash", "Os env-files não informam a referência persistente da candidata.")
		}
	}
	caminho, err := c.caminhoEstadoLauncher()
	if err != nil {
		return err
	}
	info, err := os.Lstat(caminho)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Size() > limiteConfigBytes {
		return novaFalha(codigoRecusa, "divergencia_hash", "O estado do lançador não corresponde à candidata.")
	}
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ler o estado do lançador.")
	}
	var estado struct {
		Modo         string `json:"modo"`
		Ref          string `json:"ref"`
		Commit       string `json:"commit"`
		Imagem       string `json:"imagem"`
		ImagemBackup string `json:"imagemBackup"`
		AtualizadoEm string `json:"atualizadoEm"`
	}
	if err := json.Unmarshal(dados, &estado); err != nil {
		return novaFalha(codigoRecusa, "divergencia_hash", "O estado do lançador não é um JSON válido.")
	}
	ref := reg.Tag
	if ref == "" {
		ref = reg.Referencia
	}
	if estado.Modo != reg.Canal || estado.Ref != ref || estado.Commit != reg.Candidato.Revisao ||
		estado.Imagem != appRef || estado.ImagemBackup != backupRef {
		return novaFalha(codigoRecusa, "divergencia_hash", "O estado do lançador diverge da candidata persistida.")
	}
	if _, err := time.Parse(time.RFC3339, estado.AtualizadoEm); err != nil {
		return novaFalha(codigoRecusa, "divergencia_hash", "O instante do estado do lançador é inválido.")
	}
	return nil
}

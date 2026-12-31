// Plano, preparo e evidência da atualização em português, sem tocar a aplicação.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type imagemReferencia struct {
	Referencia   string `json:"referencia"`
	OrigemImagem string `json:"origemImagem"`
	Identidade   string `json:"identidade,omitempty"`
	Revisao      string `json:"revisao"`
	Preparada    bool   `json:"preparada"`
}

type imagemPreparada struct {
	Referencia   string `json:"referencia"`
	OrigemImagem string `json:"origemImagem"`
	Identidade   string `json:"identidade"`
	Revisao      string `json:"revisao"`
}

type alvoAtualizacao struct {
	Canal        string           `json:"canal"`
	Tag          string           `json:"tag,omitempty"`
	Referencia   string           `json:"referencia,omitempty"`
	Revisao      string           `json:"revisao"`
	Imagem       imagemReferencia `json:"imagem"`
	ImagemBackup imagemReferencia `json:"imagemBackup"`
}

type qualificacaoPlano struct {
	Exigida         bool   `json:"exigida"`
	Estado          string `json:"estado"`
	EvidenciaSha256 string `json:"evidenciaSha256,omitempty"`
}

type planoAtualizacao struct {
	Canal                        string            `json:"canal"`
	Atual                        estadoAtual       `json:"atual"`
	Alvo                         alvoAtualizacao   `json:"alvo"`
	MigracoesNovas               []string          `json:"migracoesNovas"`
	MigracoesDesconhecidas       bool              `json:"migracoesDesconhecidas"`
	ManutencaoDesatualizada      bool              `json:"manutencaoDesatualizada"`
	Qualificacao                 qualificacaoPlano `json:"qualificacao"`
	EstadoBloqueado              bool              `json:"estadoBloqueado"`
	PreparacaoNecessaria         bool              `json:"preparacaoNecessaria"`
	BuildNecessario              bool              `json:"buildNecessario"`
	MigracaoNaPartidaPersistente string            `json:"migracaoNaPartidaPersistente"`
	WorkerEsperado               bool              `json:"workerEsperado"`
	DestinoMigracaoConferido     bool              `json:"destinoMigracaoConferido"`
	LedgerFingerprint            string            `json:"ledgerFingerprint"`
	LedgerVivoCompativel         bool              `json:"ledgerVivoCompativel"`
	SemMudanca                   bool              `json:"semMudanca"`
	Aplicavel                    bool              `json:"aplicavel"`
	Impedimentos                 []string          `json:"impedimentos"`
	ProximaAcao                  string            `json:"proximaAcao,omitempty"`
	PlanoHash                    *string           `json:"planoHash"`
}

type candidatoPreparado struct {
	Esquema      int             `json:"esquema"`
	Canal        string          `json:"canal"`
	Tag          string          `json:"tag,omitempty"`
	Referencia   string          `json:"referencia,omitempty"`
	Revisao      string          `json:"revisao"`
	Imagem       imagemPreparada `json:"imagem"`
	ImagemBackup imagemPreparada `json:"imagemBackup"`
	PreparadoEm  string          `json:"preparadoEm"`
}

type evidenciaQualificacao struct {
	Esquema             int                 `json:"esquema"`
	Estado              string              `json:"estado"`
	RevisaoInstalada    string              `json:"revisaoInstalada"`
	RevisaoCandidata    string              `json:"revisaoCandidata"`
	OrigemImagem        string              `json:"origemImagem"`
	IdentidadeCandidata string              `json:"identidadeCandidata"`
	Migracoes           []migracaoEvidencia `json:"migracoes"`
	LedgerFingerprint   string              `json:"ledgerFingerprint"`
	HashLog             string              `json:"hashLog"`
	Executor            string              `json:"executor"`
	CriadoEm            string              `json:"criadoEm"`
	Motivo              string              `json:"motivo,omitempty"`
	ConfiguracaoSha256  string              `json:"configuracaoSha256,omitempty"`
}

type contextoAtualizacao struct {
	cfg                  *config
	atual                estadoAtual
	alvo                 alvoAtualizacao
	preparado            *candidatoPreparado
	migracoes            []migracaoEvidencia
	migracoesConhecidas  bool
	ledgerVivo           []ledgerEntrada
	ledgerVivoCompativel bool
	ledgerFingerprint    string
	qualificacao         qualificacaoPlano
	evidencia            *evidenciaQualificacao
	caminhoEvidencia     string
	ignorarEvidencia     bool
	plano                planoAtualizacao
}

type estadoLocalAtualizacao struct {
	atual                estadoAtual
	ledgerVivo           []ledgerEntrada
	ledgerVivoCompativel bool
	baseConhecida        bool
	ledgerFingerprint    string
}

func caminhoPreparado(cfg *config) string {
	return filepath.Join(cfg.DiretorioEstado, "atualizacao-preparado.json")
}

func diretorioQualificacoes(cfg *config) string {
	return filepath.Join(cfg.DiretorioEstado, "qualificacoes")
}

func sanitizarIdentidade(identidade string) string {
	return strings.ReplaceAll(identidade, ":", "-")
}

func caminhoEvidenciaQualificacao(cfg *config, revisaoInstalada, identidade string) string {
	return filepath.Join(diretorioQualificacoes(cfg), revisaoInstalada+"-"+sanitizarIdentidade(identidade)+".json")
}

func montarAlvoSemRegistro(cfg *config, canal, tag, referencia, revisao string) alvoAtualizacao {
	base := baseRepositorioImagem(cfg.Atualizacao.Imagem)
	baseBackup := base + "-backup"
	sufixo := ""
	origem := "registro"
	if canal == "release" {
		sufixo = strings.TrimPrefix(tag, "v")
	} else {
		sufixo = "main-" + revisao[:12]
		origem = "local"
	}
	return alvoAtualizacao{
		Canal:      canal,
		Tag:        tag,
		Referencia: referencia,
		Revisao:    revisao,
		Imagem: imagemReferencia{
			Referencia:   base + ":" + sufixo,
			OrigemImagem: origem,
			Revisao:      revisao,
		},
		ImagemBackup: imagemReferencia{
			Referencia:   baseBackup + ":" + sufixo,
			OrigemImagem: origem,
			Revisao:      revisao,
		},
	}
}

func resolverAlvoImagens(ctx context.Context, ex Executor, cfg *config, revisao *alvoRevisao) (alvoAtualizacao, error) {
	alvo := montarAlvoSemRegistro(cfg, revisao.Canal, revisao.Tag, revisao.Referencia, revisao.Revisao)
	if revisao.Canal != "release" {
		return alvo, nil
	}
	digestApp, err := cfg.resolverDigestRegistro(ctx, ex, alvo.Imagem.Referencia)
	if err != nil {
		return alvoAtualizacao{}, err
	}
	digestBackup, err := cfg.resolverDigestRegistro(ctx, ex, alvo.ImagemBackup.Referencia)
	if err != nil {
		return alvoAtualizacao{}, err
	}
	alvo.Imagem.Identidade = digestApp
	alvo.ImagemBackup.Identidade = digestBackup
	return alvo, nil
}

func preparadoCompativelComAlvo(preparado *candidatoPreparado, alvo alvoAtualizacao) bool {
	if preparado == nil || preparado.Esquema != 1 {
		return false
	}
	if preparado.Canal != alvo.Canal || preparado.Tag != alvo.Tag || preparado.Referencia != alvo.Referencia ||
		preparado.Revisao != alvo.Revisao {
		return false
	}
	if preparado.Imagem.Referencia != alvo.Imagem.Referencia || preparado.ImagemBackup.Referencia != alvo.ImagemBackup.Referencia {
		return false
	}
	if preparado.Imagem.OrigemImagem != alvo.Imagem.OrigemImagem || preparado.ImagemBackup.OrigemImagem != alvo.ImagemBackup.OrigemImagem {
		return false
	}
	if preparado.Imagem.Revisao != alvo.Revisao || preparado.ImagemBackup.Revisao != alvo.Revisao {
		return false
	}
	if alvo.Imagem.Identidade != "" && preparado.Imagem.Identidade != alvo.Imagem.Identidade {
		return false
	}
	if alvo.ImagemBackup.Identidade != "" && preparado.ImagemBackup.Identidade != alvo.ImagemBackup.Identidade {
		return false
	}
	return true
}

func lerJSONPrivado(caminho string, limite int64, destino any) ([]byte, error) {
	info, err := os.Lstat(caminho)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Size() > limite || info.Mode().Perm()&0o077 != 0 {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O registro precisa ser um arquivo regular privado dentro do limite.")
	}
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return nil, err
	}
	decodificador := json.NewDecoder(bytes.NewReader(dados))
	decodificador.DisallowUnknownFields()
	if err := decodificador.Decode(destino); err != nil {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O registro não é um JSON válido.")
	}
	var extra any
	if err := decodificador.Decode(&extra); err != io.EOF {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O registro contém conteúdo extra.")
	}
	return dados, nil
}

func lerCandidatoPreparado(cfg *config) *candidatoPreparado {
	var preparado candidatoPreparado
	data, err := lerJSONPrivado(caminhoPreparado(cfg), limiteManifestoBytes, &preparado)
	if err != nil || len(data) == 0 {
		return nil
	}
	if preparado.Esquema != 1 || !regexRevisao.MatchString(preparado.Revisao) ||
		(preparado.Canal != "release" && preparado.Canal != "main") ||
		preparado.Imagem.Referencia == "" || preparado.ImagemBackup.Referencia == "" ||
		!origemValida(preparado.Imagem, preparado.Revisao) || !origemValida(preparado.ImagemBackup, preparado.Revisao) {
		return nil
	}
	if _, err := time.Parse(time.RFC3339, preparado.PreparadoEm); err != nil {
		return nil
	}
	return &preparado
}

func origemValida(imagem imagemPreparada, revisao string) bool {
	if imagem.Revisao != revisao || !regexRevisao.MatchString(imagem.Revisao) {
		return false
	}
	switch imagem.OrigemImagem {
	case "registro":
		return regexDigestImagem.MatchString(imagem.Identidade)
	case "local":
		return regexDigestImagem.MatchString(imagem.Identidade) && imagem.Referencia != ""
	default:
		return false
	}
}

func mesmaMigracao(a, b []migracaoEvidencia) bool {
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

func ledgerCompativelComBase(ledger []ledgerEntrada, esperadas []migracaoEvidencia) bool {
	if len(ledger) != len(esperadas) {
		return false
	}
	for i, entrada := range ledger {
		if !entrada.Concluida || entrada.Nome != esperadas[i].Nome || entrada.Checksum != esperadas[i].Sha256 {
			return false
		}
	}
	return true
}

func avaliarQualificacao(cfg *config, ctx *contextoAtualizacao) error {
	qualificacao := qualificacaoPlano{Exigida: len(ctx.migracoes) > 0 || !ctx.migracoesConhecidas, Estado: "ausente"}
	if ctx.ignorarEvidencia {
		if ctx.migracoesConhecidas && len(ctx.migracoes) == 0 {
			qualificacao = qualificacaoPlano{Exigida: false, Estado: "nao_exigida"}
		}
		ctx.qualificacao = qualificacao
		ctx.evidencia = nil
		return nil
	}
	if ctx.migracoesConhecidas && len(ctx.migracoes) == 0 {
		qualificacao = qualificacaoPlano{Exigida: false, Estado: "nao_exigida"}
		ctx.qualificacao = qualificacao
		return nil
	}
	identidade := ctx.alvo.Imagem.Identidade
	if identidade == "" {
		qualificacao.Estado = "ausente"
		ctx.qualificacao = qualificacao
		return nil
	}
	if !ctx.migracoesConhecidas {
		qualificacao.Estado = "ausente"
		ctx.qualificacao = qualificacao
		return nil
	}
	caminho := caminhoEvidenciaQualificacao(cfg, ctx.atual.Revisao, identidade)
	ctx.caminhoEvidencia = caminho
	var evidencia evidenciaQualificacao
	dados, err := lerJSONPrivado(caminho, limiteManifestoBytes, &evidencia)
	if err != nil {
		if os.IsNotExist(err) {
			ctx.qualificacao = qualificacao
			return nil
		}
		qualificacao.Estado = "invalida"
		ctx.qualificacao = qualificacao
		return nil
	}
	ctx.evidencia = &evidencia
	validar := evidencia.Esquema == 1 &&
		(evidencia.Estado == "aprovada" || evidencia.Estado == "reprovada") &&
		evidencia.RevisaoInstalada == ctx.atual.Revisao &&
		evidencia.RevisaoCandidata == ctx.alvo.Revisao &&
		evidencia.OrigemImagem == ctx.alvo.Imagem.OrigemImagem &&
		evidencia.IdentidadeCandidata == identidade &&
		mesmaMigracao(evidencia.Migracoes, ctx.migracoes) &&
		validarSha256(evidencia.HashLog) && evidencia.Executor != "" &&
		evidencia.LedgerFingerprint != "" &&
		(evidencia.ConfiguracaoSha256 == "" || evidencia.ConfiguracaoSha256 == hashConfiguracaoAtualizacao(cfg))
	if _, err := time.Parse(time.RFC3339, evidencia.CriadoEm); err != nil {
		validar = false
	}
	if !validar {
		qualificacao.Estado = "invalida"
		ctx.qualificacao = qualificacao
		return nil
	}
	if evidencia.LedgerFingerprint != ctx.ledgerFingerprint {
		qualificacao.Estado = "invalida"
		qualificacao.EvidenciaSha256 = hashBytes(dados)
		ctx.qualificacao = qualificacao
		return nil
	}
	qualificacao.Estado = evidencia.Estado
	qualificacao.EvidenciaSha256 = hashBytes(dados)
	ctx.qualificacao = qualificacao
	return nil
}

func descobrirEstadoLocalAtualizacao(ctx context.Context, ex Executor, cfg *config) (*estadoLocalAtualizacao, error) {
	if pendencia := verificarPendencia(cfg); pendencia != nil {
		return nil, pendencia
	}
	if err := cfg.validarCompose(ctx, ex); err != nil {
		return nil, err
	}
	atual, err := cfg.descobrirEstadoAtual(ctx, ex)
	if err != nil {
		return nil, err
	}
	ledgerVivo, fingerprint, err := cfg.consultarLedgerVivo(ctx, ex)
	if err != nil {
		return nil, err
	}
	esperadasBase, erroBase := migracoesDaRevisao(ctx, cfg.DiretorioCompose, atual.Revisao)
	return &estadoLocalAtualizacao{
		atual:                *atual,
		ledgerVivo:           ledgerVivo,
		ledgerVivoCompativel: erroBase == nil && ledgerCompativelComBase(ledgerVivo, esperadasBase),
		baseConhecida:        erroBase == nil,
		ledgerFingerprint:    fingerprint,
	}, nil
}

func resolverAlvoAtualizacao(ctx context.Context, ex Executor, cfg *config) (alvoAtualizacao, error) {
	alvoRevisao, err := resolverRevisaoAlvo(ctx, cfg)
	if err != nil {
		return alvoAtualizacao{}, err
	}
	return resolverAlvoImagens(ctx, ex, cfg, alvoRevisao)
}

func montarContextoAtualizacao(ctx context.Context, ex Executor, cfg *config, local *estadoLocalAtualizacao, alvo alvoAtualizacao, ignorarEvidencia bool) (*contextoAtualizacao, error) {
	contexto := &contextoAtualizacao{cfg: cfg, atual: local.atual, alvo: alvo, ignorarEvidencia: ignorarEvidencia}
	preparado := lerCandidatoPreparado(cfg)
	if preparadoCompativelComAlvo(preparado, alvo) {
		appOK, err := cfg.inspecionarPreparada(ctx, ex, preparado.Imagem)
		if err != nil {
			return nil, err
		}
		backupOK, err := cfg.inspecionarPreparada(ctx, ex, preparado.ImagemBackup)
		if err != nil {
			return nil, err
		}
		if appOK && backupOK {
			contexto.preparado = preparado
			contexto.alvo.Imagem.Identidade = preparado.Imagem.Identidade
			contexto.alvo.Imagem.Preparada = true
			contexto.alvo.ImagemBackup.Identidade = preparado.ImagemBackup.Identidade
			contexto.alvo.ImagemBackup.Preparada = true
		}
	}
	migracoes, conhecidas, err := migracoesEntre(ctx, cfg.DiretorioCompose, local.atual.Revisao, alvo.Revisao)
	if err != nil {
		return nil, err
	}
	contexto.migracoes = migracoes
	contexto.migracoesConhecidas = conhecidas
	contexto.ledgerVivo = local.ledgerVivo
	contexto.ledgerFingerprint = local.ledgerFingerprint
	contexto.ledgerVivoCompativel = local.ledgerVivoCompativel
	if err := avaliarQualificacao(cfg, contexto); err != nil {
		return nil, err
	}
	if !contexto.ledgerVivoCompativel && contexto.qualificacao.Exigida {
		contexto.qualificacao.Estado = "invalida"
	}
	servicoApp := cfg.servicoAppLauncher()
	plano := planoAtualizacao{
		Canal:                        alvo.Canal,
		Atual:                        local.atual,
		Alvo:                         contexto.alvo,
		MigracoesNovas:               nomesMigracoes(migracoes),
		MigracoesDesconhecidas:       !conhecidas,
		ManutencaoDesatualizada:      manutencaoDesatualizada(ctx, cfg.DiretorioCompose, revisao, alvo.Revisao),
		Qualificacao:                 contexto.qualificacao,
		EstadoBloqueado:              false,
		MigracaoNaPartidaPersistente: valorOuVazio(cfg, servicoApp, "MIGRAR_NA_PARTIDA"),
		DestinoMigracaoConferido:     cfg.destinoMigracaoConferido(),
		LedgerFingerprint:            local.ledgerFingerprint,
		LedgerVivoCompativel:         contexto.ledgerVivoCompativel,
		SemMudanca:                   local.atual.Revisao == alvo.Revisao,
		Impedimentos:                 []string{},
	}
	worker, err := cfg.workerEsperado(ctx, ex)
	if err != nil {
		return nil, err
	}
	plano.WorkerEsperado = worker
	identidadesConferidas := plano.Alvo.Imagem.Preparada && plano.Alvo.ImagemBackup.Preparada
	plano.PreparacaoNecessaria = !plano.SemMudanca && !identidadesConferidas
	plano.BuildNecessario = plano.PreparacaoNecessaria
	plano.Impedimentos = impedimentosPlano(&plano)
	plano.Aplicavel = len(plano.Impedimentos) == 0
	plano.ProximaAcao = proximaAcaoPlano(&plano)
	if identidadesConferidas {
		copia := plano
		copia.PlanoHash = nil
		dados, err := json.Marshal(copia)
		if err != nil {
			return nil, novaFalha(codigoOperacional, "falha_operacional", "Não foi possível serializar o plano de atualização.")
		}
		hash := hashBytes(dados)
		plano.PlanoHash = &hash
	}
	contexto.plano = plano
	return contexto, nil
}

func descobrirContextoAtualizacao(ctx context.Context, ex Executor, cfg *config) (*contextoAtualizacao, error) {
	local, err := descobrirEstadoLocalAtualizacao(ctx, ex, cfg)
	if err != nil {
		return nil, err
	}
	alvo, err := resolverAlvoAtualizacao(ctx, ex, cfg)
	if err != nil {
		return nil, err
	}
	return montarContextoAtualizacao(ctx, ex, cfg, local, alvo, false)
}

func nomesMigracoes(migracoes []migracaoEvidencia) []string {
	nomes := make([]string, 0, len(migracoes))
	for _, migracao := range migracoes {
		nomes = append(nomes, migracao.Nome)
	}
	return nomes
}

func valorOuVazio(cfg *config, servico, chave string) string {
	valor, _ := cfg.valorAmbienteServico(servico, chave)
	return valor
}

func impedimentosPlano(plano *planoAtualizacao) []string {
	impedimentos := make([]string, 0)
	adicionar := func(motivo string) {
		for _, existente := range impedimentos {
			if existente == motivo {
				return
			}
		}
		impedimentos = append(impedimentos, motivo)
	}
	if plano.SemMudanca {
		return []string{"sem_mudanca"}
	}
	if plano.PreparacaoNecessaria {
		adicionar("preparacao_necessaria")
	}
	if !plano.LedgerVivoCompativel {
		adicionar("ledger_incompativel")
	}
	if plano.MigracoesDesconhecidas {
		adicionar("migracoes_desconhecidas")
	}
	if plano.ManutencaoDesatualizada {
		adicionar("manutencao_desatualizada")
	}
	if plano.Qualificacao.Exigida && plano.Qualificacao.Estado != "aprovada" {
		adicionar("migracoes_sem_qualificacao")
	}
	if plano.MigracaoNaPartidaPersistente != "false" {
		adicionar("migracao_na_partida_nao_desativada")
	}
	if !plano.DestinoMigracaoConferido {
		adicionar("destino_migracao_divergente")
	}
	return impedimentos
}

func proximaAcaoPlano(plano *planoAtualizacao) string {
	if plano.SemMudanca {
		return ""
	}
	if plano.PreparacaoNecessaria || plano.MigracoesDesconhecidas {
		return "atualizar preparar"
	}
	if !plano.LedgerVivoCompativel {
		return ""
	}
	if plano.Qualificacao.Exigida && plano.Qualificacao.Estado != "aprovada" {
		return "atualizar qualificar"
	}
	if plano.Aplicavel {
		return "atualizar aplicar"
	}
	return ""
}

func comandoAtualizarPlano(ctx context.Context, ex Executor, op *opcoes) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	contexto, err := descobrirContextoAtualizacao(ctx, ex, cfg)
	if err != nil {
		return resposta{}, err
	}
	plano := contexto.plano
	return respostaOk("atualizar plano", montarMensagemPlano(&plano), map[string]any{"atualizacao": plano}), nil
}

func montarMensagemPlano(plano *planoAtualizacao) string {
	var texto strings.Builder
	canal := plano.Canal
	if plano.Alvo.Tag != "" {
		canal = fmt.Sprintf("%s (%s)", plano.Canal, plano.Alvo.Tag)
	}
	fmt.Fprintf(&texto, "Atualização: canal %s.\n", canal)
	fmt.Fprintf(&texto, "Atual: %s (%s).\n", resumirRevisao(plano.Atual.Revisao), plano.Atual.Imagem)
	candidato := resumirRevisao(plano.Alvo.Revisao)
	if plano.Alvo.Imagem.Identidade != "" {
		candidato += ", " + resumirIdentidade(plano.Alvo.Imagem.Identidade)
	}
	fmt.Fprintf(&texto, "Candidato: %s (%s).\n", candidato, plano.Alvo.Imagem.Referencia)
	if plano.MigracoesDesconhecidas {
		texto.WriteString("Migrações novas: desconhecidas nos objetos Git locais.\n")
	} else if len(plano.MigracoesNovas) == 0 {
		texto.WriteString("Migrações novas: nenhuma.\n")
	} else {
		fmt.Fprintf(&texto, "Migrações novas: %d (%s).\n", len(plano.MigracoesNovas), strings.Join(plano.MigracoesNovas, ", "))
	}
	if plano.ManutencaoDesatualizada {
		texto.WriteString("Manutenção do executor: desatualizada para esta candidata.\n")
	} else {
		texto.WriteString("Manutenção do executor: atualizada.\n")
	}
	if plano.Qualificacao.Exigida {
		fmt.Fprintf(&texto, "Qualificação das migrações: %s.\n", plano.Qualificacao.Estado)
	} else {
		texto.WriteString("Qualificação das migrações: não exigida.\n")
	}
	if plano.SemMudanca {
		texto.WriteString("A instalação já está na revisão candidata.\n")
	}
	if plano.PreparacaoNecessaria {
		texto.WriteString("A imagem candidata ainda precisa ser preparada.\n")
	}
	if len(plano.Impedimentos) > 0 {
		fmt.Fprintf(&texto, "Impedimentos: %s.\n", strings.Join(plano.Impedimentos, ", "))
	}
	if plano.ProximaAcao != "" {
		fmt.Fprintf(&texto, "Próxima ação: %s.\n", plano.ProximaAcao)
	}
	if plano.Aplicavel {
		texto.WriteString("Aplicação da atualização: disponível com atualizar aplicar.\n")
	}
	return strings.TrimRight(texto.String(), "\n")
}

func resumirRevisao(revisao string) string {
	if len(revisao) > 12 {
		return revisao[:12]
	}
	return revisao
}

func resumirIdentidade(identidade string) string {
	if len(identidade) > 19 {
		return identidade[:19] + "..."
	}
	return identidade
}

func comandoAtualizarPreparar(ctx context.Context, ex Executor, op *opcoes) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	guarda, err := travar(cfg)
	if err != nil {
		return resposta{}, err
	}
	defer guarda.liberar()
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	montado, err := cfg.abrirBackupParaEfeito(ctx, ex)
	if err != nil {
		return resposta{}, err
	}
	defer montado.fechar()
	if _, err := prepararFetchReferencias(ctx, cfg); err != nil {
		return resposta{}, err
	}
	contexto, err := descobrirContextoAtualizacao(ctx, ex, cfg)
	if err != nil {
		return resposta{}, err
	}
	if contexto.plano.SemMudanca {
		return respostaOk("atualizar preparar", "A instalação já está na revisão candidata; nada foi preparado.", map[string]any{
			"preparado": false,
			"canal":     contexto.plano.Canal,
			"revisao":   contexto.plano.Alvo.Revisao,
		}), nil
	}
	if err := cfg.conferirBackupParaEfeito(ctx, ex, montado); err != nil {
		return resposta{}, err
	}
	preparado, err := executarPreparoAtualizacao(ctx, ex, cfg, &contexto.plano)
	if err != nil {
		return resposta{}, err
	}
	return respostaOk("atualizar preparar", fmt.Sprintf("Candidato %s preparado para a revisão %s.", preparado.Revisao[:12], preparado.Canal), map[string]any{"preparado": true, "candidato": preparado}), nil
}

func executarPreparoAtualizacao(ctx context.Context, ex Executor, cfg *config, plano *planoAtualizacao) (*candidatoPreparado, error) {
	if err := prepararDiretorioEstado(cfg); err != nil {
		return nil, err
	}
	var preparado *candidatoPreparado
	var err error
	switch plano.Canal {
	case "release":
		preparado, err = prepararRelease(ctx, ex, cfg, plano.Alvo)
	case "main":
		preparado, err = prepararMain(ctx, ex, cfg, plano.Alvo.Revisao)
	default:
		return nil, novaFalha(codigoUso, "configuracao_invalida", "O canal de atualização é inválido.")
	}
	if err != nil {
		return nil, err
	}
	dados, err := json.MarshalIndent(preparado, "", "  ")
	if err != nil {
		return nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível serializar o candidato preparado.")
	}
	if err := escreverArquivoAtomico(caminhoPreparado(cfg), append(dados, '\n'), 0o600, true); err != nil {
		return nil, err
	}
	return preparado, nil
}

func prepararRelease(ctx context.Context, ex Executor, cfg *config, alvo alvoAtualizacao) (*candidatoPreparado, error) {
	preparado := &candidatoPreparado{
		Esquema:    1,
		Canal:      "release",
		Tag:        alvo.Tag,
		Referencia: alvo.Referencia,
		Revisao:    alvo.Revisao,
		Imagem: imagemPreparada{
			Referencia:   alvo.Imagem.Referencia,
			OrigemImagem: "registro",
			Identidade:   alvo.Imagem.Identidade,
			Revisao:      alvo.Revisao,
		},
		ImagemBackup: imagemPreparada{
			Referencia:   alvo.ImagemBackup.Referencia,
			OrigemImagem: "registro",
			Identidade:   alvo.ImagemBackup.Identidade,
			Revisao:      alvo.Revisao,
		},
		PreparadoEm: time.Now().UTC().Format(time.RFC3339),
	}
	if !regexDigestImagem.MatchString(preparado.Imagem.Identidade) || !regexDigestImagem.MatchString(preparado.ImagemBackup.Identidade) {
		return nil, novaFalha(codigoOperacional, "falha_registro", "O plano não contém os resumos exatos das imagens candidatas.")
	}
	for _, imagem := range []imagemPreparada{preparado.Imagem, preparado.ImagemBackup} {
		ok, err := cfg.inspecionarPreparada(ctx, ex, imagem)
		if err != nil {
			return nil, err
		}
		if !ok {
			referencia := baseRepositorioImagem(imagem.Referencia) + "@" + imagem.Identidade
			if err := cfg.puxarImagemExata(ctx, ex, referencia); err != nil {
				return nil, err
			}
			ok, err = cfg.inspecionarPreparada(ctx, ex, imagem)
			if err != nil {
				return nil, err
			}
			if !ok {
				return nil, falhaComDica(codigoOperacional, "falha_imagem", "A imagem baixada não corresponde à revisão ou ao resumo exatos.", "Confira a publicação da release e o registro.")
			}
		}
	}
	return preparado, nil
}

func prepararMain(ctx context.Context, ex Executor, cfg *config, revisao string) (*candidatoPreparado, error) {
	alvo := montarAlvoSemRegistro(cfg, "main", "", cfg.Atualizacao.ReferenciaMain, revisao)
	fonte, limpar, err := cfg.criarWorktree(ctx, revisao)
	if err != nil {
		return nil, err
	}
	defer limpar()
	if err := cfg.construirImagem(ctx, ex, "--build-arg", "COMMIT_SHA="+revisao, "-t", alvo.Imagem.Referencia, fonte); err != nil {
		return nil, err
	}
	appID, err := cfg.verificarImagemConstruida(ctx, ex, alvo.Imagem.Referencia, revisao)
	if err != nil {
		return nil, err
	}
	if err := cfg.construirImagem(ctx, ex,
		"-f", filepath.Join(fonte, "infra", "servidor", "backup", "Dockerfile"),
		"--build-arg", "APP_IMAGEM="+alvo.Imagem.Referencia,
		"-t", alvo.ImagemBackup.Referencia, fonte,
	); err != nil {
		return nil, err
	}
	backupID, err := cfg.verificarImagemConstruida(ctx, ex, alvo.ImagemBackup.Referencia, revisao)
	if err != nil {
		return nil, err
	}
	return &candidatoPreparado{
		Esquema:    1,
		Canal:      "main",
		Referencia: alvo.Referencia,
		Revisao:    revisao,
		Imagem: imagemPreparada{
			Referencia:   alvo.Imagem.Referencia,
			OrigemImagem: "local",
			Identidade:   appID,
			Revisao:      revisao,
		},
		ImagemBackup: imagemPreparada{
			Referencia:   alvo.ImagemBackup.Referencia,
			OrigemImagem: "local",
			Identidade:   backupID,
			Revisao:      revisao,
		},
		PreparadoEm: time.Now().UTC().Format(time.RFC3339),
	}, nil
}

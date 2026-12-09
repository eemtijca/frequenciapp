// Descobre a elegibilidade e monta o plano aprovado sem produzir efeitos.
package atualizacao

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/troca"
)

var (
	padraoNomePreparacao    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	padraoRevisaoPreparacao = regexp.MustCompile(`^[0-9a-f]{40}$`)
	padraoDigestPreparacao  = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
	padraoChecksumPrepare   = regexp.MustCompile(`^[0-9a-f]{64}$`)
	padraoPlataformaPrep    = regexp.MustCompile(`^[a-z0-9]+/[a-z0-9]+(?:/[a-z0-9]+)?$`)
	padraoReferenciaPrep    = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+(?::[0-9]{1,5})?/[a-z0-9]+(?:[._/-][a-z0-9]+)*$`)
	padraoTagPrep           = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	padraoNomeMigracaoPrep  = regexp.MustCompile(`^[0-9]{14}_[a-z0-9_]{1,120}$`)
)

// Códigos estáveis de motivo. A ordem de coleta segue a sequência das
// verificações em Descobrir, sem repetição do mesmo código.
const (
	MotivoInstalacaoInvalida             = "instalacao_invalida"
	MotivoPerfilInvalido                 = "perfil_invalido"
	MotivoRevisaoServidaInvalida         = "revisao_servida_invalida"
	MotivoRevisaoAlvoInvalida            = "revisao_alvo_invalida"
	MotivoRevisaoJaAtual                 = "revisao_ja_atual"
	MotivoAlvoAusente                    = "alvo_ausente"
	MotivoAlvoAmbiguo                    = "alvo_ambiguo"
	MotivoAlvoInvalido                   = "alvo_invalido"
	MotivoAlvoDivergente                 = "alvo_divergente"
	MotivoImagemInvalida                 = "imagem_invalida"
	MotivoDigestInvalido                 = "digest_invalido"
	MotivoPlataformaInvalida             = "plataforma_invalida"
	MotivoPlataformaDivergente           = "plataforma_divergente"
	MotivoOrigemAusente                  = "origem_ausente"
	MotivoComposeForaDoContrato          = "compose_fora_do_contrato"
	MotivoRevisaoServidaDivergente       = "revisao_servida_divergente"
	MotivoRevisaoAlvoDivergente          = "revisao_alvo_divergente"
	MotivoImagemDivergenteDoContrato     = "imagem_divergente_do_contrato"
	MotivoLoteChecksumAusente            = "lote_checksum_ausente"
	MotivoLoteChecksumDivergente         = "lote_checksum_divergente"
	MotivoLoteIncompleto                 = "lote_incompleto"
	MotivoVersaoMotorInvalida            = "versao_motor_invalida"
	MotivoMotorAbaixoDoMinimo            = "motor_abaixo_do_minimo"
	MotivoPoliticaBackupAusente          = "politica_backup_ausente"
	MotivoPoliticaDivergente             = "politica_divergente"
	MotivoCondicaoRecuperacaoAusente     = "condicao_recuperacao_ausente"
	MotivoJanelaInvalida                 = "janela_invalida"
	MotivoIndisponibilidadeNaoAutorizada = "indisponibilidade_nao_autorizada"
	MotivoRetornoNaoInformado            = "retorno_nao_informado"
	MotivoEfeitosNaoInformados           = "efeitos_nao_informados"
)

// Alvo é a seleção declarada da revisão de destino. Exatamente um dos
// campos pode estar preenchido. A resolução de tag ou digest para a
// revisão é responsabilidade do chamador, registrada em RevisaoAlvo.
type Alvo struct {
	Tag    string `json:"tag,omitempty"`
	SHA    string `json:"sha,omitempty"`
	Digest string `json:"digest,omitempty"`
}

// Imagem identifica a imagem candidata pela referência sem digest, pelo
// digest, pela plataforma e pela origem declarada pelo chamador.
type Imagem struct {
	Referencia string `json:"referencia"`
	Digest     string `json:"digest"`
	Plataforma string `json:"plataforma"`
	Origem     string `json:"origem"`
}

// DetalheMigracao traz a avaliação registrada para uma migração nova do
// lote. O checksum declarado precisa coincidir com o checksum calculado
// dos bytes do inventário do alvo.
type DetalheMigracao struct {
	Nome          string `json:"nome"`
	SHA256        string `json:"sha256"`
	Impacto       string `json:"impacto"`
	LocksBackfill string `json:"locks_backfill"`
}

// Entrada reúne somente dados já observados pelo chamador. Nenhum campo
// desta estrutura abre caminho para escrita, rede ou processo externo.
// Os modelos Compose podem conter segredos e nunca entram no plano.
type Entrada struct {
	Instalacao     string
	Perfil         string
	RevisaoServida string
	// RevisaoAlvo é a revisão resolvida do alvo. Com Alvo.SHA válido,
	// o campo pode ficar vazio e a revisão do alvo é derivada dele.
	RevisaoAlvo string
	Alvo        Alvo
	Imagem      Imagem
	// Compose é o contrato efetivo já resolvido, nos mesmos termos de
	// troca.Configuracao. A conferência é a de troca.Preparar, em memória.
	Compose                     troca.Configuracao
	MigracoesBase               lote.Inventario
	MigracoesAlvo               lote.Inventario
	HistoricoBanco              []lote.Registro
	Detalhes                    []DetalheMigracao
	VersaoMotor                 string
	VersaoMotorMinima           string
	PoliticaBackup              string
	PoliticaBackupEsperada      string
	CondicaoRecuperacao         string
	JanelaInicio                string
	JanelaFim                   string
	IndisponibilidadeAutorizada bool
	PossibilidadeRetorno        string
	EfeitosEsperados            []string
}

// Motivo explica uma condição que impede a elegibilidade ou o plano.
type Motivo struct {
	Codigo  string `json:"codigo"`
	Detalhe string `json:"detalhe"`
}

// ResultadoDescoberta é o veredito somente leitura de Descobrir.
type ResultadoDescoberta struct {
	Elegivel bool     `json:"elegivel"`
	Motivos  []Motivo `json:"motivos"`
}

// Codigos devolve os códigos dos motivos na ordem coletada.
func (r ResultadoDescoberta) Codigos() []string {
	codigos := make([]string, 0, len(r.Motivos))
	for _, m := range r.Motivos {
		codigos = append(codigos, m.Codigo)
	}
	return codigos
}

// Contem informa se um código está entre os motivos coletados.
func (r ResultadoDescoberta) Contem(codigo string) bool {
	return slices.Contains(r.Codigos(), codigo)
}

// ErroPreparacao recusa a montagem do plano sem entregar plano parcial.
type ErroPreparacao struct {
	Motivos []Motivo
}

func (e *ErroPreparacao) Error() string {
	codigos := make([]string, 0, len(e.Motivos))
	for _, m := range e.Motivos {
		codigos = append(codigos, m.Codigo)
	}
	return "preparação recusada: " + strings.Join(codigos, ", ")
}

var _ error = (*ErroPreparacao)(nil)

// ContratoComposePlano registra o vínculo efetivo sem os modelos brutos.
type ContratoComposePlano struct {
	Projeto          string   `json:"projeto"`
	RevisaoBase      string   `json:"revisao_base"`
	RevisaoAlvo      string   `json:"revisao_alvo"`
	Referencia       string   `json:"referencia"`
	SHA256ModeloBase string   `json:"sha256_modelo_base"`
	SHA256ModeloAlvo string   `json:"sha256_modelo_alvo"`
	Diferencas       []string `json:"diferencas"`
}

// MigracaoPlano é um item do lote exato aprovado, na ordem de aplicação.
type MigracaoPlano struct {
	Nome          string `json:"nome"`
	Ordem         int    `json:"ordem"`
	SHA256        string `json:"sha256"`
	SQL           string `json:"sql"`
	Impacto       string `json:"impacto"`
	LocksBackfill string `json:"locks_backfill"`
}

// Plano é a estrutura do plano aprovado antes da aprovação e antes do
// backup da tentativa. Não há campo de aprovação nem de backup da
// tentativa: o identificador do backup nasce depois da drenagem, fora
// do plano, e a aprovação é registro separado vinculado ao hash.
type Plano struct {
	Instalacao                  string               `json:"instalacao"`
	Perfil                      string               `json:"perfil"`
	Alvo                        Alvo                 `json:"alvo"`
	RevisaoServida              string               `json:"revisao_servida"`
	RevisaoAlvo                 string               `json:"revisao_alvo"`
	Imagem                      Imagem               `json:"imagem"`
	Compose                     ContratoComposePlano `json:"compose"`
	Lote                        []MigracaoPlano      `json:"lote"`
	ClasseLote                  string               `json:"classe_lote"`
	VersaoMotor                 string               `json:"versao_motor"`
	VersaoMotorMinima           string               `json:"versao_motor_minima"`
	PoliticaBackup              string               `json:"politica_backup"`
	CondicaoRecuperacao         string               `json:"condicao_recuperacao"`
	JanelaInicio                string               `json:"janela_inicio"`
	JanelaFim                   string               `json:"janela_fim"`
	IndisponibilidadeAutorizada bool                 `json:"indisponibilidade_autorizada"`
	PossibilidadeRetorno        string               `json:"possibilidade_retorno"`
	EfeitosEsperados            []string             `json:"efeitos_esperados"`
}

// Serializar entrega a forma canônica compacta do plano. A ordem dos
// campos segue a declaração da estrutura e não há mapas no plano.
func (p Plano) Serializar() ([]byte, error) {
	return json.Marshal(p)
}

// SHA256 é o hash hexadecimal do plano serializado.
func (p Plano) SHA256() string {
	b, err := p.Serializar()
	if err != nil {
		return ""
	}
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

type coletorMotivos struct {
	lista []Motivo
}

func (c *coletorMotivos) incluir(codigo, detalhe string) {
	for _, m := range c.lista {
		if m.Codigo == codigo {
			return
		}
	}
	c.lista = append(c.lista, Motivo{Codigo: codigo, Detalhe: detalhe})
}

func revisaoAlvoEfetiva(e Entrada) string {
	if e.RevisaoAlvo != "" {
		return e.RevisaoAlvo
	}
	if padraoRevisaoPreparacao.MatchString(e.Alvo.SHA) {
		return e.Alvo.SHA
	}
	return ""
}

// Descobrir avalia a elegibilidade apenas com os dados injetados. A
// função não lê disco, rede ou processo, não altera as entradas e não
// chama o motor de troca: troca.Preparar entra só como conferência em
// memória do contrato Compose efetivo. Motivos se acumulam em ordem
// fixa para leitura estável do chamador.
func Descobrir(e Entrada) ResultadoDescoberta {
	c := &coletorMotivos{lista: []Motivo{}}
	if !padraoNomePreparacao.MatchString(e.Instalacao) {
		c.incluir(MotivoInstalacaoInvalida, "instalação ausente ou fora do formato aceito")
	}
	if !padraoNomePreparacao.MatchString(e.Perfil) {
		c.incluir(MotivoPerfilInvalido, "perfil ausente ou fora do formato aceito")
	}
	servidaValida := padraoRevisaoPreparacao.MatchString(e.RevisaoServida)
	if !servidaValida {
		c.incluir(MotivoRevisaoServidaInvalida, "revisão servida ausente ou fora do formato de SHA-1")
	}
	alvoResolvido := revisaoAlvoEfetiva(e)
	alvoValido := padraoRevisaoPreparacao.MatchString(alvoResolvido)
	if !alvoValido {
		c.incluir(MotivoRevisaoAlvoInvalida, "revisão alvo resolvida ausente ou fora do formato de SHA-1")
	}
	if servidaValida && alvoValido && e.RevisaoServida == alvoResolvido {
		c.incluir(MotivoRevisaoJaAtual, "revisão servida já é a revisão alvo")
	}

	selecionados := 0
	for _, valor := range []string{e.Alvo.Tag, e.Alvo.SHA, e.Alvo.Digest} {
		if valor != "" {
			selecionados++
		}
	}
	switch {
	case selecionados == 0:
		c.incluir(MotivoAlvoAusente, "nenhum alvo selecionado entre tag, SHA e digest")
	case selecionados > 1:
		c.incluir(MotivoAlvoAmbiguo, "mais de um alvo selecionado entre tag, SHA e digest")
	default:
		if e.Alvo.Tag != "" && !padraoTagPrep.MatchString(e.Alvo.Tag) {
			c.incluir(MotivoAlvoInvalido, "tag do alvo fora do formato aceito")
		}
		if e.Alvo.SHA != "" && !padraoRevisaoPreparacao.MatchString(e.Alvo.SHA) {
			c.incluir(MotivoAlvoInvalido, "SHA do alvo fora do formato de SHA-1")
		}
		if e.Alvo.Digest != "" && !padraoDigestPreparacao.MatchString(e.Alvo.Digest) {
			c.incluir(MotivoAlvoInvalido, "digest do alvo fora do formato sha256 aceito")
		}
	}
	if e.Alvo.SHA != "" && e.RevisaoAlvo != "" && padraoRevisaoPreparacao.MatchString(e.Alvo.SHA) && e.Alvo.SHA != e.RevisaoAlvo {
		c.incluir(MotivoAlvoDivergente, "SHA do alvo diverge da revisão alvo resolvida")
	}
	if e.Alvo.Digest != "" && padraoDigestPreparacao.MatchString(e.Alvo.Digest) &&
		padraoDigestPreparacao.MatchString(e.Imagem.Digest) && e.Alvo.Digest != e.Imagem.Digest {
		c.incluir(MotivoAlvoDivergente, "digest do alvo diverge do digest da imagem")
	}

	imagemValida := padraoReferenciaPrep.MatchString(e.Imagem.Referencia)
	if !imagemValida {
		c.incluir(MotivoImagemInvalida, "referência da imagem ausente ou fora do formato aceito")
	}
	digestValido := padraoDigestPreparacao.MatchString(e.Imagem.Digest)
	if !digestValido {
		c.incluir(MotivoDigestInvalido, "digest da imagem ausente ou fora do formato sha256 aceito")
	}
	plataformaValida := padraoPlataformaPrep.MatchString(e.Imagem.Plataforma)
	if !plataformaValida {
		c.incluir(MotivoPlataformaInvalida, "plataforma ausente ou fora do formato os/arquitetura aceito")
	}
	if strings.TrimSpace(e.Imagem.Origem) == "" {
		c.incluir(MotivoOrigemAusente, "origem da imagem não informada")
	}

	if planoTroca, err := troca.Preparar(e.Compose); err != nil {
		c.incluir(MotivoComposeForaDoContrato, "contrato Compose efetivo fora da troca exclusiva do app")
	} else {
		v := planoTroca.Dados()
		if servidaValida && v.Base != e.RevisaoServida {
			c.incluir(MotivoRevisaoServidaDivergente, "revisão servida diverge da base do contrato Compose")
		}
		if alvoValido && v.Alvo != alvoResolvido {
			c.incluir(MotivoRevisaoAlvoDivergente, "revisão alvo diverge do alvo do contrato Compose")
		}
		if imagemValida && digestValido && v.Referencia != e.Imagem.Referencia+"@"+e.Imagem.Digest {
			c.incluir(MotivoImagemDivergenteDoContrato, "imagem declarada diverge da referência do contrato Compose")
		}
		if plataformaValida {
			if declarada := plataformaDeclarada(e.Compose.AlvoJSON); declarada != "" && declarada != e.Imagem.Plataforma {
				c.incluir(MotivoPlataformaDivergente, "plataforma declarada diverge da plataforma do contrato Compose")
			}
		}
	}

	if e.HistoricoBanco != nil {
		for _, r := range e.HistoricoBanco {
			if r.SHA256 == "" {
				c.incluir(MotivoLoteChecksumAusente, "registro do histórico sem checksum: "+r.Nome)
			} else if !padraoChecksumPrepare.MatchString(r.SHA256) {
				c.incluir(MotivoLoteChecksumDivergente, "registro do histórico com checksum fora do formato: "+r.Nome)
			}
		}
	}
	diag := lote.Classificar(e.MigracoesBase, e.MigracoesAlvo, e.HistoricoBanco)
	switch diag.Classe {
	case lote.SemMigracoesNovas, lote.RequerEnsaio:
		// Classes que seguem para o plano assistido.
	default:
		detalhe := "classificação do lote: " + string(diag.Classe)
		if diag.Motivo != "" {
			detalhe += " (" + diag.Motivo + ")"
		}
		c.incluir("migracoes_"+string(diag.Classe), detalhe)
	}
	switch diag.Classe {
	case lote.RevisaoInvalida, lote.InventarioInvalido, lote.HistoricoReescrito:
		// Sem inventários confiáveis, os detalhes não são conferidos.
	default:
		conferirDetalhes(e, diag, c)
	}

	cmpMotor, motorOk := compararVersoes(e.VersaoMotor, e.VersaoMotorMinima)
	if !motorOk {
		c.incluir(MotivoVersaoMotorInvalida, "versão do motor ou mínimo exigido fora do formato numérico")
	} else if cmpMotor < 0 {
		c.incluir(MotivoMotorAbaixoDoMinimo, "versão do motor abaixo do mínimo exigido")
	}
	if strings.TrimSpace(e.PoliticaBackup) == "" {
		c.incluir(MotivoPoliticaBackupAusente, "política de backup não informada")
	} else if e.PoliticaBackupEsperada != "" && e.PoliticaBackupEsperada != e.PoliticaBackup {
		c.incluir(MotivoPoliticaDivergente, "política de backup efetiva diverge da política esperada")
	}
	if strings.TrimSpace(e.CondicaoRecuperacao) == "" {
		c.incluir(MotivoCondicaoRecuperacaoAusente, "condição de recuperação não informada")
	}
	inicio, erroInicio := time.Parse(time.RFC3339, e.JanelaInicio)
	fim, erroFim := time.Parse(time.RFC3339, e.JanelaFim)
	if erroInicio != nil || erroFim != nil || !fim.After(inicio) {
		c.incluir(MotivoJanelaInvalida, "janela ausente, fora do formato RFC 3339 ou com fim não posterior ao início")
	}
	if !e.IndisponibilidadeAutorizada {
		c.incluir(MotivoIndisponibilidadeNaoAutorizada, "indisponibilidade não autorizada para a janela")
	}
	if strings.TrimSpace(e.PossibilidadeRetorno) == "" {
		c.incluir(MotivoRetornoNaoInformado, "possibilidade de retorno não informada")
	}
	efeitosValidos := len(e.EfeitosEsperados) > 0
	for _, efeito := range e.EfeitosEsperados {
		if strings.TrimSpace(efeito) == "" {
			efeitosValidos = false
		}
	}
	if !efeitosValidos {
		c.incluir(MotivoEfeitosNaoInformados, "efeitos esperados ausentes ou com item vazio")
	}

	return ResultadoDescoberta{Elegivel: len(c.lista) == 0, Motivos: c.lista}
}

func conferirDetalhes(e Entrada, diag lote.Diagnostico, c *coletorMotivos) {
	porNome := make(map[string]DetalheMigracao, len(e.Detalhes))
	for _, d := range e.Detalhes {
		if !padraoNomeMigracaoPrep.MatchString(d.Nome) {
			c.incluir(MotivoLoteIncompleto, "detalhe de migração com nome fora do formato aceito")
			continue
		}
		if _, repetido := porNome[d.Nome]; repetido {
			c.incluir(MotivoLoteIncompleto, "detalhe de migração repetido: "+d.Nome)
			continue
		}
		porNome[d.Nome] = d
	}
	novas := make(map[string]bool, len(diag.Novas))
	for _, m := range diag.Novas {
		novas[m.Nome] = true
	}
	for nome := range porNome {
		if !novas[nome] {
			c.incluir(MotivoLoteIncompleto, "detalhe sem migração nova correspondente: "+nome)
		}
	}
	for _, m := range diag.Novas {
		d, existe := porNome[m.Nome]
		if !existe {
			c.incluir(MotivoLoteChecksumAusente, "migração nova sem checksum declarado: "+m.Nome)
			continue
		}
		if d.SHA256 == "" {
			c.incluir(MotivoLoteChecksumAusente, "migração nova com checksum ausente: "+m.Nome)
			continue
		}
		if !padraoChecksumPrepare.MatchString(d.SHA256) || d.SHA256 != m.SHA256 {
			c.incluir(MotivoLoteChecksumDivergente, "checksum declarado diverge do checksum dos bytes: "+m.Nome)
			continue
		}
		if strings.TrimSpace(d.Impacto) == "" || strings.TrimSpace(d.LocksBackfill) == "" {
			c.incluir(MotivoLoteIncompleto, "impacto ou locks/backfill não informados: "+m.Nome)
		}
	}
}

// Planejar monta o plano apenas quando a descoberta é elegível. Entrada
// inelegível devolve ErroPreparacao e o plano zero, nunca um plano
// parcial. Nenhum arquivo é gravado e nenhuma aprovação é criada.
func Planejar(e Entrada) (Plano, error) {
	r := Descobrir(e)
	if !r.Elegivel {
		return Plano{}, &ErroPreparacao{Motivos: slices.Clone(r.Motivos)}
	}
	planoTroca, err := troca.Preparar(e.Compose)
	if err != nil {
		return Plano{}, &ErroPreparacao{Motivos: []Motivo{{
			Codigo:  MotivoComposeForaDoContrato,
			Detalhe: "contrato Compose efetivo fora da troca exclusiva do app",
		}}}
	}
	v := planoTroca.Dados()
	diag := lote.Classificar(e.MigracoesBase, e.MigracoesAlvo, e.HistoricoBanco)

	detalhes := make(map[string]DetalheMigracao, len(e.Detalhes))
	for _, d := range e.Detalhes {
		detalhes[d.Nome] = d
	}
	sqlPorCaminho := make(map[string]string, len(e.MigracoesAlvo.Entradas))
	for _, entrada := range e.MigracoesAlvo.Entradas {
		sqlPorCaminho[entrada.Caminho] = entrada.Conteudo
	}
	lotePlano := make([]MigracaoPlano, 0, len(diag.Novas))
	for i, m := range diag.Novas {
		sql := sqlPorCaminho[m.Caminho]
		if sql == "" {
			return Plano{}, &ErroPreparacao{Motivos: []Motivo{{
				Codigo:  MotivoLoteIncompleto,
				Detalhe: "SQL ausente no inventário do alvo: " + m.Nome,
			}}}
		}
		d := detalhes[m.Nome]
		lotePlano = append(lotePlano, MigracaoPlano{
			Nome:          m.Nome,
			Ordem:         i + 1,
			SHA256:        m.SHA256,
			SQL:           sql,
			Impacto:       strings.TrimSpace(d.Impacto),
			LocksBackfill: strings.TrimSpace(d.LocksBackfill),
		})
	}
	inicio, _ := time.Parse(time.RFC3339, e.JanelaInicio)
	fim, _ := time.Parse(time.RFC3339, e.JanelaFim)
	efeitos := make([]string, 0, len(e.EfeitosEsperados))
	for _, efeito := range e.EfeitosEsperados {
		efeitos = append(efeitos, strings.TrimSpace(efeito))
	}
	// troca.Preparar só aceita modelos iguais fora de imagem e
	// COMMIT_SHA; a lista registra exatamente esses dois campos.
	return Plano{
		Instalacao:     e.Instalacao,
		Perfil:         e.Perfil,
		Alvo:           e.Alvo,
		RevisaoServida: e.RevisaoServida,
		RevisaoAlvo:    revisaoAlvoEfetiva(e),
		Imagem:         e.Imagem,
		Compose: ContratoComposePlano{
			Projeto:          v.Projeto,
			RevisaoBase:      v.Base,
			RevisaoAlvo:      v.Alvo,
			Referencia:       v.Referencia,
			SHA256ModeloBase: v.SHA256ModeloBase,
			SHA256ModeloAlvo: v.SHA256ModeloAlvo,
			Diferencas:       []string{"app.environment.COMMIT_SHA", "app.image"},
		},
		Lote:                        lotePlano,
		ClasseLote:                  string(diag.Classe),
		VersaoMotor:                 strings.TrimSpace(e.VersaoMotor),
		VersaoMotorMinima:           strings.TrimSpace(e.VersaoMotorMinima),
		PoliticaBackup:              strings.TrimSpace(e.PoliticaBackup),
		CondicaoRecuperacao:         strings.TrimSpace(e.CondicaoRecuperacao),
		JanelaInicio:                inicio.UTC().Format(time.RFC3339),
		JanelaFim:                   fim.UTC().Format(time.RFC3339),
		IndisponibilidadeAutorizada: e.IndisponibilidadeAutorizada,
		PossibilidadeRetorno:        strings.TrimSpace(e.PossibilidadeRetorno),
		EfeitosEsperados:            efeitos,
	}, nil
}

func plataformaDeclarada(modelo string) string {
	var m map[string]any
	if err := json.Unmarshal([]byte(modelo), &m); err != nil {
		return "\x00plataforma_invalida"
	}
	servicos, _ := m["services"].(map[string]any)
	app, _ := servicos["app"].(map[string]any)
	if app == nil {
		return ""
	}
	valor, existe := app["platform"]
	if !existe {
		return ""
	}
	plataforma, ok := valor.(string)
	if !ok {
		return "\x00plataforma_invalida"
	}
	return plataforma
}

func compararVersoes(a, b string) (int, bool) {
	pa, okA := analisarVersao(a)
	pb, okB := analisarVersao(b)
	if !okA || !okB {
		return 0, false
	}
	for i := 0; i < len(pa) || i < len(pb); i++ {
		va, vb := 0, 0
		if i < len(pa) {
			va = pa[i]
		}
		if i < len(pb) {
			vb = pb[i]
		}
		if va != vb {
			if va < vb {
				return -1, true
			}
			return 1, true
		}
	}
	return 0, true
}

func analisarVersao(v string) ([]int, bool) {
	v = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(v), "v"))
	if v == "" {
		return nil, false
	}
	partesTexto := strings.Split(v, ".")
	if len(partesTexto) > 4 {
		return nil, false
	}
	partes := make([]int, 0, len(partesTexto))
	for _, parte := range partesTexto {
		if parte == "" || len(parte) > 6 {
			return nil, false
		}
		for _, r := range parte {
			if r < '0' || r > '9' {
				return nil, false
			}
		}
		n, err := strconv.Atoi(parte)
		if err != nil {
			return nil, false
		}
		partes = append(partes, n)
	}
	return partes, true
}

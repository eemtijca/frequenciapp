// Verifica recibos de qualificação da aplicação emitidos por autoridade independente.
package autoridade

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	Formato            = 1
	Papel              = "qualificacao-app"
	Aplicativo         = "eemtijca/frequenciapp"
	ContextoAssinatura = "frequenciapp/qualificacao-app/v1"
	limiteManifesto    = 512 << 10
	limiteMigracoes    = 2048
	limiteNovas        = 64
)

var (
	ErrPolitica      = errors.New("política de qualificação indisponível ou inválida")
	ErrVinculo       = errors.New("vínculo da qualificação ausente ou divergente")
	ErrAutenticidade = errors.New("assinatura da qualificação recusada")
	ErrFormato       = errors.New("formato da qualificação recusado")
	ErrVigencia      = errors.New("época ou vigência da qualificação recusada")
	ErrSequencia     = errors.New("sequência da qualificação já consumida ou inválida")
	ErrEnsaio        = errors.New("resultados obrigatórios da qualificação não confirmados")
)

var (
	revisaoValida    = regexp.MustCompile(`^[a-f0-9]{40}$`)
	hashValido       = regexp.MustCompile(`^[a-f0-9]{64}$`)
	digestValido     = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
	referenciaValida = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+(?::[0-9]{1,5})?/[a-z0-9]+(?:[._/-][a-z0-9]+)*@sha256:[a-f0-9]{64}$`)
	migracaoValida   = regexp.MustCompile(`^[0-9]{14}_[a-z0-9_]{1,120}$`)
)

// Politica vem do supervisor protegido, nunca do candidato. A chave é exclusiva
// do qualificador; não reutilize a chave de assinatura do motor de manutenção.
type Politica struct {
	ChavePublica   ed25519.PublicKey
	Epoca          uint64
	ValidadeMaxima time.Duration
}

// Imagem distingue os papéis dos digests OCI e o ID resolvido no Engine. O
// digest na Referencia fixa o índice, se presente, ou o manifesto da plataforma.
type Imagem struct {
	Referencia string `json:"referencia"`
	Indice     string `json:"indice"`
	Manifesto  string `json:"manifesto"`
	Config     string `json:"config"`
	ID         string `json:"id"`
}

// Vinculo identifica a transição e seus insumos selados. Plano e backup são
// opcionais; a ausência também deve coincidir com a expectativa protegida.
type Vinculo struct {
	AlvoOperacional  string `json:"alvoOperacional"`
	Base             string `json:"base"`
	Alvo             string `json:"alvo"`
	ImagemBaseID     string `json:"imagemBaseId"`
	ImagemAlvo       Imagem `json:"imagemAlvo"`
	ModeloBaseSHA256 string `json:"modeloBaseSha256"`
	ModeloAlvoSHA256 string `json:"modeloAlvoSha256"`
	PerfilSHA256     string `json:"perfilSha256"`
	PlanoSHA256      string `json:"planoSha256"`
	BackupSHA256     string `json:"backupSha256"`
}

// Migracao vincula o nome Prisma aos bytes brutos do respectivo migration.sql.
type Migracao struct {
	Nome   string `json:"nome"`
	SHA256 string `json:"sha256"`
}

// Lote contém o histórico-base e o acréscimo ensaiado, ambos na ordem efetiva.
// Uma atualização só do app tem Novas explícito e vazio, não nulo.
type Lote struct {
	Anteriores []Migracao `json:"anteriores"`
	Novas      []Migracao `json:"novas"`
}

// Ensaios são declarações do qualificador, não medições feitas pelo verificador.
type Ensaios struct {
	App       bool `json:"app"`
	Migracoes bool `json:"migracoes"`
}

// Manifesto usa os bytes exatos de json.Marshal, sem quebra de linha.
// EmitidaEm e ExpiraEm estão em segundos Unix UTC.
type Manifesto struct {
	Formato    uint64  `json:"formato"`
	Papel      string  `json:"papel"`
	Aplicativo string  `json:"aplicativo"`
	Epoca      uint64  `json:"epoca"`
	Sequencia  uint64  `json:"sequencia"`
	EmitidaEm  int64   `json:"emitidaEm"`
	ExpiraEm   int64   `json:"expiraEm"`
	Vinculo    Vinculo `json:"vinculo"`
	Lote       Lote    `json:"lote"`
	Ensaios    Ensaios `json:"ensaios"`
}

// Esperado reúne medições independentes e o piso durável lido sob a trava.
// UltimaSequencia é zero apenas para o estado inicial comprovado dessa época.
type Esperado struct {
	Vinculo         Vinculo
	Lote            Lote
	UltimaSequencia uint64
}

// Pacote contém o manifesto e a assinatura destacada Ed25519ctx bruta.
// O chamador não pode modificar os bytes durante a chamada.
type Pacote struct {
	Manifesto  []byte
	Assinatura []byte
}

// Verificador usa uma cópia privada da política e das expectativas protegidas.
type Verificador struct {
	politica Politica
	esperado Esperado
}

// Atestacao confirma somente a autenticidade e o vínculo do recibo. Não
// autoriza partida, dispensa backup ou cria o marcador de escrita do migrador.
type Atestacao struct {
	manifesto Manifesto
	sha256    string
}

// Dados devolve uma cópia do manifesto verificado e o hash dos bytes assinados.
// O valor zero tem hash vazio e não representa uma atestação.
func (a Atestacao) Dados() (Manifesto, string) {
	m := a.manifesto
	m.Lote = m.Lote.copia()
	return m, a.sha256
}

// Preparar fixa a política e o estado atual obtidos fora da evidência.
func Preparar(p Politica, esperado Esperado) (Verificador, error) {
	if len(p.ChavePublica) != ed25519.PublicKeySize || p.Epoca == 0 ||
		p.ValidadeMaxima < time.Second || p.ValidadeMaxima%time.Second != 0 {
		return Verificador{}, ErrPolitica
	}
	if !esperado.Vinculo.valido() || !esperado.Lote.valido() {
		return Verificador{}, ErrVinculo
	}
	p.ChavePublica = slices.Clone(p.ChavePublica)
	esperado.Lote = esperado.Lote.copia()
	return Verificador{p, esperado}, nil
}

// Verificar não lê arquivos, inicia processos ou modifica o estado de replay.
// Agora vem do relógio confiável do supervisor. O mesmo snapshot não deve ser
// reutilizado após uma tentativa consumir a sequência sob a trava operacional.
func (v Verificador) Verificar(p Pacote, agora time.Time) (Atestacao, error) {
	if v.politica.Epoca == 0 {
		return Atestacao{}, ErrPolitica
	}
	if len(p.Manifesto) == 0 || len(p.Manifesto) > limiteManifesto {
		return Atestacao{}, ErrFormato
	}
	if len(p.Assinatura) != ed25519.SignatureSize || ed25519.VerifyWithOptions(v.politica.ChavePublica,
		p.Manifesto, p.Assinatura, &ed25519.Options{Context: ContextoAssinatura}) != nil {
		return Atestacao{}, ErrAutenticidade
	}
	var m Manifesto
	if !decodificar(p.Manifesto, &m) || m.Formato != Formato || m.Papel != Papel || m.Aplicativo != Aplicativo {
		return Atestacao{}, ErrFormato
	}
	if m.Epoca != v.politica.Epoca || agora.IsZero() || m.EmitidaEm <= 0 || m.EmitidaEm > agora.Unix() ||
		m.ExpiraEm <= agora.Unix() || m.ExpiraEm-m.EmitidaEm > int64(v.politica.ValidadeMaxima/time.Second) {
		return Atestacao{}, ErrVigencia
	}
	if m.Sequencia <= v.esperado.UltimaSequencia {
		return Atestacao{}, ErrSequencia
	}
	if m.Vinculo != v.esperado.Vinculo || !m.Lote.confere(v.esperado.Lote) {
		return Atestacao{}, ErrVinculo
	}
	if !m.Ensaios.App || m.Ensaios.Migracoes != (len(m.Lote.Novas) != 0) {
		return Atestacao{}, ErrEnsaio
	}
	h := sha256.Sum256(p.Manifesto)
	return Atestacao{manifesto: m, sha256: hex.EncodeToString(h[:])}, nil
}

// A volta exata pelo codificador recusa campos desconhecidos, duplicados,
// nomes alternativos e formas ambíguas, mesmo com assinatura válida.
func decodificar(b []byte, m *Manifesto) bool {
	if json.Unmarshal(b, m) != nil {
		return false
	}
	canonico, err := json.Marshal(m)
	return err == nil && bytes.Equal(canonico, b)
}

func (v Vinculo) valido() bool {
	return revisaoValida.MatchString(v.Base) && revisaoValida.MatchString(v.Alvo) && v.Base != v.Alvo &&
		digestValido.MatchString(v.ImagemBaseID) && v.ImagemAlvo.valida() &&
		hashValido.MatchString(v.AlvoOperacional) && hashValido.MatchString(v.ModeloBaseSHA256) &&
		hashValido.MatchString(v.ModeloAlvoSHA256) && hashValido.MatchString(v.PerfilSHA256) &&
		(v.PlanoSHA256 == "" || hashValido.MatchString(v.PlanoSHA256)) &&
		(v.BackupSHA256 == "" || hashValido.MatchString(v.BackupSHA256))
}

func (i Imagem) valida() bool {
	if len(i.Referencia) > 255 || !referenciaValida.MatchString(i.Referencia) || !digestValido.MatchString(i.ID) ||
		!digestValido.MatchString(i.Config) || !digestValido.MatchString(i.Manifesto) {
		return false
	}
	_, digest, _ := strings.Cut(i.Referencia, "@")
	if i.Indice == "" {
		return digest == i.Manifesto
	}
	return digest == i.Indice && i.Indice != i.Manifesto
}

func (l Lote) copia() Lote {
	return Lote{Anteriores: slices.Clone(l.Anteriores), Novas: slices.Clone(l.Novas)}
}

func (l Lote) confere(e Lote) bool {
	return l.Novas != nil && slices.Equal(l.Anteriores, e.Anteriores) && slices.Equal(l.Novas, e.Novas)
}

func (l Lote) valido() bool {
	if len(l.Anteriores) == 0 || len(l.Anteriores) > limiteMigracoes || l.Novas == nil ||
		len(l.Novas) > limiteNovas || len(l.Anteriores)+len(l.Novas) > limiteMigracoes {
		return false
	}
	anterior := ""
	for _, grupo := range [][]Migracao{l.Anteriores, l.Novas} {
		for pos, m := range grupo {
			if !migracaoValida.MatchString(m.Nome) || !hashValido.MatchString(m.SHA256) || m.Nome <= anterior ||
				(pos == 0 && anterior != "" && m.Nome[:14] <= anterior[:14]) {
				return false
			}
			anterior = m.Nome
		}
	}
	return true
}

// Vincula as decisões de publicação e desfecho ao corte e aos registros exatos.
package adocao

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"regexp"
	"time"
)

// FaseCatalogo distingue a autorização prévia da decisão após a publicação.
type FaseCatalogo string

const (
	PublicarCatalogo FaseCatalogo = "publicar"
	DesfechoCatalogo FaseCatalogo = "desfecho"
	vigenciaCatalogo              = 5 * time.Second
	dominioCatalogo               = "frequenciapp/corte/catalogo/v1/"
)

var (
	ErrCorteCatalogo        = errors.New("autorização de catálogo não comprovada")
	tentativaCatalogoValida = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
)

// ConsultaCatalogo liga os hashes dos bytes observados à tentativa e ao plano.
// O recibo lido após a publicação pertence somente à decisão de desfecho.
type ConsultaCatalogo struct {
	Vinculo        VinculoBackup `json:"vinculo"`
	Fase           FaseCatalogo  `json:"fase"`
	Tentativa      string        `json:"tentativa"`
	IntencaoSHA256 string        `json:"intencaoSha256"`
	RegistroSHA256 string        `json:"registroSha256"`
	CustodiaSHA256 string        `json:"custodiaSha256"`
	ReciboSHA256   string        `json:"reciboSha256,omitempty"`
	DesfechoSHA256 string        `json:"desfechoSha256,omitempty"`
	Desafio        [32]byte      `json:"desafio"`
}

func (q ConsultaCatalogo) valida() bool {
	if !(ConsultaBackup{Vinculo: q.Vinculo, Desafio: q.Desafio}).Valida() ||
		!tentativaCatalogoValida.MatchString(q.Tentativa) || !sha256Valido.MatchString(q.IntencaoSHA256) ||
		!sha256Valido.MatchString(q.RegistroSHA256) || !sha256Valido.MatchString(q.CustodiaSHA256) {
		return false
	}
	return q.Fase == PublicarCatalogo && q.ReciboSHA256 == "" && q.DesfechoSHA256 == "" ||
		q.Fase == DesfechoCatalogo && sha256Valido.MatchString(q.ReciboSHA256) && sha256Valido.MatchString(q.DesfechoSHA256)
}

// AtestacaoCatalogo é emitida pela autoridade de corte com seu piso atual.
// A consulta e o desafio do assinador impedem reutilizar uma resposta anterior.
type AtestacaoCatalogo struct {
	Consulta         ConsultaCatalogo            `json:"consulta"`
	DesafioAssinador [32]byte                    `json:"desafioAssinador"`
	Estado           EstadoCorteCatalogo         `json:"estado"`
	Assinatura       [ed25519.SignatureSize]byte `json:"assinatura"`
}

// EstadoCorteCatalogo contém fatos atestados pela autoridade de corte.
// A janela aplica-se à fase e à política do vínculo exato da consulta.
type EstadoCorteCatalogo struct {
	CorteVigente      bool   `json:"corteVigente"`
	LegadoRevogado    bool   `json:"legadoRevogado"`
	LegadoDrenado     bool   `json:"legadoDrenado"`
	RegistroPublicado bool   `json:"registroPublicado"`
	Epoca             uint64 `json:"epoca"`
	PisoSHA256        string `json:"pisoSha256"`
	InicioMS          int64  `json:"inicioMs"`
	FimMS             int64  `json:"fimMs"`
	JanelaInicioMS    int64  `json:"janelaInicioMs"`
	JanelaFimMS       int64  `json:"janelaFimMs"`
}

// Mensagem contém os bytes assinados pela autoridade de corte.
func (a AtestacaoCatalogo) Mensagem() []byte {
	return mensagemCatalogo(dominioCatalogo+"atestar-corte", struct {
		Consulta         ConsultaCatalogo    `json:"consulta"`
		DesafioAssinador [32]byte            `json:"desafioAssinador"`
		Estado           EstadoCorteCatalogo `json:"estado"`
	}{a.Consulta, a.DesafioAssinador, a.Estado})
}

func (a AtestacaoCatalogo) verificar(q ConsultaCatalogo, desafio [32]byte, publica ed25519.PublicKey, agora time.Time) error {
	ms := agora.UnixMilli()
	e := a.Estado
	if !q.valida() || a.Consulta != q || desafio == [32]byte{} || desafio == q.Desafio || a.DesafioAssinador != desafio ||
		!e.CorteVigente || !e.LegadoRevogado || !e.LegadoDrenado || e.Epoca == 0 || !sha256Valido.MatchString(e.PisoSHA256) ||
		e.RegistroPublicado != (q.Fase == DesfechoCatalogo) || e.JanelaInicioMS <= 0 || e.InicioMS < e.JanelaInicioMS ||
		ms < e.InicioMS || ms >= e.FimMS || e.FimMS > e.JanelaFimMS || e.FimMS-e.InicioMS > vigenciaCatalogo.Milliseconds() ||
		len(publica) != ed25519.PublicKeySize || !ed25519.Verify(publica, a.Mensagem(), a.Assinatura[:]) {
		return ErrCorteCatalogo
	}
	return nil
}

// DecisaoCatalogo contém a prova de corte e a assinatura independente da fase.
type DecisaoCatalogo struct {
	Atestacao  AtestacaoCatalogo           `json:"atestacao"`
	Assinatura [ed25519.SignatureSize]byte `json:"assinatura"`
}

// Verificar exige a consulta original, com um desafio novo escolhido pelo consumidor.
func (d DecisaoCatalogo) Verificar(q ConsultaCatalogo, publica, corte ed25519.PublicKey, agora time.Time) error {
	if len(publica) != ed25519.PublicKeySize || bytes.Equal(publica, corte) ||
		d.Atestacao.verificar(q, d.Atestacao.DesafioAssinador, corte, agora) != nil ||
		!ed25519.Verify(publica, mensagemCatalogo(dominioCatalogo+string(q.Fase), d.Atestacao), d.Assinatura[:]) {
		return ErrCorteCatalogo
	}
	return nil
}

// VerificadorCatalogo exige uma decisão nova para os bytes observados pelo consumidor.
// A função de consulta é o transporte, não a autoridade para aceitar a decisão.
type VerificadorCatalogo struct {
	publica  ed25519.PublicKey
	corte    ed25519.PublicKey
	consulta func(context.Context, ConsultaCatalogo) (DecisaoCatalogo, error)
}

func NovoVerificadorCatalogo(publica, corte ed25519.PublicKey, consultar func(context.Context, ConsultaCatalogo) (DecisaoCatalogo, error)) (*VerificadorCatalogo, error) {
	if len(publica) != ed25519.PublicKeySize || len(corte) != ed25519.PublicKeySize || bytes.Equal(publica, corte) || consultar == nil {
		return nil, ErrCorteCatalogo
	}
	return &VerificadorCatalogo{publica: bytes.Clone(publica), corte: bytes.Clone(corte), consulta: consultar}, nil
}

// VigenciaCatalogo limita o uso de uma decisão já conferida na fronteira da escrita.
type VigenciaCatalogo struct {
	fim      time.Time
	inicioMS int64
	fimMS    int64
}

func (p VigenciaCatalogo) Vigente(ctx context.Context) bool {
	agora := time.Now()
	ms := agora.UnixMilli()
	return ctx != nil && ctx.Err() == nil && agora.Before(p.fim) && ms >= p.inicioMS && ms < p.fimMS
}

func vigenciaDaAtestacao(e EstadoCorteCatalogo, agora time.Time) VigenciaCatalogo {
	return VigenciaCatalogo{fim: agora.Add(time.UnixMilli(e.FimMS).Sub(agora)), inicioMS: e.InicioMS, fimMS: e.FimMS}
}

func (v *VerificadorCatalogo) Conferir(ctx context.Context, q ConsultaCatalogo) error {
	_, err := v.Decidir(ctx, q)
	return err
}

// Decidir obtém uma decisão fresca e preserva seu limite de uso para o escritor.
func (v *VerificadorCatalogo) Decidir(ctx context.Context, q ConsultaCatalogo) (VigenciaCatalogo, error) {
	if v == nil || v.consulta == nil || ctx == nil || ctx.Err() != nil {
		return VigenciaCatalogo{}, ErrCorteCatalogo
	}
	ctx, cancelar := context.WithTimeout(ctx, 2*time.Second)
	defer cancelar()
	if _, err := rand.Read(q.Desafio[:]); err != nil || !q.valida() {
		return VigenciaCatalogo{}, ErrCorteCatalogo
	}
	d, err := v.consulta(ctx, q)
	if err != nil || ctx.Err() != nil {
		return VigenciaCatalogo{}, ErrCorteCatalogo
	}
	agora := time.Now()
	if err := d.Verificar(q, v.publica, v.corte, agora); err != nil {
		return VigenciaCatalogo{}, err
	}
	return vigenciaDaAtestacao(d.Atestacao.Estado, agora), nil
}

// FonteCorteCatalogo consulta a autoridade independente, sem permissão de escrita.
type FonteCorteCatalogo func(context.Context, ConsultaCatalogo, [32]byte) (AtestacaoCatalogo, error)

// ProvaTravaCatalogo consulta a continuidade do pino cadastrado no guardião.
// Não atesta corte, drenagem ou piso e não entrega o descritor ao assinador.
type ProvaTravaCatalogo func(context.Context, VinculoBackup) error

// AssinadorCatalogo só emite uma decisão depois de conferir uma atestação fresca.
type AssinadorCatalogo struct {
	privada ed25519.PrivateKey
	corte   ed25519.PublicKey
	fonte   FonteCorteCatalogo
	trava   ProvaTravaCatalogo
}

func NovoAssinadorCatalogo(privada ed25519.PrivateKey, corte ed25519.PublicKey, fonte FonteCorteCatalogo, trava ProvaTravaCatalogo) (*AssinadorCatalogo, error) {
	if len(privada) != ed25519.PrivateKeySize || len(corte) != ed25519.PublicKeySize || fonte == nil || trava == nil ||
		!bytes.Equal(privada, ed25519.NewKeyFromSeed(privada.Seed())) || bytes.Equal(privada.Public().(ed25519.PublicKey), corte) {
		return nil, ErrCorteCatalogo
	}
	return &AssinadorCatalogo{privada: bytes.Clone(privada), corte: bytes.Clone(corte), fonte: fonte, trava: trava}, nil
}

func (s *AssinadorCatalogo) Autorizar(ctx context.Context, q ConsultaCatalogo) (DecisaoCatalogo, error) {
	if s == nil || s.fonte == nil || s.trava == nil || ctx == nil || ctx.Err() != nil || !q.valida() {
		return DecisaoCatalogo{}, ErrCorteCatalogo
	}
	ctx, cancelar := context.WithTimeout(ctx, 2*time.Second)
	defer cancelar()
	var desafio [32]byte
	if _, err := rand.Read(desafio[:]); err != nil {
		return DecisaoCatalogo{}, ErrCorteCatalogo
	}
	a, err := s.fonte(ctx, q, desafio)
	agora := time.Now()
	if err != nil || ctx.Err() != nil || a.verificar(q, desafio, s.corte, agora) != nil {
		return DecisaoCatalogo{}, ErrCorteCatalogo
	}
	if s.trava(ctx, q.Vinculo) != nil || !vigenciaDaAtestacao(a.Estado, agora).Vigente(ctx) {
		return DecisaoCatalogo{}, ErrCorteCatalogo
	}
	d := DecisaoCatalogo{Atestacao: a}
	copy(d.Assinatura[:], ed25519.Sign(s.privada, mensagemCatalogo(dominioCatalogo+string(q.Fase), a)))
	return d, nil
}

func mensagemCatalogo(dominio string, v any) []byte {
	b, _ := json.Marshal(v)
	return append([]byte(dominio+"\x00"), b...)
}

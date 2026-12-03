// Vincula a prova de restauração ao conjunto validado sob a trava do ensaio.
package recuperacao

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"

	"regexp"
	"strconv"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

var ErrBackup = errors.New("backup recuperável não comprovado")
var hash = regexp.MustCompile(`^[a-f0-9]{64}$`)
var base = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$`)

// Vinculo é a identidade persistida do conjunto. Não inclui chaves ou caminhos.
type Vinculo struct {
	Base             string `json:"base"`
	ReciboSHA256     string `json:"reciboSha256"`
	DumpSHA256       string `json:"dumpSha256"`
	TestemunhoSHA256 string `json:"testemunhoSha256"`
}

func (v Vinculo) Valido() bool {
	return base.MatchString(v.Base) && hash.MatchString(v.ReciboSHA256) && hash.MatchString(v.DumpSHA256) && hash.MatchString(v.TestemunhoSHA256)
}

// Testemunho, em JSON canônico, é emitido pelo supervisor após observar a
// restauração do conjunto exato em outro cluster descartável. Os retratos
// usam a mesma projeção versionada de esquema, histórico e dados sintéticos.
type Testemunho struct {
	Versao                  int
	AlvoOperacional         string
	RevisaoBase             string
	Origem                  migrador.Identidade
	Conjunto                Conjunto
	DumpSHA256              string
	ClusterRestaurado       string
	RetratoOrigemSHA256     string
	RetratoRestauradoSHA256 string
}

type Conjunto struct {
	Base         string `json:"base"`
	ReciboSHA256 string `json:"reciboSha256"`
}

// Insumos são fixados pelo supervisor. O pin do testemunho é cadastrado fora
// do armazenamento e não pode ser obtido dos bytes apresentados para validação.
// O diretório fica sob custódia exclusiva e fora de qualquer catálogo de expurgo.
type Insumos struct {
	Diretorio, Destinatario, TestemunhoSHA256 string
	Testemunho                                []byte
	Age                                       bool
}

type Comprovada struct {
	v             Vinculo
	alvo, revisao string
}

func (p Comprovada) Vinculo(alvo, revisao string) Vinculo {
	if p.alvo != alvo || p.revisao != revisao {
		return Vinculo{}
	}
	return p.v
}

func sha(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }

// Conferir autentica o testemunho separadamente do catálogo. O adaptador
// confiável deve devolver o digest cifrado do dump após verificar o recibo,
// o escopo e todos os bytes pelo consumidor oficial.
func Conferir(ctx context.Context, alvo, revisao string, origem migrador.Identidade, i Insumos, conferirConjunto func(Conjunto) (string, error)) (Comprovada, error) {
	v, err := ConferirTestemunho(ctx, alvo, revisao, origem, i)
	if err != nil || conferirConjunto == nil {
		return Comprovada{}, ErrBackup
	}
	digest, err := conferirConjunto(Conjunto{Base: v.Base, ReciboSHA256: v.ReciboSHA256})
	if err != nil || digest != v.DumpSHA256 || ctx.Err() != nil {
		return Comprovada{}, ErrBackup
	}
	return Comprovada{v, alvo, revisao}, nil
}

// ConferirTestemunho autentica a prova administrativa sem conferir os artefatos.
// O resultado não é uma recuperação Comprovada.
func ConferirTestemunho(ctx context.Context, alvo, revisao string, origem migrador.Identidade, i Insumos) (Vinculo, error) {
	var t Testemunho
	if ctx == nil || ctx.Err() != nil || len(i.Testemunho) > 8192 || sha(i.Testemunho) != i.TestemunhoSHA256 ||
		json.Unmarshal(i.Testemunho, &t) != nil {
		return Vinculo{}, ErrBackup
	}
	canonico, err := json.Marshal(t)
	cluster, erroCluster := strconv.ParseUint(t.ClusterRestaurado, 10, 64)
	v := Vinculo{t.Conjunto.Base, t.Conjunto.ReciboSHA256, t.DumpSHA256, i.TestemunhoSHA256}
	if err != nil || !bytes.Equal(canonico, i.Testemunho) || !v.Valido() || t.Versao != 1 ||
		t.AlvoOperacional != alvo || t.RevisaoBase != revisao || t.Origem != origem ||
		erroCluster != nil || cluster == 0 || strconv.FormatUint(cluster, 10) != t.ClusterRestaurado || t.ClusterRestaurado == origem.Cluster ||
		!hash.MatchString(t.RetratoOrigemSHA256) || t.RetratoRestauradoSHA256 != t.RetratoOrigemSHA256 {
		return Vinculo{}, ErrBackup
	}
	return v, nil
}

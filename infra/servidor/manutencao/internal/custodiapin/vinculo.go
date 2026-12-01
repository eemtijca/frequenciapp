// Define os pinos esperados da custódia e os vincula à intenção e ao desfecho.
package custodiapin

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

// Vinculo vem da autoridade confiável antes da transferência, nunca do
// armazenamento consultado. Alvo é o hash da instalação e IntencaoSHA256 é
// o hash dos bytes exatos da intenção durável. O produtor autentica o recibo
// e seu escopo antes de fornecer o manifesto, inclusive o destino esperado.
// Membros devem chegar na ordem dump, sidecar do dump, ambiente e seu sidecar
// quando presentes, e recibo por último.
type Vinculo struct {
	Alvo, IntencaoSHA256, ReciboSHA256 string
	Manifesto                          espelho.Manifesto
}

// Desfecho é a evidência terminal já autenticada pela autoridade externa.
// Esta camada verifica o vínculo e não atesta o efeito nem sua quiescência.
type Desfecho struct {
	IntencaoSHA256, Situacao, ProvaSHA256 string
}

// Estado representa a custódia íntegra; nil mantém o pin em aberto. Um
// desfecho preserva o pin e a cópia para auditoria; não concede expurgo.
type Estado struct {
	Desfecho *Desfecho
	Terminal *ReciboTerminal
}

const LimiteRegistro = limites.Recibo

var (
	padraoHash       = regexp.MustCompile(`^[0-9a-f]{64}$`)
	operacaoTerminal = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	padraoBase       = regexp.MustCompile(`^frequenciapp-([0-9]{8}T[0-9]{6}Z)-[0-9a-f]{8}$`)
	ErrVinculo       = errors.New("Vínculo de custódia inválido.")
	ErrCustodia      = errors.New("Custódia ausente, divergente ou indisponível.")
)

func digest(dados []byte) string {
	h := sha256.Sum256(dados)
	return hex.EncodeToString(h[:])
}

// Valido confere os hashes, nomes, tamanhos e a ordem dos membros esperados.
func (v Vinculo) Valido() bool {
	if !padraoHash.MatchString(v.Alvo) || !padraoHash.MatchString(v.IntencaoSHA256) || !padraoHash.MatchString(v.ReciboSHA256) {
		return false
	}
	m := v.Manifesto
	base := padraoBase.FindStringSubmatch(m.Base)
	if base == nil || !m.DestinoValido() ||
		(len(m.Membros) != 3 && len(m.Membros) != 5) {
		return false
	}
	if em, err := time.Parse("20060102T150405Z", base[1]); err != nil || em.Year() < 1 {
		return false
	}
	prefixo := m.Base + ".dump."
	cifra := strings.TrimPrefix(m.Membros[0].Nome, prefixo)
	if cifra != "age" && cifra != "gpg" {
		return false
	}
	nomes := []string{prefixo + cifra}
	if len(m.Membros) == 5 {
		nomes = append(nomes, m.Base+"-ambiente.env."+cifra)
	}
	for i, nome := range nomes {
		a, s := m.Membros[2*i], m.Membros[2*i+1]
		limite, ok := limites.DeNome(a.Nome)
		if a.Nome != nome || !ok || a.Bytes < 1 || a.Bytes > limite || !padraoHash.MatchString(a.SHA256) {
			return false
		}
		linha := a.SHA256 + "  " + nome + "\n"
		if s.Nome != nome+".sha256" || s.Bytes != int64(len(linha)) || s.SHA256 != digest([]byte(linha)) {
			return false
		}
	}
	r := m.Membros[len(m.Membros)-1]
	return r.Nome == m.Base+".confirmado.json" && r.SHA256 == v.ReciboSHA256 && r.Bytes > 0 && r.Bytes <= LimiteRegistro
}

// Valido confere o formato do desfecho e sua correspondência com a intenção.
func (d Desfecho) Valido(v Vinculo) bool {
	return d.IntencaoSHA256 == v.IntencaoSHA256 && padraoHash.MatchString(d.ProvaSHA256) &&
		(d.Situacao == "aplicado" || d.Situacao == "sem-efeito")
}

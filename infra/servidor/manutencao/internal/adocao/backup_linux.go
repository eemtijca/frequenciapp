// Confere a resposta fresca da autoridade independente do backup agendado.
package adocao

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

const LimiteConsultaBackup = 1024

var (
	ErrCorte     = errors.New("corte do escritor não comprovado")
	sha256Valido = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

// VinculoBackup fixa a identidade da instalação, a seleção autenticada e o
// plano que o motor grava na intenção (incluindo o modo agendado).
type VinculoBackup struct {
	Alvo            string `json:"alvo"`
	ManifestoSHA256 string `json:"manifestoSha256"`
	PerfilSHA256    string `json:"perfilSha256"`
	PinosSHA256     string `json:"pinosSha256"`
	PlanoSHA256     string `json:"planoSha256"`
}

// ConsultaBackup não leva caminhos, credenciais, ordem de escrita ou provas
// de corte do solicitante. A autoridade consulta seu próprio cadastro e piso.
type ConsultaBackup struct {
	Vinculo VinculoBackup `json:"vinculo"`
	Desafio [32]byte      `json:"desafio"`
}

func (q ConsultaBackup) Valida() bool {
	v := q.Vinculo
	return q.Desafio != [32]byte{} && sha256Valido.MatchString(v.Alvo) && sha256Valido.MatchString(v.ManifestoSHA256) &&
		sha256Valido.MatchString(v.PerfilSHA256) && sha256Valido.MatchString(v.PinosSHA256) && sha256Valido.MatchString(v.PlanoSHA256)
}

// Mensagem define os bytes da decisão positiva v1. Não emite decisões.
func (q ConsultaBackup) Mensagem() []byte {
	b, _ := json.Marshal(q)
	return append([]byte("frequenciapp/corte/backup-agendado/v1\x00"), b...)
}

// VerificadorBackup contém só a chave pública de uma autoridade distinta da
// seleção de releases. Seu provisionamento é dever da composição confiável.
type VerificadorBackup struct {
	socket  string
	publica ed25519.PublicKey
}

func AbrirVerificadorBackup(socket string, publica ed25519.PublicKey) (*VerificadorBackup, error) {
	if !filepath.IsAbs(socket) || socket == "/" || filepath.Clean(socket) != socket || len(publica) != ed25519.PublicKeySize {
		return nil, ErrCorte
	}
	return &VerificadorBackup{socket, bytes.Clone(publica)}, nil
}

// Conferir faz uma consulta sem cache e só aceita a assinatura do vínculo e
// do desafio desta chamada. Socket presente, resposta vazia e eco recusam.
func (v *VerificadorBackup) Conferir(ctx context.Context, vinculo VinculoBackup) error {
	if v == nil || ctx == nil || len(v.publica) != ed25519.PublicKeySize {
		return ErrCorte
	}
	ctx, cancelar := context.WithTimeout(ctx, 2*time.Second)
	defer cancelar()
	q := ConsultaBackup{Vinculo: vinculo}
	if _, err := rand.Read(q.Desafio[:]); err != nil || !q.Valida() {
		return ErrCorte
	}
	conexao, err := (&net.Dialer{}).DialContext(ctx, "unixpacket", v.socket)
	if err != nil {
		return ErrCorte
	}
	c := conexao.(*net.UnixConn)
	defer c.Close()
	parar := context.AfterFunc(ctx, func() { _ = c.Close() })
	defer parar()
	fim, _ := ctx.Deadline()
	if c.SetDeadline(fim) != nil {
		return ErrCorte
	}
	b, _ := json.Marshal(q)
	if n, err := c.Write(b); err != nil || n != len(b) {
		return ErrCorte
	}
	var assinatura [ed25519.SignatureSize]byte
	n, _, flags, _, err := c.ReadMsgUnix(assinatura[:], nil)
	if err != nil || n != len(assinatura) || flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0 ||
		!ed25519.Verify(v.publica, q.Mensagem(), assinatura[:]) || ctx.Err() != nil {
		return ErrCorte
	}
	return nil
}

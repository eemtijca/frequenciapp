// Consulta decisões de catálogo e atestações de corte em pacotes Unix autenticados.
package adocao

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"net"
	"path/filepath"
	"syscall"
	"time"
)

const limiteCatalogoRPC = 4096

type pedidoAtestacaoCatalogo struct {
	Consulta         ConsultaCatalogo `json:"consulta"`
	DesafioAssinador [32]byte         `json:"desafioAssinador"`
}

// AbrirAssinadorCatalogo usa um canal separado, somente de consulta, à
// autoridade de corte. A identidade de quem abre o listener e a assinatura
// da atestação são verificadas separadamente.
func AbrirAssinadorCatalogo(socketCorte string, privada ed25519.PrivateKey, corte ed25519.PublicKey, uidCorte, gidCorte uint32, trava ProvaTravaCatalogo) (*AssinadorCatalogo, error) {
	if !parCatalogoValido(socketCorte, uidCorte, gidCorte) {
		return nil, ErrCorteCatalogo
	}
	return NovoAssinadorCatalogo(privada, corte, func(ctx context.Context, q ConsultaCatalogo, desafio [32]byte) (AtestacaoCatalogo, error) {
		var a AtestacaoCatalogo
		err := consultarCatalogoRPC(ctx, socketCorte, uidCorte, gidCorte, pedidoAtestacaoCatalogo{q, desafio}, &a)
		return a, err
	}, trava)
}

// AbrirVerificadorCatalogo liga a verificação a um assinador Unix de identidade pinada.
func AbrirVerificadorCatalogo(socket string, publica, corte ed25519.PublicKey, uid, gid uint32) (*VerificadorCatalogo, error) {
	if !parCatalogoValido(socket, uid, gid) {
		return nil, ErrCorteCatalogo
	}
	return NovoVerificadorCatalogo(publica, corte, func(ctx context.Context, q ConsultaCatalogo) (DecisaoCatalogo, error) {
		var d DecisaoCatalogo
		err := consultarCatalogoRPC(ctx, socket, uid, gid, q, &d)
		return d, err
	})
}

func parCatalogoValido(socket string, uid, gid uint32) bool {
	return filepath.IsAbs(socket) && socket != "/" && filepath.Clean(socket) == socket && uid != 0 && gid != 0
}

func consultarCatalogoRPC(ctx context.Context, socket string, uid, gid uint32, pedido, resposta any) error {
	fim, ok := ctx.Deadline()
	if !ok {
		return ErrCorteCatalogo
	}
	conexao, err := (&net.Dialer{}).DialContext(ctx, "unixpacket", socket)
	if err != nil {
		return ErrCorteCatalogo
	}
	c := conexao.(*net.UnixConn)
	defer c.Close()
	parar := context.AfterFunc(ctx, func() { _ = c.Close() })
	defer parar()
	if c.SetDeadline(fim) != nil || !parUnixConfere(c, uid, gid) || ctx.Err() != nil ||
		escreverCatalogoRPC(c, pedido) != nil || lerCatalogoRPC(c, resposta) != nil || ctx.Err() != nil {
		return ErrCorteCatalogo
	}
	return nil
}

// Atender recebe uma consulta na fase permitida para o UID/GID configurado.
// O chamador entrega uma conexão aceita em unixpacket.
func (s *AssinadorCatalogo) Atender(ctx context.Context, c *net.UnixConn, fase FaseCatalogo, uid, gid uint32) error {
	if c == nil {
		return ErrCorteCatalogo
	}
	defer c.Close()
	if ctx == nil || uid == 0 || gid == 0 || c.LocalAddr().Network() != "unixpacket" || (fase != PublicarCatalogo && fase != DesfechoCatalogo) {
		return ErrCorteCatalogo
	}
	ctx, cancelar := context.WithTimeout(ctx, 2*time.Second)
	defer cancelar()
	parar := context.AfterFunc(ctx, func() { _ = c.Close() })
	defer parar()
	fim, _ := ctx.Deadline()
	if c.SetDeadline(fim) != nil || !parUnixConfere(c, uid, gid) {
		return ErrCorteCatalogo
	}
	var q ConsultaCatalogo
	if lerCatalogoRPC(c, &q) != nil || q.Fase != fase {
		return ErrCorteCatalogo
	}
	d, err := s.Autorizar(ctx, q)
	if err != nil || ctx.Err() != nil || time.Now().UnixMilli() >= d.Atestacao.Estado.FimMS {
		return ErrCorteCatalogo
	}
	return escreverCatalogoRPC(c, d)
}

func lerCatalogoRPC(c *net.UnixConn, v any) error {
	var buf [limiteCatalogoRPC]byte
	n, _, flags, _, err := c.ReadMsgUnix(buf[:], nil)
	if err != nil || n == 0 || flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0 || json.Unmarshal(buf[:n], v) != nil {
		return ErrCorteCatalogo
	}
	canonico, err := json.Marshal(v)
	if err != nil || !bytes.Equal(buf[:n], canonico) {
		return ErrCorteCatalogo
	}
	return nil
}

func escreverCatalogoRPC(c *net.UnixConn, v any) error {
	b, err := json.Marshal(v)
	if err != nil || len(b) > limiteCatalogoRPC {
		return ErrCorteCatalogo
	}
	if n, err := c.Write(b); err != nil || n != len(b) {
		return ErrCorteCatalogo
	}
	return nil
}

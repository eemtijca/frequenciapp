// Confere o protocolo de catálogo em uma conexão Unix descartável.
package adocao_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
)

func TestCatalogoRPCConfereIdentidadeFaseERevogacao(t *testing.T) {
	uid, gid := uint32(os.Geteuid()), uint32(os.Getegid())
	if uid == 0 || gid == 0 {
		t.Skip("o assinador do catálogo tem UID e GID não-root")
	}
	pubCorte, privCorte := chavesDeCatalogo(t)
	pubCatalogo, privCatalogo := chavesDeCatalogo(t)
	var chamadas atomic.Int32
	var vigente atomic.Bool
	var travaVigente atomic.Bool
	vigente.Store(true)
	travaVigente.Store(true)
	registro := []byte("catálogo sintético publicado\n")
	digest := fmt.Sprintf("%x", sha256.Sum256(registro))
	publicacao := filepath.Join(t.TempDir(), "catalogo.json")
	receber := func(q adocao.ConsultaCatalogo, desafio [32]byte) adocao.AtestacaoCatalogo {
		chamadas.Add(1)
		b, err := os.ReadFile(publicacao)
		publicado := err == nil && bytes.Equal(b, registro) && q.RegistroSHA256 == digest
		x := adocao.AtestacaoCatalogo{Consulta: q, DesafioAssinador: desafio,
			Estado: estadoSintetico(vigente.Load(), publicado)}
		copy(x.Assinatura[:], ed25519.Sign(privCorte, x.Mensagem()))
		return x
	}
	socketCorte := servirCorteSintetico(t, receber)
	trava := func(_ context.Context, v adocao.VinculoBackup) error {
		if v != consultaDeCatalogo().Vinculo || !travaVigente.Load() {
			return adocao.ErrCorteCatalogo
		}
		return nil
	}
	a, err := adocao.AbrirAssinadorCatalogo(socketCorte, privCatalogo, pubCorte, uid, gid, trava)
	if err != nil {
		t.Fatal(err)
	}
	executar := func(q adocao.ConsultaCatalogo, fase adocao.FaseCatalogo, uidCliente, uidAssinador uint32) (cliente, servidor error) {
		t.Helper()
		socket := filepath.Join(t.TempDir(), "c.sock")
		l, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: socket, Net: "unixpacket"})
		if err != nil {
			t.Fatal(err)
		}
		defer l.Close()
		if err := l.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
			t.Fatal(err)
		}
		v, err := adocao.AbrirVerificadorCatalogo(socket, pubCatalogo, pubCorte, uidAssinador, gid)
		if err != nil {
			t.Fatal(err)
		}
		fim := make(chan error, 1)
		go func() {
			c, err := l.AcceptUnix()
			if err == nil {
				err = a.Atender(t.Context(), c, fase, uidCliente, gid)
			}
			fim <- err
		}()
		return v.Conferir(t.Context(), q), <-fim
	}
	q := consultaDeCatalogo()
	q.RegistroSHA256 = digest
	if cli, srv := executar(q, adocao.PublicarCatalogo, uid, uid); cli != nil || srv != nil || chamadas.Load() != 1 {
		t.Fatalf("publicação válida recusada: cliente=%v servidor=%v", cli, srv)
	}
	for _, tt := range []struct {
		nome               string
		fase               adocao.FaseCatalogo
		cliente, assinador uint32
	}{
		{"fase divergente", adocao.DesfechoCatalogo, uid, uid},
		{"outro cliente", adocao.PublicarCatalogo, uid + 1, uid},
		{"outro assinador", adocao.PublicarCatalogo, uid, uid + 1},
	} {
		t.Run(tt.nome, func(t *testing.T) {
			cli, srv := executar(q, tt.fase, tt.cliente, tt.assinador)
			if !errors.Is(cli, adocao.ErrCorteCatalogo) || !errors.Is(srv, adocao.ErrCorteCatalogo) || chamadas.Load() != 1 {
				t.Fatalf("recusa antes da fonte: cliente=%v servidor=%v consultas=%d", cli, srv, chamadas.Load())
			}
		})
	}
	q.Fase = adocao.DesfechoCatalogo
	q.ReciboSHA256 = strings.Repeat("d", 64)
	q.DesfechoSHA256 = strings.Repeat("e", 64)
	if cli, srv := executar(q, adocao.DesfechoCatalogo, uid, uid); !errors.Is(cli, adocao.ErrCorteCatalogo) || !errors.Is(srv, adocao.ErrCorteCatalogo) || chamadas.Load() != 2 {
		t.Fatalf("desfecho antes da publicação: cliente=%v servidor=%v", cli, srv)
	}
	if err := os.WriteFile(publicacao, registro, 0600); err != nil {
		t.Fatal(err)
	}
	vigente.Store(false)
	if cli, srv := executar(q, adocao.DesfechoCatalogo, uid, uid); !errors.Is(cli, adocao.ErrCorteCatalogo) || !errors.Is(srv, adocao.ErrCorteCatalogo) || chamadas.Load() != 3 {
		t.Fatalf("revogação não foi consultada e recusada: cliente=%v servidor=%v", cli, srv)
	}
	vigente.Store(true)
	travaVigente.Store(false)
	if cli, srv := executar(q, adocao.DesfechoCatalogo, uid, uid); !errors.Is(cli, adocao.ErrCorteCatalogo) || !errors.Is(srv, adocao.ErrCorteCatalogo) || chamadas.Load() != 4 {
		t.Fatalf("desfecho sem continuidade: cliente=%v servidor=%v", cli, srv)
	}
	travaVigente.Store(true)
	if cli, srv := executar(q, adocao.DesfechoCatalogo, uid, uid); cli != nil || srv != nil || chamadas.Load() != 5 {
		t.Fatalf("controle positivo do desfecho: cliente=%v servidor=%v", cli, srv)
	}
	assinador, err := adocao.AbrirAssinadorCatalogo(socketCorte, privCatalogo, pubCorte, uid+1, gid, travaSintetica)
	if err != nil {
		t.Fatal(err)
	}
	q.Desafio = [32]byte{1}
	if _, err := assinador.Autorizar(t.Context(), q); !errors.Is(err, adocao.ErrCorteCatalogo) || chamadas.Load() != 5 {
		t.Fatalf("identidade de corte divergente: err=%v consultas=%d", err, chamadas.Load())
	}
	pubOutra, _ := chavesDeCatalogo(t)
	assinador, err = adocao.AbrirAssinadorCatalogo(socketCorte, privCatalogo, pubOutra, uid, gid, travaSintetica)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := assinador.Autorizar(t.Context(), q); !errors.Is(err, adocao.ErrCorteCatalogo) || chamadas.Load() != 6 {
		t.Fatalf("assinatura de corte divergente: err=%v consultas=%d", err, chamadas.Load())
	}
}

func servirCorteSintetico(t *testing.T, atestar func(adocao.ConsultaCatalogo, [32]byte) adocao.AtestacaoCatalogo) string {
	t.Helper()
	socket := filepath.Join(t.TempDir(), "a.sock")
	l, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: socket, Net: "unixpacket"})
	if err != nil {
		t.Fatal(err)
	}
	fim := make(chan struct{})
	t.Cleanup(func() {
		_ = l.Close()
		<-fim
	})
	go func() {
		defer close(fim)
		for {
			c, err := l.AcceptUnix()
			if err != nil {
				return
			}
			func() {
				defer c.Close()
				if c.SetDeadline(time.Now().Add(time.Second)) != nil {
					return
				}
				var b [4096]byte
				n, _, flags, _, err := c.ReadMsgUnix(b[:], nil)
				if err != nil || flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0 {
					return
				}
				var q struct {
					Consulta         adocao.ConsultaCatalogo `json:"consulta"`
					DesafioAssinador [32]byte                `json:"desafioAssinador"`
				}
				if json.Unmarshal(b[:n], &q) != nil || q.DesafioAssinador == [32]byte{} || q.DesafioAssinador == q.Consulta.Desafio {
					return
				}
				resposta, err := json.Marshal(atestar(q.Consulta, q.DesafioAssinador))
				if err == nil {
					_, _ = c.Write(resposta)
				}
			}()
		}
	}()
	return socket
}

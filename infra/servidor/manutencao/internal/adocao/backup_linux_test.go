// Exercita a decisão de backup no canal Unix, sem autoridade ou dados reais.
package adocao

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestConsultaBackupUsaSomenteODominioFinalV1(t *testing.T) {
	q := ConsultaBackup{Vinculo: VinculoBackup{
		Versao: 1, Alvo: strings.Repeat("a", 64), GeracaoSHA256: strings.Repeat("b", 64),
		PerfilSHA256: strings.Repeat("c", 64), PinosSHA256: strings.Repeat("d", 64),
		ComposicaoSHA256: strings.Repeat("e", 64), PinosComposicaoSHA256: strings.Repeat("f", 64),
		DestinosSHA256: strings.Repeat("1", 64), CatalogoSHA256: strings.Repeat("2", 64),
		PlanoSHA256: strings.Repeat("3", 64),
	}, Desafio: [32]byte{1}}
	if !q.Valida() {
		t.Fatal("vínculo final V1 recusado")
	}
	if !bytes.HasPrefix(q.Mensagem(), []byte("frequenciapp/corte/backup-agendado/final/v1\x00")) {
		t.Fatalf("domínio inesperado: %q", q.Mensagem())
	}
	for _, antigo := range []string{
		"frequenciapp/corte/backup-agendado/v1\x00",
		"frequenciapp/corte/backup-agendado/v2\x00",
	} {
		if bytes.HasPrefix(q.Mensagem(), []byte(antigo)) {
			t.Fatalf("domínio anterior aceito: %q", antigo)
		}
	}
	invalido := q
	invalido.Vinculo.Versao = 0
	if invalido.Valida() {
		t.Fatal("vínculo sem versão final aceito")
	}
}

func TestAbrirVerificadorBackupRecusaIdentidadeIndefinida(t *testing.T) {
	pub, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, caso := range [][2]uint32{{0, 1}, {1, 0}} {
		if _, err := AbrirVerificadorBackup("/canal/socket", pub, caso[0], caso[1]); !errors.Is(err, ErrCorte) {
			t.Fatalf("identidade %v aceita: %v", caso, err)
		}
	}
}

func TestConferirBackupRecusaParDivergente(t *testing.T) {
	pub, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(t.TempDir(), "corte.sock")
	l, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: socket, Net: "unixpacket"})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	v, err := AbrirVerificadorBackup(socket, pub, uint32(os.Getuid())+1, uint32(os.Getgid())+1)
	if err != nil {
		t.Fatal(err)
	}
	servidor := make(chan error, 1)
	go func() {
		_ = l.SetDeadline(time.Now().Add(3 * time.Second))
		c, err := l.AcceptUnix()
		if err != nil {
			servidor <- err
			return
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(time.Second))
		b := make([]byte, LimiteConsultaBackup)
		if n, err := c.Read(b); err == nil || n != 0 {
			servidor <- errors.New("consulta enviada antes da identidade do par")
			return
		}
		servidor <- nil
	}()
	vinculo := VinculoBackup{
		Versao: 1, Alvo: strings.Repeat("a", 64), GeracaoSHA256: strings.Repeat("b", 64),
		PerfilSHA256: strings.Repeat("c", 64), PinosSHA256: strings.Repeat("d", 64),
		ComposicaoSHA256: strings.Repeat("e", 64), PinosComposicaoSHA256: strings.Repeat("f", 64),
		DestinosSHA256: strings.Repeat("1", 64), CatalogoSHA256: strings.Repeat("2", 64),
		PlanoSHA256: strings.Repeat("3", 64),
	}
	if err := v.Conferir(t.Context(), vinculo); !errors.Is(err, ErrCorte) {
		t.Fatalf("par divergente aceito: %v", err)
	}
	if err := <-servidor; err != nil {
		t.Fatal(err)
	}
}

func TestConferirBackupVinculaRespostaACadaConsulta(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(t.TempDir(), "corte.sock")
	l, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: socket, Net: "unixpacket"})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	v, err := AbrirVerificadorBackup(socket, pub, uint32(os.Getuid()), uint32(os.Getgid()))
	if err != nil {
		t.Fatal(err)
	}
	vinculo := VinculoBackup{
		Versao: 1, Alvo: strings.Repeat("a", 64), GeracaoSHA256: strings.Repeat("b", 64),
		PerfilSHA256: strings.Repeat("c", 64), PinosSHA256: strings.Repeat("d", 64),
		ComposicaoSHA256: strings.Repeat("e", 64), PinosComposicaoSHA256: strings.Repeat("f", 64),
		DestinosSHA256: strings.Repeat("1", 64), CatalogoSHA256: strings.Repeat("2", 64),
		PlanoSHA256: strings.Repeat("3", 64),
	}
	var anterior []byte
	for _, caso := range []string{"correta", "repetida", "outra adoção", "outro plano", "excedente", "correta de novo"} {
		t.Run(caso, func(t *testing.T) {
			servidor := make(chan error, 1)
			go func() {
				_ = l.SetDeadline(time.Now().Add(3 * time.Second))
				c, err := l.AcceptUnix()
				if err != nil {
					servidor <- err
					return
				}
				defer c.Close()
				_ = c.SetDeadline(time.Now().Add(time.Second))
				b := make([]byte, LimiteConsultaBackup)
				n, err := c.Read(b)
				if err != nil {
					servidor <- err
					return
				}
				var q ConsultaBackup
				if json.Unmarshal(b[:n], &q) != nil || q.Vinculo != vinculo || !q.Valida() {
					servidor <- errors.New("vínculo não chegou ao guardião")
					return
				}
				if caso == "outra adoção" {
					q.Vinculo.PinosSHA256 = strings.Repeat("f", 64)
				}
				if caso == "outro plano" {
					q.Vinculo.PlanoSHA256 = strings.Repeat("f", 64)
				}
				assinatura := ed25519.Sign(priv, q.Mensagem())
				switch caso {
				case "correta":
					anterior = assinatura
				case "repetida":
					assinatura = anterior
				case "excedente":
					assinatura = append(assinatura, 0)
				}
				_, err = c.Write(assinatura)
				servidor <- err
			}()
			err := v.Conferir(t.Context(), vinculo)
			if e := <-servidor; e != nil {
				t.Fatal(e)
			}
			aceita := caso == "correta" || caso == "correta de novo"
			if aceita && err != nil || !aceita && !errors.Is(err, ErrCorte) {
				t.Fatalf("decisão de corte: %v, aceite esperado: %t", err, aceita)
			}
		})
	}
}

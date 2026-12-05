// Exercita a decisão de backup no canal Unix, sem autoridade ou dados reais.
package adocao

import (
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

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
	v, err := AbrirVerificadorBackup(socket, pub)
	if err != nil {
		t.Fatal(err)
	}
	vinculo := VinculoBackup{strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64), strings.Repeat("d", 64), strings.Repeat("e", 64)}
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

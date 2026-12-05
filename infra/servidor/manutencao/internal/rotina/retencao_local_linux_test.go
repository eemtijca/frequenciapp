// Exercita a rotina com retenção local, flock real e armazenamento descartável.
package rotina_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

const (
	basePiso = "frequenciapp-20000601T000000Z-cccccccc"
	// Ambas as bases protegidas precederiam baseExpurgo na seleção sem pins.
	basePin      = "frequenciapp-20000520T000000Z-aaaaaaaa"
	basePonteiro = "frequenciapp-20000510T000000Z-bbbbbbbb"
	baseExpurgo  = "frequenciapp-20000501T000000Z-dddddddd"
	baseOutra    = "frequenciapp-20000401T000000Z-eeeeeeee"
)

func gravar(t *testing.T, caminho, conteudo string, modo os.FileMode) {
	t.Helper()
	if err := os.WriteFile(caminho, []byte(conteudo), modo); err != nil {
		t.Fatal(err)
	}
}

func copiarSintetico(t *testing.T) rotina.Adocao {
	t.Helper()
	// Caminho curto para o nome do socket Unix.
	raiz, err := os.MkdirTemp("", "rqa-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(raiz) })
	a := instalacao(t, raiz)
	a.DestinatarioGPG = strings.Repeat("A", 40)
	a.DiretorioPostgres = filepath.Join(raiz, "bin")
	if err := os.Mkdir(a.DiretorioPostgres, 0700); err != nil {
		t.Fatal(err)
	}
	a.BinarioGPG = filepath.Join(a.DiretorioPostgres, "gpg")
	gravar(t, filepath.Join(a.DiretorioPostgres, "psql"), `#!/bin/sh
printf '%s\n' '{"cluster":"17","banco":"qa","usuario":"ensaio","versao":170007,"inicio":"2000-01-01T00:00:00Z","socket":true,"primario":true,"schema":true}'
`, 0700)
	gravar(t, filepath.Join(a.DiretorioPostgres, "pg_dump"), "#!/bin/sh\nprintf 'PGDMP-testemunha'\n", 0700)
	gravar(t, filepath.Join(a.DiretorioPostgres, "pg_restore"), "#!/bin/sh\n[ \"$*\" = --list ] && [ \"$(/usr/bin/cat)\" = PGDMP-testemunha ]\n", 0700)
	gravar(t, a.BinarioGPG, "#!/bin/sh\nprintf 'cifra-sintetica:'\nexec /usr/bin/cat\n", 0700)
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(a.Banco.Socket, fmt.Sprintf(".s.PGSQL.%d", a.Banco.Porta)), Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	return a
}

func catalogoHistorico(t *testing.T, a rotina.Adocao, bases ...string) (retencao.Escopo, retencao.Catalogo) {
	t.Helper()
	e := retencao.Escopo{Alvo: "url-cluster-17", Banco: "qa", Schema: "public"}
	c := retencao.Catalogo{Completo: true}
	for _, base := range bases {
		d := filepath.Join(a.DiretorioCopia, base)
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
		dump, dados := base+".dump.gpg", "cópia histórica sintética de "+base
		sidecar := hash(dados) + "  " + dump + "\n"
		em, err := time.Parse("20060102T150405Z", base[13:29])
		if err != nil {
			t.Fatal(err)
		}
		b, err := json.Marshal(map[string]any{
			"versao": 1, "base": base, "em": em,
			"escopo":       map[string]any{"tipo": "schema", "alvo": e.Alvo, "banco": e.Banco, "schema": e.Schema},
			"criptografia": "gpg", "destinatario": a.DestinatarioGPG, "remoto": "",
			"etapas": map[string]any{"local": true, "remotoVerificado": false, "recuperacaoExercitada": false},
			"artefatos": []map[string]string{
				{"nome": dump, "sha256": hash(dados)}, {"nome": dump + ".sha256", "sha256": hash(sidecar)},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		nome := base + ".confirmado.json"
		c.Recibos = append(c.Recibos, retencao.Recibo{Nome: nome, Bytes: b, SHA256: hash(string(b))})
		gravar(t, filepath.Join(d, dump), dados, 0600)
		gravar(t, filepath.Join(d, dump+".sha256"), sidecar, 0600)
		gravar(t, filepath.Join(d, nome), string(b), 0600)
	}
	return e, c
}

func entradaConfirmada(t *testing.T, a rotina.Adocao, b rotina.BackupConfirmado) retencao.Recibo {
	t.Helper()
	nome := b.Conjunto.Base + ".confirmado.json"
	bytes, err := os.ReadFile(filepath.Join(a.DiretorioCopia, b.Conjunto.Base, nome))
	if err != nil {
		t.Fatal(err)
	}
	return retencao.Recibo{Nome: nome, Bytes: bytes, SHA256: b.Conjunto.ReciboSHA256}
}

func TestRotinaRetemUmaCopiaSemBaixarPisoNemLiberarPins(t *testing.T) {
	for _, modo := range []rotina.Modo{rotina.Manual, rotina.Agendado} {
		t.Run(string(modo), func(t *testing.T) {
			a := copiarSintetico(t)
			e := prepararProjecao(t, a, basePiso, baseExpurgo, baseOutra, basePin, basePonteiro)
			*e.Politica.Minimo = 2
			e.Pins.Bases = []string{basePin, basePonteiro}
			f, err := os.Open(caminhoTrava(a))
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			consultas := 0
			r, err := rotina.ExecutarComRetencaoLocal(t.Context(), modo, a, confirmarAdocao, nil,
				func(_ context.Context, adotada rotina.Adocao, b rotina.BackupConfirmado) (rotina.EstadoRetencaoLocal, error) {
					consultas++
					if adotada != a || !errors.Is(syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB), syscall.EWOULDBLOCK) {
						t.Fatal("A autoridade da retenção não foi consultada sob a trava física adotada.")
					}
					j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
					if err != nil || j.Encerradas != 1 || j.Pendente != "" || b.Evidencia.Desfecho != execucao.Aplicado ||
						b.Evidencia.ProvaSHA256 != b.Conjunto.ReciboSHA256 {
						t.Fatalf("Backup ainda não terminal ou sem vínculo: %+v, %v", j, err)
					}
					conferirAcao(t, a, execucao.BackupBanco, b.Evidencia.IntencaoSHA256)
					e.Catalogo.Recibos = append(e.Catalogo.Recibos, entradaConfirmada(t, a, b))
					return e, nil
				})
			if err != nil || consultas != 1 || r.Conjunto.Base == "" || r.RetencaoLocal == nil || r.RetencaoLocal.Desfecho != execucao.Aplicado {
				t.Fatalf("Backup e retenção não confirmados: %+v, %v (%d consultas)", r, err, consultas)
			}
			if _, err := e.Armazenamento.Lstat(baseExpurgo); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("O primeiro conjunto elegível deveria desaparecer, recebido %v", err)
			}
			for _, base := range []string{basePiso, baseOutra, basePin, basePonteiro, r.Conjunto.Base} {
				if _, err := e.Armazenamento.Lstat(base); err != nil {
					t.Fatalf("Conjunto protegido ou não selecionado ausente: %s (%v)", base, err)
				}
			}
			j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
			if err != nil || j.Encerradas != 2 || j.Pendente != "" {
				t.Fatalf("Esperava duas tentativas distintas e conclusivas: %+v, %v", j, err)
			}
			conferirAcao(t, a, execucao.Reter, r.RetencaoLocal.IntencaoSHA256)
		})
	}
}

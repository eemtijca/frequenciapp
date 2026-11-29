// Exercita recusas, repetição e preservação de objetos no armazenamento real.
package espelho_test

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
)

func TestVerificarRecusaCadaMembroAusenteOuAdulterado(t *testing.T) {
	for _, alterar := range []string{"ausente", "mesmo tamanho", "maior", "symlink", "FIFO", "diretório"} {
		t.Run(alterar, func(t *testing.T) {
			c := preparar(t, "age", true)
			for nome, dados := range c.bytes {
				gravar(t, c.destino, nome, dados)
			}
			nomes := []string{base + ".dump.age"}
			if alterar == "ausente" || alterar == "mesmo tamanho" {
				nomes = nomes[:0]
				for _, m := range c.manifesto.Membros {
					nomes = append(nomes, m.Nome)
				}
			}
			for _, nome := range nomes {
				p := filepath.Join(c.destino, nome)
				if err := os.Remove(p); err != nil {
					t.Fatal(err)
				}
				var err error
				switch alterar {
				case "mesmo tamanho":
					dados := bytes.Clone(c.bytes[nome])
					dados[0] ^= 1
					gravar(t, c.destino, nome, dados)
				case "maior":
					gravar(t, c.destino, nome, append(bytes.Clone(c.bytes[nome]), 0))
				case "symlink":
					err = os.Symlink(filepath.Join(c.origem, nome), p)
				case "FIFO":
					err = syscall.Mkfifo(p, 0600)
				case "diretório":
					err = os.Mkdir(p, 0700)
				}
				if err != nil {
					t.Fatal(err)
				}
				if err := c.local.Verificar(context.Background(), c.manifesto); err == nil {
					t.Fatalf("Membro %s aceito: condição %s", nome, alterar)
				}
				if alterar != "ausente" {
					if err := os.Remove(p); err != nil {
						t.Fatal(err)
					}
				}
				gravar(t, c.destino, nome, c.bytes[nome])
			}
			if err := c.local.Verificar(context.Background(), c.manifesto); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestPublicacaoPreservaObjetosExistentes(t *testing.T) {
	for _, estado := range []string{"parcial íntegro", "objeto divergente", "recibo incompleto", "origem incompleta", "membro ausente na origem mas presente no espelho", "cancelado"} {
		t.Run(estado, func(t *testing.T) {
			c := preparar(t, "gpg", false)
			ctx, cancelar := context.WithCancel(context.Background())
			defer cancelar()
			m := c.manifesto.Membros[0]
			preexistentes := map[string][]byte{}
			switch estado {
			case "parcial íntegro":
				preexistentes[m.Nome] = c.bytes[m.Nome]
			case "objeto divergente":
				dados := bytes.Clone(c.bytes[m.Nome])
				dados[0] ^= 1
				preexistentes[m.Nome] = dados
			case "recibo incompleto":
				recibo := base + ".confirmado.json"
				preexistentes[recibo] = c.bytes[recibo]
			case "origem incompleta":
				if err := os.Remove(filepath.Join(c.origem, base+".confirmado.json")); err != nil {
					t.Fatal(err)
				}
			case "membro ausente na origem mas presente no espelho":
				preexistentes[m.Nome] = c.bytes[m.Nome]
				if err := os.Remove(filepath.Join(c.origem, m.Nome)); err != nil {
					t.Fatal(err)
				}
			case "cancelado":
				cancelar()
			}
			ids := map[string]os.FileInfo{}
			for nome, dados := range preexistentes {
				gravar(t, c.destino, nome, dados)
				info, err := os.Lstat(filepath.Join(c.destino, nome))
				if err != nil {
					t.Fatal(err)
				}
				ids[nome] = info
			}
			err := c.local.Publicar(ctx, c.origem, c.manifesto)
			if estado == "parcial íntegro" {
				if err != nil {
					t.Fatal(err)
				}
				conferirArquivos(t, c.destino, c.bytes)
				if err := c.local.Publicar(ctx, c.origem, c.manifesto); err != nil {
					t.Fatalf("Repetição idempotente recusada: %v", err)
				}
			} else {
				if err == nil {
					t.Fatal("Publicação aceitou estado inválido.")
				}
				if estado == "cancelado" && !errors.Is(err, context.Canceled) {
					t.Fatalf("Cancelamento não propagado: %v", err)
				}
				conferirArquivos(t, c.destino, preexistentes)
			}
			for nome, antes := range ids {
				depois, err := os.Lstat(filepath.Join(c.destino, nome))
				if err != nil || !os.SameFile(antes, depois) || !antes.ModTime().Equal(depois.ModTime()) {
					t.Fatalf("Objeto preexistente foi alterado: %s, %v", nome, err)
				}
			}
		})
	}
}

func TestRecusaDestinoDivergenteOuSubstituidoEManifestoInvalido(t *testing.T) {
	c := preparar(t, "gpg", false)
	ctx := context.Background()
	diferente := dirPrivado(t)
	outro := c.manifesto
	outro.Destino = diferente
	if err := c.local.Publicar(ctx, c.origem, outro); err == nil {
		t.Fatal("Publicação aceitou destino errado.")
	}
	for _, alterar := range []func(*espelho.Manifesto){
		func(m *espelho.Manifesto) { m.Membros[0].Nome = "../fora.dump.gpg" },
		func(m *espelho.Manifesto) { m.Membros[1] = m.Membros[0] },
		func(m *espelho.Manifesto) { m.Membros[1].SHA256 = m.Membros[0].SHA256 },
		func(m *espelho.Manifesto) { m.Membros[0].Bytes = 1<<40 + 1 },
	} {
		invalido := c.manifesto
		invalido.Membros = append([]espelho.Membro(nil), invalido.Membros...)
		alterar(&invalido)
		if err := c.local.Publicar(ctx, c.origem, invalido); err == nil {
			t.Fatal("Publicação aceitou manifesto inválido.")
		}
	}
	if err := c.local.Publicar(ctx, c.destino, c.manifesto); err == nil {
		t.Fatal("Origem e destino não são cópias distintas.")
	}
	movido := c.destino + "-movido"
	if err := os.Rename(c.destino, movido); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(c.destino, 0700); err != nil {
		t.Fatal(err)
	}
	if err := c.local.Publicar(ctx, c.origem, c.manifesto); err == nil {
		t.Fatal("Publicação aceitou destino com inode substituído.")
	}
	for _, dir := range []string{diferente, movido, c.destino} {
		conferirArquivos(t, dir, nil)
	}
}

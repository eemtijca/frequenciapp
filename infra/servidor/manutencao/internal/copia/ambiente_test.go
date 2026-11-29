// Confere o conjunto com ambiente opcional pela interface pública do motor de cópia.
package copia

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestCopiaIncluiAmbienteCifradoNoManifesto(t *testing.T) {
	m, origem, _, dir, marca := preparar(t)
	ambiente := filepath.Join(filepath.Dir(marca), "app.env")
	const entrada = "QA_CONFIG=valor-sintético\n"
	if err := os.WriteFile(ambiente, []byte(entrada), 0600); err != nil {
		t.Fatal(err)
	}
	c, err := m.GerarComAmbiente(context.Background(), origem, "public", dir, chaveTeste, ambiente)
	if err != nil {
		t.Fatal(err)
	}
	manifesto, err := m.ConferirManifesto(origem, "public", dir, c, chaveTeste, "destino-sintetico")
	if err != nil || len(manifesto.Membros) != 5 {
		t.Fatalf("Manifesto não inclui os cinco membros: %v, %v", manifesto, err)
	}
	nome := c.Base + "-ambiente.env.gpg"
	conteudo := []byte("CIFRADO:" + entrada) // Contrato do executável sintético.
	sha := fmt.Sprintf("%x", sha256.Sum256(conteudo))
	for arquivo, esperado := range map[string][]byte{
		nome:             conteudo,
		nome + ".sha256": []byte(sha + "  " + nome + "\n"),
	} {
		p := filepath.Join(dir, c.Base, arquivo)
		b, err := os.ReadFile(p)
		if err != nil || string(b) != string(esperado) {
			t.Fatalf("Artefato ou sidecar não confere: %s (%v)", arquivo, err)
		}
		if i, err := os.Lstat(p); err != nil || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 {
			t.Fatalf("Artefato não é privado e regular: %s (%v)", arquivo, err)
		}
		membro := false
		for _, m := range manifesto.Membros {
			if m.Nome == arquivo && m.Bytes == int64(len(esperado)) && m.SHA256 == fmt.Sprintf("%x", sha256.Sum256(esperado)) {
				membro = true
			}
		}
		if !membro {
			t.Fatalf("Metadados não conferem no manifesto: %s", arquivo)
		}
	}
}

func TestCopiaRecusaAmbienteInvalidoSemPublicar(t *testing.T) {
	for _, caso := range []string{"ausente", "link", "fifo", "permissivo", "vazio", "excede limite", "falha tardia da cifra"} {
		t.Run(caso, func(t *testing.T) {
			m, origem, _, dir, marca := preparar(t)
			ambiente := filepath.Join(filepath.Dir(marca), "app.env")
			var err error
			switch caso {
			case "link":
				outro := ambiente + ".alvo"
				if err := os.WriteFile(outro, []byte("APP_QA=sim\n"), 0600); err != nil {
					t.Fatal(err)
				}
				err = os.Symlink(outro, ambiente)
			case "fifo":
				err = syscall.Mkfifo(ambiente, 0600)
			case "permissivo":
				if err := os.WriteFile(ambiente, []byte("APP_QA=sim\n"), 0600); err != nil {
					t.Fatal(err)
				}
				// A máscara do processo não pode transformar o controle em um arquivo privado.
				err = os.Chmod(ambiente, 0644)
			case "vazio":
				err = os.WriteFile(ambiente, nil, 0600)
			case "excede limite":
				err = os.WriteFile(ambiente, []byte(strings.Repeat("x", (1<<20)+1)), 0600)
			case "falha tardia da cifra":
				if err := os.WriteFile(ambiente, []byte("APP_QA=sim\n"), 0600); err != nil {
					t.Fatal(err)
				}
				err = os.WriteFile(m.BinarioGPG, []byte(`#!/bin/sh
entrada=$(/usr/bin/cat) || exit 71
printf 'CIFRA-SINTETICA:%s' "$entrada"
case "$entrada" in APP_QA=sim) exit 74;; esac
`), 0700)
			}
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancelar()
			c, err := m.GerarComAmbiente(ctx, origem, "public", dir, chaveTeste, ambiente)
			if err == nil || c != (Conjunto{}) || ctx.Err() != nil {
				t.Fatalf("O ambiente não foi recusado antes do prazo: %v, %v", c, err)
			}
			if caso == "falha tardia da cifra" && !strings.Contains(err.Error(), "cifrar e persistir o ambiente") {
				t.Fatalf("A falha não chegou à cifra do ambiente: %v", err)
			}
			if strings.Contains(err.Error(), ambiente) || strings.Contains(err.Error(), "APP_QA") {
				t.Fatal("O erro expôs o caminho ou o conteúdo do ambiente.")
			}
			if a, err := os.ReadDir(dir); err != nil || len(a) != 1 || a[0].Name() != ".copia.lock" {
				t.Fatalf("Restou publicação parcial: %v, %v", a, err)
			}
		})
	}
}

func TestCopiaRecusaAmbienteIncompletoOuAdulteradoAntesDaRestauracao(t *testing.T) {
	for _, caso := range []string{"ambiente ausente", "ambiente adulterado", "sidecar trocado"} {
		t.Run(caso, func(t *testing.T) {
			m, origem, destino, dir, marca := preparar(t)
			ambiente := filepath.Join(filepath.Dir(marca), "app.env")
			if err := os.WriteFile(ambiente, []byte("APP_QA=sim\n"), 0600); err != nil {
				t.Fatal(err)
			}
			c, err := m.GerarComAmbiente(t.Context(), origem, "public", dir, chaveTeste, ambiente)
			if err != nil {
				t.Fatal(err)
			}
			p := filepath.Join(dir, c.Base, c.Base+"-ambiente.env.gpg")
			switch caso {
			case "ambiente ausente":
				err = os.Remove(p)
			case "ambiente adulterado":
				err = os.WriteFile(p, []byte("CIFRADO:APP_QA=nao\n"), 0600)
			case "sidecar trocado":
				var sidecar []byte
				sidecar, err = os.ReadFile(filepath.Join(dir, c.Base, c.Base+".dump.gpg.sha256"))
				if err == nil {
					err = os.WriteFile(p+".sha256", sidecar, 0600)
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			if err := m.Conferir(origem, "public", dir, c, chaveTeste); err == nil {
				t.Fatal("Conferência aceitou o conjunto modificado.")
			}
			if err := m.Restaurar(t.Context(), origem, destino, "public", dir, c, chaveTeste); err == nil {
				t.Fatal("Restauração aceitou o conjunto modificado.")
			}
			if _, err := os.Stat(marca); !os.IsNotExist(err) {
				t.Fatalf("A recusa chegou à escrita: %v", err)
			}
		})
	}
}

// Confere a entrega privada do conjunto Dropbox e a recusa de cópias incompletas.
package espelho

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestDropboxBaixaSoConjuntoIntegroTLS(t *testing.T) {
	for _, modo := range []string{"integro", "ausente", "bytes", "excesso", "revisao-atual"} {
		t.Run(modo, func(t *testing.T) {
			d, p, origem, m := cenarioDropbox(t, "simples")
			if err := d.publicarConjunto(t.Context(), origem, m, "", nil); err != nil {
				t.Fatal(err)
			}
			p.mu.Lock()
			p.modo = modo
			if modo == "ausente" {
				delete(p.objetos, m.Base+".confirmado.json")
			}
			p.mu.Unlock()
			pai := filepath.Join(filepath.Dir(origem), "estagio")
			if err := os.Mkdir(pai, 0700); err != nil {
				t.Fatal(err)
			}
			preexistente := filepath.Join(pai, m.Base)
			gravarDropboxTeste(t, preexistente, []byte("preservar"))
			caminho, err := d.Baixar(t.Context(), pai, m)
			if modo != "integro" {
				itens, ler := os.ReadDir(pai)
				if err == nil || caminho != "" || ler != nil || len(itens) != 1 || itens[0].Name() != m.Base {
					t.Fatal("Download inválido entregou caminho ou deixou etapa parcial.")
				}
				if modo == "ausente" && d.publicarConjunto(t.Context(), origem, m, "", nil) == nil {
					t.Fatal("Conjunto remoto incompleto foi reparado.")
				}
				return
			}
			if err != nil || filepath.Dir(caminho) != pai || caminho == preexistente {
				t.Fatalf("Estágio isolado não entregue: %v", err)
			}
			for _, membro := range m.Membros {
				arquivo := filepath.Join(caminho, m.Base, membro.Nome)
				i, err := os.Lstat(arquivo)
				b, ler := os.ReadFile(arquivo)
				if err != nil || i.Mode() != 0600 || ler != nil || fmt.Sprintf("%x", sha256.Sum256(b)) != membro.SHA256 {
					t.Fatal("Artefato não foi materializado com bytes e modo esperados.")
				}
			}
			if b, err := os.ReadFile(preexistente); err != nil || string(b) != "preservar" {
				t.Fatal("Arquivo preexistente não foi preservado.")
			}
		})
	}
}

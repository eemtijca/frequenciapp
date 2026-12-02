// Exercita recusas antes da escrita e a preservação de intenção após falhas.
package espelho

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func TestDropboxRecusaAutoridadeTLS(t *testing.T) {
	for _, caso := range []struct {
		modo    string
		pedidos int
	}{
		{"aplicativo", 0}, {"certificado", 0}, {"hostname", 0}, {"redireciona", 1},
		{"conta", 2}, {"namespace", 2}, {"pasta", 3}, {"somente-leitura", 3},
		{"cursor-repetido", 5}, {"trava", 0}, {"token-link", 0}, {"destino", 0},
	} {
		t.Run(caso.modo, func(t *testing.T) {
			d, p, origem, m := cenarioDropbox(t, caso.modo)
			switch caso.modo {
			case "trava":
				f, err := os.OpenFile(d.adocao.Trava, os.O_RDWR, 0)
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
					t.Fatal(err)
				}
			case "token-link":
				if err := os.Rename(d.adocao.ArquivoToken, d.adocao.ArquivoToken+".real"); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(filepath.Base(d.adocao.ArquivoToken)+".real", d.adocao.ArquivoToken); err != nil {
					t.Fatal(err)
				}
			case "destino":
				m.Destino += "-outro"
			}
			if err := d.publicarConjunto(t.Context(), origem, m, "", nil); err == nil {
				t.Fatal("publicação indevida")
			}
			p.mu.Lock()
			defer p.mu.Unlock()
			if len(p.chamadas) != caso.pedidos || len(p.uploads) != 0 {
				t.Fatalf("efeito inesperado: %v", p.chamadas)
			}
			if _, err := os.Stat(d.adocao.Trava + ".upload.json"); !os.IsNotExist(err) {
				t.Fatal("intenção indevida")
			}
		})
	}
}

func TestDropboxRevogacaoImpedeProximoUploadTLS(t *testing.T) {
	d, p, origem, m := cenarioDropbox(t, "simples")
	pin := strings.Repeat("a", 64)
	revogada := errors.New("Adoção revogada após primeiro upload.")
	validar := func(context.Context) error {
		p.mu.Lock()
		defer p.mu.Unlock()
		if len(p.uploads) == 1 {
			return revogada
		}
		return nil
	}
	if err := d.PublicarAutorizado(t.Context(), origem, m, pin, validar); !errors.Is(err, revogada) {
		t.Fatalf("Revogação não impediu novo envio: %v", err)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.uploads) != 1 || p.objetos[m.Base+".confirmado.json"].ID != "" {
		t.Fatal("Escrita ocorreu após revogação.")
	}
	b, err := os.ReadFile(p.marcador)
	var registro struct{ IntencaoSHA256 string }
	if err != nil || json.Unmarshal(b, &registro) != nil || registro.IntencaoSHA256 != pin {
		t.Fatal("Marcador pendente não identifica a intenção comum.")
	}
}

func TestDropboxPreservaIntencaoTLS(t *testing.T) {
	for _, modo := range []string{"colisao", "resposta-perdida", "resposta-recibo", "revisao", "revisao-atual", "bytes", "excesso", "limite-tempo"} {
		t.Run(modo, func(t *testing.T) {
			d, p, origem, m := cenarioDropbox(t, modo)
			if err := d.publicarConjunto(t.Context(), origem, m, "", nil); err == nil {
				t.Fatal("publicação indevida")
			}
			b, err := os.ReadFile(d.adocao.Trava + ".upload.json")
			if err != nil || !json.Valid(b) || !strings.Contains(string(b), baseTLS) {
				t.Fatal("intenção não preservada")
			}
			p.mu.Lock()
			antes := len(p.chamadas)
			reciboPublicado := p.objetos[baseTLS+".confirmado.json"].ID != ""
			if len(p.uploads) < 1 || reciboPublicado != (modo == "resposta-recibo") {
				t.Error("estado do recibo não corresponde à etapa da falha")
			}
			p.mu.Unlock()
			if err := d.publicarConjunto(t.Context(), origem, m, "", nil); err == nil {
				t.Fatal("repetiu publicação incerta")
			}
			p.mu.Lock()
			depoisPedidos := len(p.chamadas)
			p.mu.Unlock()
			if depoisPedidos != antes {
				t.Fatal("intenção existente não bloqueou a autenticação")
			}
			if reciboPublicado {
				if err := d.Verificar(t.Context(), m); err != nil {
					t.Fatal(err)
				}
				if depois, err := os.ReadFile(d.adocao.Trava + ".upload.json"); err != nil || string(depois) != string(b) {
					t.Fatal("verificação alterou a intenção")
				}
			}
		})
	}
}

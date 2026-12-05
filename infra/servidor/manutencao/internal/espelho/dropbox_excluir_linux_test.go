// Exercita a exclusão condicional de um membro no provedor TLS sintético.
package espelho

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestDropboxExclusaoCondicionalTLS(t *testing.T) {
	const excluir = "/2/files/delete_v2"
	preparar := []string{"/oauth2/token", "/2/users/get_current_account", "/2/files/get_metadata"}
	observar := append(append([]string{}, preparar...), "/2/files/download", "/2/users/get_current_account", "/2/files/get_metadata", "/2/files/list_folder")
	pedido := append(append([]string{}, observar...), excluir)
	for _, caso := range []struct {
		nome    string
		rotas   []string
		removeu bool
	}{
		{"revisao-vigente", pedido, true},
		{"revisao-mudou-na-escrita", pedido, false},
		{"substituicao-no-mesmo-nome", pedido, false},
		{"pasta-movida-apos-releitura", observar[:6], false},
		{"arquivo-movido-apos-releitura", observar, false},
		{"bytes-divergentes", observar[:4], false},
		{"revisao-ausente", preparar, false},
		{"id-fora-do-contrato", preparar, false},
		{"sem-autoridade", nil, false},
		{"revogacao-antes-do-post", observar, false},
		{"publicacao-pendente", nil, false},
		{"prazo-apos-efeito", pedido, true},
		{"resposta-perdida-apos-efeito", pedido, true},
		{"resposta-incompleta-apos-efeito", pedido, true},
		{"resposta-de-outra-revisao", pedido, true},
		{"resposta-de-outro-id", pedido, true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			d, p, origem, manifesto := cenarioDropbox(t, "simples")
			if err := d.publicarConjunto(t.Context(), origem, manifesto, "", nil); err != nil {
				t.Fatal(err)
			}
			membros, _ := manifesto.ordenar()
			nome := membros[0].Nome
			p.mu.Lock()
			objeto := p.objetos[nome]
			originais := maps.Clone(p.objetos)
			esperado := metadadoDropbox{Nome: nome, Caminho: objeto.Caminho, ID: objeto.ID, Revisao: objeto.Revisao, Tamanho: int64(objeto.Tamanho)}
			p.chamadas = nil
			p.depoisDownload = func() {
				switch caso.nome {
				case "pasta-movida-apos-releitura":
					p.modo = "pasta"
				case "arquivo-movido-apos-releitura":
					o := p.objetos[nome]
					o.Caminho = "/fora-da-pasta/" + strings.ToLower(nome)
					p.objetos[nome] = o
				}
			}
			p.atenderExclusao = exclusaoSintetica(t, p, objeto, caso.nome)
			if caso.nome == "bytes-divergentes" {
				p.modo = "bytes"
			}
			p.mu.Unlock()

			negada := errors.New("autoridade sintética revogada")
			consultas := 0
			autorizar := func(context.Context) error {
				consultas++
				p.mu.Lock()
				defer p.mu.Unlock()
				if !reflect.DeepEqual(p.chamadas, observar) {
					t.Error("autoridade consultada fora da fronteira do POST")
				}
				if caso.nome == "revogacao-antes-do-post" {
					return negada
				}
				return nil
			}
			switch caso.nome {
			case "revisao-ausente":
				esperado.Revisao = ""
			case "id-fora-do-contrato":
				esperado.ID = objeto.Caminho
			case "sem-autoridade":
				autorizar = nil
			case "publicacao-pendente":
				gravarDropboxTeste(t, p.marcador, []byte(`{}`))
			case "prazo-apos-efeito":
				d.adocao.PrazoPedido = 350 * time.Millisecond
			}
			err := d.excluirMembroSeRevisao(t.Context(), manifesto, esperado, autorizar)
			if (err == nil) != (caso.nome == "revisao-vigente") {
				t.Errorf("resultado inesperado da exclusão: %v", err)
			}
			if len(caso.rotas) == len(pedido) && caso.nome != "revisao-vigente" && !errors.Is(err, erroDropboxExclusao) {
				t.Error("o pedido sem confirmação não foi sinalizado")
			}
			if caso.nome == "revogacao-antes-do-post" && !errors.Is(err, negada) {
				t.Error("a causa da recusa deveria ser preservada")
			}
			if consultas > 1 || (len(caso.rotas) == len(pedido) && consultas != 1) {
				t.Errorf("consultas de autoridade: %d", consultas)
			}
			p.mu.Lock()
			defer p.mu.Unlock()
			if !reflect.DeepEqual(p.chamadas, caso.rotas) {
				t.Errorf("sequência de pedidos divergente: %v", p.chamadas)
			}
			atual, existe := p.objetos[nome]
			if existe == caso.removeu {
				t.Fatalf("efeito sintético divergente, alvo presente: %t", existe)
			}
			delete(originais, nome)
			outros := maps.Clone(p.objetos)
			delete(outros, nome)
			if !reflect.DeepEqual(originais, outros) {
				t.Error("a exclusão afetou outro membro")
			}
			if caso.nome == "substituicao-no-mesmo-nome" && atual.ID != "id:substituto" {
				t.Error("substituto não preservado")
			}
			if caso.nome == "revisao-mudou-na-escrita" && atual.Revisao != "aabbccddee" {
				t.Error("nova revisão não preservada")
			}
			_, err = os.Stat(p.marcador)
			if (caso.nome == "publicacao-pendente" && err != nil) || (caso.nome != "publicacao-pendente" && !os.IsNotExist(err)) {
				t.Error("marcador de publicação alterado pela primitiva")
			}
		})
	}
}

// Resolve por ID e compara a revisão no momento da escrita, não na listagem.
func exclusaoSintetica(t *testing.T, p *provedorTLS, pin objetoTLS, modo string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var args map[string]string
		if r.Header.Get("Content-Type") != "application/json" || r.Header.Get("Dropbox-API-Arg") != "" ||
			json.NewDecoder(r.Body).Decode(&args) != nil || len(args) != 2 || args["path"] != pin.ID || args["parent_rev"] != pin.Revisao {
			t.Error("POST sem o ID literal e a precondição no corpo JSON")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		atual := p.objetos[pin.Nome]
		switch modo {
		case "revisao-mudou-na-escrita":
			atual.Revisao = "aabbccddee"
		case "substituicao-no-mesmo-nome":
			atual.ID, atual.Revisao = "id:substituto", "0123456789"
		}
		p.objetos[pin.Nome] = atual
		for nome, o := range p.objetos {
			if o.ID != args["path"] || o.Revisao != args["parent_rev"] {
				continue
			}
			delete(p.objetos, nome)
			switch modo {
			case "prazo-apos-efeito":
				<-r.Context().Done()
				return
			case "resposta-perdida-apos-efeito":
				conn, _, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error("não foi possível interromper a conexão da fixture")
					return
				}
				_ = conn.Close()
				return
			case "resposta-incompleta-apos-efeito":
				_, _ = w.Write([]byte(`{"metadata":`))
				return
			case "resposta-de-outra-revisao":
				o.Revisao = "aabbccddee"
			case "resposta-de-outro-id":
				o.ID = "id:outro"
			}
			o.Tag = "file"
			_ = json.NewEncoder(w).Encode(map[string]objetoTLS{"metadata": o})
			return
		}
		w.WriteHeader(http.StatusConflict) // Recusa modelada, sem supor subcódigo do provedor.
	}
}

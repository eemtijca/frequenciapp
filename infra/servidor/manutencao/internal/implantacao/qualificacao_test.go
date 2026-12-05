// Produz recibos sintéticos para os testes públicos da troca sem migração.
package implantacao_test

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
)

func qualificarPedido(t *testing.T, p *implantacao.Pedido, historico []lote.Registro) {
	t.Helper()
	v := p.Plano.Dados()
	_, digest, _ := strings.Cut(v.Referencia, "@")
	imagem := autoridade.Imagem{Referencia: v.Referencia, Manifesto: digest, Config: "sha256:" + id("f"), ID: p.Evidencia.ImagemAlvoID}
	semente := sha256.Sum256([]byte("qualificador sintético da implantação"))
	chave := ed25519.NewKeyFromSeed(semente[:])
	agora := time.Now().Unix()
	m := autoridade.Manifesto{Formato: 1, Papel: "qualificacao-app", Aplicativo: "eemtijca/frequenciapp", Epoca: 1, Sequencia: 1,
		EmitidaEm: agora - 1, ExpiraEm: agora + 120,
		Vinculo: autoridade.Vinculo{AlvoOperacional: p.AlvoOperacional, Base: v.Base, Alvo: v.Alvo, ImagemBaseID: p.AppBase.ImagemID,
			ImagemAlvo: imagem, ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo, PerfilSHA256: id("b")},
		Lote: autoridade.Lote{Novas: []autoridade.Migracao{}}, Ensaios: autoridade.Ensaios{App: true}}
	for _, r := range historico {
		m.Lote.Anteriores = append(m.Lote.Anteriores, autoridade.Migracao{Nome: r.Nome, SHA256: r.SHA256})
	}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	s, err := chave.Sign(nil, b, &ed25519.Options{Context: "frequenciapp/qualificacao-app/v1"})
	if err != nil {
		t.Fatal(err)
	}
	p.Qualificacao = implantacao.Qualificacao{
		Politica: autoridade.Politica{ChavePublica: chave.Public().(ed25519.PublicKey), Epoca: 1, ValidadeMaxima: 5 * time.Minute},
		Pacote:   autoridade.Pacote{Manifesto: b, Assinatura: s}, ImagemAlvo: imagem, PerfilSHA256: id("b"),
	}
}

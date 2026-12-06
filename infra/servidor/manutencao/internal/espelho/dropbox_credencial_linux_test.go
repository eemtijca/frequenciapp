// Verifica que a credencial pinada não reabre o caminho do token.
package espelho

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

func TestCredencialPinadaNaoReabreArquivoToken(t *testing.T) {
	adocao := AdocaoDropbox{
		Conta: "dbid:conta", Aplicativo: "token", Namespace: "123", PastaID: "id:pasta", Pasta: "/copias",
		ArquivoToken: "/nao-existe/token.json", Trava: "/nao-existe/trava",
		LimiteBytes: limites.Cifra, PrazoPedido: time.Second,
	}
	credencial, err := json.Marshal(credencialDropbox{ClientID: "token", ClientSecret: "segredo", RefreshToken: "renovacao"})
	if err != nil {
		t.Fatal(err)
	}
	d, err := AbrirDropboxComCredencial(adocao, credencial)
	if err != nil {
		if strings.Contains(err.Error(), "CA") {
			t.Skip("bundle de CAs do sistema indisponível")
		}
		t.Fatal(err)
	}
	c, err := d.credencial()
	if err != nil || c.ClientID != "token" || c.ClientSecret != "segredo" || c.RefreshToken != "renovacao" {
		t.Fatalf("credencial pinada não foi usada: %+v, %v", c, err)
	}
	semCredencial, err := AbrirDropbox(adocao)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := semCredencial.credencial(); err == nil {
		t.Fatal("caminho ausente deveria recusar sem credencial pinada")
	}
}

// Confere que o status distingue pin opcional ausente de inventário inválido.
package diagnostico

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func instalacaoStatus(t *testing.T, acao string) string {
	t.Helper()
	d := t.TempDir()
	journal := "dados/journal/" + operacaoTeste
	gravarTeste(t, d, "perfil.json", `{"versao":2,"alvo":"`+alvoTeste+`"}`)
	intencao := fmt.Sprintf(`{"versao":1,"operacao":%q,"alvo":%q,"acao":%q}`, operacaoTeste, alvoTeste, acao)
	gravarTeste(t, d, journal+"/intencao.json", intencao)
	fim := fmt.Sprintf(`{"versao":1,"operacao":%q,"alvo":%q,"intencaoSha256":%q,"status":0}`, operacaoTeste, alvoTeste, shaHex([]byte(intencao)))
	gravarTeste(t, d, journal+"/concluida.json", fim)
	return d
}

func conferirStatusPin(t *testing.T, d string, esperado int, motivo string) {
	t.Helper()
	resultado, codigo := Status(d, alvoTeste)
	saida := jsonTeste(t, resultado)
	if codigo != esperado || !strings.Contains(saida, motivo) {
		t.Fatalf("status=%d, esperado=%d, motivo=%q: %s", codigo, esperado, motivo, saida)
	}
}

func TestStatusAceitaPinOpcionalAusente(t *testing.T) {
	d := instalacaoStatus(t, "backup-banco")
	conferirStatusPin(t, d, 0, `"resultado":"sem_pendencia_no_recorte"`)
}

func TestStatusRecusaPinObrigatorioAusente(t *testing.T) {
	d := instalacaoStatus(t, "atualizar")
	conferirStatusPin(t, d, 3, `"motivo":"pin_nao_verificado"`)
}

func TestStatusRecusaPinsComoLinkSimbolico(t *testing.T) {
	d := instalacaoStatus(t, "backup-banco")
	if err := os.Symlink(t.TempDir(), filepath.Join(d, "dados", "pins")); err != nil {
		t.Fatal(err)
	}
	conferirStatusPin(t, d, 3, `"motivo":"pin_nao_verificado"`)
}

func TestStatusRecusaPinsComoArquivo(t *testing.T) {
	d := instalacaoStatus(t, "backup-banco")
	if err := os.WriteFile(filepath.Join(d, "dados", "pins"), []byte("não é diretório"), 0600); err != nil {
		t.Fatal(err)
	}
	conferirStatusPin(t, d, 3, `"motivo":"pin_nao_verificado"`)
}

func TestStatusRecusaOperacaoDePinComoArquivo(t *testing.T) {
	d := instalacaoStatus(t, "atualizar")
	pins := filepath.Join(d, "dados", "pins")
	if err := os.MkdirAll(pins, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pins, operacaoTeste), []byte("não é diretório"), 0600); err != nil {
		t.Fatal(err)
	}
	conferirStatusPin(t, d, 3, `"motivo":"pin_nao_verificado"`)
}

func TestStatusRecusaPinsIlegivel(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("o caso exige usuário não privilegiado; o CI roda como runner")
	}
	d := instalacaoStatus(t, "backup-banco")
	pins := filepath.Join(d, "dados", "pins")
	if err := os.MkdirAll(pins, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(pins, 0000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(pins, 0700) })
	if _, err := os.ReadDir(pins); !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("a restrição de permissão não produziu EACCES real: %v", err)
	}
	conferirStatusPin(t, d, 3, `"motivo":"pin_nao_verificado"`)
}

func TestStatusRecusaOperacaoDePinComoLinkSimbolico(t *testing.T) {
	d := instalacaoStatus(t, "backup-banco")
	pins := filepath.Join(d, "dados", "pins")
	if err := os.MkdirAll(pins, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(pins, operacaoTeste)); err != nil {
		t.Fatal(err)
	}
	conferirStatusPin(t, d, 3, `"motivo":"pin_nao_verificado"`)
}

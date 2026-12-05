// Exercita o diagnóstico de um pin e seus artefatos por meio de status.
package diagnostico

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestStatusConferePinDeAtualizacaoSemMigracao(t *testing.T) {
	d := t.TempDir()
	pasta := "dados/pins/" + operacaoTeste + "/"
	journal := "dados/journal/" + operacaoTeste + "/"
	const base = "frequenciapp-20261129T033000Z-defabc12"
	const dump = base + ".dump.gpg"
	const recibo = base + ".confirmado.json"
	const cifrado = "conteúdo sintético cifrado"
	definir := func(obj any) string {
		t.Helper()
		b, e := json.Marshal(obj)
		if e != nil {
			t.Fatal(e)
		}
		return string(b)
	}
	item := func(n, s string) map[string]string { return map[string]string{"nome": n, "sha256": shaHex([]byte(s))} }
	checksum := shaHex([]byte(cifrado)) + "  " + dump + "\n"
	itens := []map[string]string{item(dump, cifrado), item(dump+".sha256", checksum)}
	r := definir(map[string]any{"versao": 1, "base": base, "em": "2026-11-29T03:30:00Z", "escopo": map[string]string{"tipo": "schema", "alvo": alvoTeste, "banco": "qa", "schema": "public"}, "criptografia": "gpg", "destinatario": "QA", "remoto": "", "etapas": map[string]bool{"local": true, "remotoVerificado": false, "recuperacaoExercitada": false}, "artefatos": itens})
	ponteiro := definir(map[string]string{"arquivo": dump, "sha256": itens[0]["sha256"], "recibo": recibo})
	i := definir(map[string]any{"versao": 1, "acao": "atualizar", "alvo": alvoTeste, "operacao": operacaoTeste})
	for n, s := range map[string]string{"perfil.json": definir(map[string]any{"versao": 2, "alvo": alvoTeste}), journal + "intencao.json": i, journal + "concluida.json": definir(map[string]any{"versao": 1, "status": 0, "alvo": alvoTeste, "operacao": operacaoTeste, "intencaoSha256": shaHex([]byte(i))}), pasta + dump: cifrado, pasta + dump + ".sha256": checksum, pasta + recibo: r, pasta + "ponteiro.json": ponteiro, pasta + "pin.json": definir(map[string]any{"versao": 1, "operacao": operacaoTeste, "alvo": alvoTeste, "arquivos": append(itens, item(recibo, r), item("ponteiro.json", ponteiro))})} {
		gravarTeste(t, d, n, s)
	}
	conferir := func() (int, string) {
		t.Helper()
		resultado, c := Status(d, alvoTeste)
		return c, jsonTeste(t, resultado)
	}
	if c, s := conferir(); c != 0 || !strings.Contains(s, `"encerradas_no_recorte":1`) {
		t.Fatalf("pin íntegro rejeitado: %d %s", c, s)
	}
	gravarTeste(t, d, pasta+dump, "conteúdo alterado")
	if c, s := conferir(); c != 3 || !strings.Contains(s, `"motivo":"pin_nao_verificado"`) {
		t.Fatalf("pin adulterado aceito: %d %s", c, s)
	}
	iBackup := definir(map[string]any{"versao": 1, "acao": "backup-banco", "alvo": alvoTeste, "operacao": operacaoTeste})
	gravarTeste(t, d, journal+"intencao.json", iBackup)
	gravarTeste(t, d, journal+"concluida.json", definir(map[string]any{"versao": 1, "status": 0, "alvo": alvoTeste, "operacao": operacaoTeste, "intencaoSha256": shaHex([]byte(iBackup))}))
	if c, s := conferir(); c != 3 || !strings.Contains(s, `"motivo":"pin_nao_verificado"`) {
		t.Fatalf("pin adulterado de backup aceito: %d %s", c, s)
	}
	gravarTeste(t, d, pasta+dump, cifrado)
	if c, s := conferir(); c != 0 || !strings.Contains(s, `"encerradas_no_recorte":1`) {
		t.Fatalf("pin íntegro de backup rejeitado: %d %s", c, s)
	}
}

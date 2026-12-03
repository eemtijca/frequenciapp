// Exercita o diagnóstico combinado de configuração e histórico de migrações.
package diagnostico

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestPlanejarAtualizacaoDistingueLoteDeMudancaDeTopologia(t *testing.T) {
	d := t.TempDir()
	const arquivo = "prisma/migrations/20261129030000_teste/migration.sql"
	const sql = "CREATE TABLE public.fixture_go (id integer);\n"
	base, alvo := strings.Repeat("a", 40), strings.Repeat("b", 40)
	root := map[string]string{"caminho": "prisma/migrations", "modo": "040000"}
	const antiga = "20261128030000_inicial"
	const anterior = "CREATE TABLE public.inicial (id integer);\n"
	entradasBase := []map[string]string{
		root,
		{"caminho": "prisma/migrations/" + antiga, "modo": "040000"},
		{"caminho": "prisma/migrations/" + antiga + "/migration.sql", "modo": "100644", "conteudo": anterior},
	}
	inventarios := map[string]any{
		"base": map[string]any{"revisao": base, "entradas": entradasBase},
		"alvo": map[string]any{"revisao": alvo, "primeiroPai": base, "entradas": append(entradasBase,
			map[string]string{"caminho": "prisma/migrations/20261129030000_teste", "modo": "040000"},
			map[string]string{"caminho": arquivo, "modo": "100644", "conteudo": sql})},
		"historico": []any{map[string]any{"nome": antiga, "sha256": shaHex([]byte(anterior)), "completa": true}},
	}
	b, err := json.Marshal(inventarios)
	if err != nil {
		t.Fatal(err)
	}
	gravarTeste(t, d, "inventario.json", string(b))
	gravarTeste(t, d, "base.json", `{"name":"qa","services":{"app":{"image":"app:1"},"db":{}}}`)
	gravarTeste(t, d, "alvo.json", `{"name":"qa","services":{"app":{"image":"app:2"},"db":{}}}`)
	conferir := func() (int, string) {
		t.Helper()
		resultado, c := PlanejarAtualizacao(filepath.Join(d, "base.json"), filepath.Join(d, "alvo.json"), filepath.Join(d, "inventario.json"))
		return c, jsonTeste(t, resultado)
	}
	if c, s := conferir(); c != 3 || !strings.Contains(s, `"migracoes":"requer_ensaio"`) || !strings.Contains(s, `"autoriza_mutacao":false`) || strings.Contains(s, "CREATE TABLE") {
		t.Fatalf("inventário: %d %s", c, s)
	}
	gravarTeste(t, d, "alvo.json", `{"name":"qa","services":{"app":{"image":"app:2"},"db":{},"caddy":{}}}`)
	if c, s := conferir(); c != 3 || !strings.Contains(s, `"resultado":"configuracao_diferente"`) {
		t.Fatalf("topologia: %d %s", c, s)
	}
}

// Exercita a conferência local de conjuntos de backup no formato existente.
package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVerificaBackupExistenteVinculadoASuaAutoridade(t *testing.T) {
	d := t.TempDir()
	const base = "frequenciapp-20261129T033000Z-defabc12"
	const nome = base + ".dump.gpg"
	const recibo = base + ".confirmado.json"
	const dados = "ARTEFATO_CIFRADO_SINTETICO"
	hash := func(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
	gravarTeste(t, d, nome, dados)
	checksum := hash(dados) + "  " + nome + "\n"
	gravarTeste(t, d, nome+".sha256", checksum)
	r := fmt.Sprintf(`{"versao":1,"base":%q,"em":"2026-11-29T03:30:00.000Z","escopo":{"tipo":"schema","alvo":%q,"banco":"qa","schema":"public"},"criptografia":"gpg","destinatario":"QA","remoto":"privado:QA","etapas":{"local":true,"remotoVerificado":true,"recuperacaoExercitada":false},"artefatos":[{"nome":%q,"sha256":%q},{"nome":%q,"sha256":%q}]}`, base, alvoTeste, nome, hash(dados), nome+".sha256", hash(checksum))
	gravarTeste(t, d, recibo, r)
	args := []string{"verificar-backup", "--diretorio", d, "--recibo", recibo, "--sha256", hash(r), "--alvo", alvoTeste, "--banco", "qa", "--schema", "public"}
	if c, s := rodarTeste(args...); c != 0 || !strings.Contains(s, `"resultado":"artefatos_locais_integros"`) || !strings.Contains(s, `"autoriza_mutacao":false`) || strings.Contains(s, "privado:QA") {
		t.Fatalf("conjunto íntegro: %d %s", c, s)
	}
	gravarTeste(t, d, recibo, r+"\n")
	if c, s := rodarTeste(args...); c != 3 || !strings.Contains(s, "recibo_divergente") {
		t.Fatalf("recibo alterado: %d %s", c, s)
	}
	gravarTeste(t, d, recibo, r)
	args[10] = "outro"
	if c, s := rodarTeste(args...); c != 3 || !strings.Contains(s, "escopo_divergente") {
		t.Fatalf("banco alterado: %d %s", c, s)
	}
	args[10] = "qa"
	gravarTeste(t, d, nome, "outros bytes")
	if c, s := rodarTeste(args...); c != 3 || !strings.Contains(s, "artefato_divergente") {
		t.Fatalf("artefato alterado: %d %s", c, s)
	}
	if e := os.Remove(filepath.Join(d, nome)); e != nil {
		t.Fatal(e)
	}
	if e := os.Symlink(filepath.Join(d, nome+".sha256"), filepath.Join(d, nome)); e != nil {
		t.Fatal(e)
	}
	if c, s := rodarTeste(args...); c != 3 || !strings.Contains(s, "artefato_divergente") {
		t.Fatalf("link aceito: %d %s", c, s)
	}
}

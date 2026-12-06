package execucao

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestValidacaoCanonicaDoEscritorExterno(t *testing.T) {
	alvo := strings.Repeat("a", 64)
	plano := strings.Repeat("b", 64)
	operacao := novaOperacao()
	i := intencao{
		Versao: versaoJournal, Operacao: operacao, Alvo: alvo,
		Pedido: Pedido{Acao: BackupBanco, PlanoSHA256: plano}, Em: time.Now().UTC(),
	}
	b, err := codificar(i)
	if err != nil {
		t.Fatal(err)
	}
	tentativa, err := ValidarIntencaoExata(b, alvo)
	if err != nil || tentativa.Operacao != operacao || tentativa.Pedido != i.Pedido {
		t.Fatalf("intenção canônica recusada: %v", err)
	}
	if _, err := ValidarIntencaoExata(append(b, '\n'), alvo); err == nil {
		t.Fatal("intenção com byte extra aceita")
	}
	if _, err := ValidarIntencaoExata(b, strings.Repeat("c", 64)); err == nil {
		t.Fatal("intenção com alvo divergente aceita")
	}
	c, err := codificar(conclusao{Versao: versaoJournal, Em: time.Now().UTC(),
		Evidencia: Evidencia{IntencaoSHA256: tentativa.IntencaoSHA256, Desfecho: Aplicado, ProvaSHA256: strings.Repeat("d", 64)}})
	if err != nil {
		t.Fatal(err)
	}
	if e, err := ValidarConclusaoExata(tentativa, c); err != nil || e.Desfecho != Aplicado {
		t.Fatalf("desfecho canônico recusado: %v", err)
	}
	var alterado map[string]any
	if json.Unmarshal(c, &alterado) != nil {
		t.Fatal("desfecho inválido no cenário")
	}
	alterado["extra"] = true
	comExtra, _ := json.Marshal(alterado)
	if _, err := ValidarConclusaoExata(tentativa, append(comExtra, '\n')); err == nil {
		t.Fatal("desfecho com campo extra aceito")
	}
}

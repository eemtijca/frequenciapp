// Valida a política de automação na configuração e na situação.
package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestConfigAutomacaoAusenteEquivaleAManual(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	delete(ambiente.Mapa["atualizacao"].(map[string]any), "automacao")
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	cfg, err := carregarConfig(ambiente.Caminho)
	if err != nil {
		t.Fatalf("configuração legada deveria carregar: %v", err)
	}
	if cfg.Atualizacao.Automacao != "manual" {
		t.Fatalf("automação efetiva %q, esperava manual", cfg.Atualizacao.Automacao)
	}
}

func TestConfigAutomacaoAceitaModosFechados(t *testing.T) {
	for _, modo := range []string{"manual", "preparo", "completa"} {
		t.Run(modo, func(t *testing.T) {
			ambiente := criarAmbienteTeste(t)
			ambiente.Mapa["atualizacao"].(map[string]any)["automacao"] = modo
			gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
			cfg, err := carregarConfig(ambiente.Caminho)
			if err != nil {
				t.Fatalf("modo %s deveria ser aceito: %v", modo, err)
			}
			if cfg.Atualizacao.Automacao != modo {
				t.Fatalf("modo %q, esperava %q", cfg.Atualizacao.Automacao, modo)
			}
		})
	}
}

func TestConfigAutomacaoRecusaValorInvalido(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.Mapa["atualizacao"].(map[string]any)["automacao"] = "automatica"
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	_, err := carregarConfig(ambiente.Caminho)
	f := exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "configuracao_invalida" {
		t.Fatalf("motivo %q, esperava configuracao_invalida", f.motivo)
	}
}

func TestSituacaoExpoeAutomacaoEfetiva(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.Mapa["atualizacao"].(map[string]any)["automacao"] = "completa"
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	cfg, err := carregarConfig(ambiente.Caminho)
	if err != nil {
		t.Fatal(err)
	}
	ambiente.CFG = cfg
	resp, err := comandoSituacao(&opcoes{config: ambiente.Caminho})
	if err != nil {
		t.Fatal(err)
	}
	dados, _ := json.Marshal(resp.Dados)
	var corpo struct {
		Atualizacao map[string]any `json:"atualizacao"`
	}
	if err := json.Unmarshal(dados, &corpo); err != nil {
		t.Fatal(err)
	}
	if corpo.Atualizacao["automacao"] != "completa" {
		t.Fatalf("situacao JSON sem automação completa: %s", dados)
	}
	if !strings.Contains(resp.Mensagem, "automação completa") {
		t.Fatalf("texto da situação sem modo efetivo: %s", resp.Mensagem)
	}
}

// Reserva durável de uma tentativa até que seus efeitos no banco estejam encerrados.
package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

func caminhoPendencia(cfg *config) string {
	return cfg.CaminhoTrava + ".pendente.json"
}

func verificarPendencia(cfg *config) *falha {
	caminho := caminhoPendencia(cfg)
	if _, err := os.Lstat(caminho); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	f := falhaEstadoIncerto("Há uma tentativa pendente ou não foi possível inspecionar seu registro.",
		"Confira o registro de pendência e comprove o término do trabalho antes de liberar a operação.")
	f.dados = map[string]any{"pendencia": caminho}
	return f
}

// Chamado sob a trava antes do primeiro comando delegado. Não se apaga em pânico ou morte do processo.
func iniciarPendencia(cfg *config, operacao, scratch string) (func(error) error, error) {
	sufixo, err := novoTokenControle()
	if err != nil {
		return nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível identificar a tentativa.")
	}
	tentativa := prefixoControleBanco + sufixo
	identidade := map[string]string{
		"tentativa":  tentativa,
		"operacao":   operacao,
		"projeto":    cfg.Projeto,
		"conteiner":  cfg.alvoBanco,
		"banco":      cfg.NomeBanco,
		"iniciadaEm": time.Now().UTC().Format(time.RFC3339),
	}
	if scratch != "" {
		identidade["scratch"] = scratch
	}
	dados, err := json.MarshalIndent(identidade, "", "  ")
	if err != nil {
		return nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível serializar a tentativa.")
	}
	caminho := caminhoPendencia(cfg)
	if err := escreverArquivoAtomico(caminho, append(dados, '\n'), 0o600, false); err != nil {
		return nil, err
	}
	original, err := os.Lstat(caminho)
	if err != nil {
		return nil, falhaEstadoIncerto("Não foi possível reler o registro durável da tentativa.", "Nenhum comando do banco foi iniciado.")
	}
	cfg.tentativaBanco = tentativa
	return func(erroOperacao error) error {
		if erroOperacao != nil {
			f := comoFalha(erroOperacao)
			if f.motivo == "estado_incerto" {
				if f.dados == nil {
					f.dados = map[string]any{}
				}
				f.dados["pendencia"] = caminho
				f.dados["tentativa"] = identidade["tentativa"]
				f.dados["conteiner"] = cfg.alvoBanco
				if scratch != "" {
					f.dados["scratch"] = scratch
				}
				return f
			}
		}
		atual, err := os.Lstat(caminho)
		if err != nil || !os.SameFile(original, atual) {
			return falhaEstadoIncerto("O registro da tentativa mudou antes do encerramento.", "Inspecione o estado sem repetir o comando.")
		}
		if err := os.Remove(caminho); err != nil {
			return falhaEstadoIncerto("Não foi possível baixar o registro da tentativa encerrada.", "Consulte a pendência e não repita o comando sem revisão.")
		}
		if err := sincronizarDiretorio(filepath.Dir(caminho)); err != nil {
			return err
		}
		return erroOperacao
	}, nil
}

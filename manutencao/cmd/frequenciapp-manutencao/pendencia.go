// Reserva durável de uma tentativa até que seus efeitos no banco estejam encerrados.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

type tentativaBanco struct {
	token           string
	recibos         []string
	scratchDescarte string
}

func caminhoPendencia(cfg *config) string {
	return filepath.Join(cfg.DiretorioEstado, "tentativa-pendente.json")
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
func iniciarPendencia(ex Executor, cfg *config, operacao, scratch string) (func(error) error, error) {
	if err := exigirDiretorioEstadoPrivado("diretorioEstado", cfg.DiretorioEstado); err != nil {
		return nil, err
	}
	if err := sincronizarDiretorio(filepath.Dir(cfg.DiretorioEstado)); err != nil {
		return nil, err
	}
	sufixo, err := novoTokenControle()
	if err != nil {
		return nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível identificar a tentativa.")
	}
	tentativa := &tentativaBanco{token: prefixoControleBanco + sufixo}
	identidade := map[string]string{
		"tentativa":  tentativa.token,
		"operacao":   operacao,
		"projeto":    cfg.Projeto,
		"conteiner":  cfg.alvoBanco,
		"banco":      cfg.NomeBanco,
		"iniciadaEm": time.Now().UTC().Format(time.RFC3339),
	}
	if scratch != "" {
		sufixo, err := novoTokenControle()
		if err != nil {
			return nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível reservar a identidade do descarte.")
		}
		tentativa.scratchDescarte = "frequenciapp-descarte-" + sufixo
		identidade["scratch"] = scratch
		identidade["scratchDescarte"] = tentativa.scratchDescarte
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
	comIdentidade := func(f *falha) *falha {
		if f.dados == nil {
			f.dados = map[string]any{}
		}
		f.dados["pendencia"] = caminho
		f.dados["tentativa"] = tentativa.token
		f.dados["conteiner"] = cfg.alvoBanco
		if scratch != "" {
			f.dados["scratch"] = scratch
			f.dados["scratchDescarte"] = tentativa.scratchDescarte
		}
		return f
	}
	return func(erroOperacao error) error {
		if erroOperacao != nil {
			f := comoFalha(erroOperacao)
			if f.motivo == "estado_incerto" {
				return comIdentidade(f)
			}
		}
		atual, err := os.Lstat(caminho)
		if err != nil || !os.SameFile(original, atual) {
			return comIdentidade(falhaEstadoIncerto("O registro da tentativa mudou antes do encerramento.", "Inspecione o estado sem repetir o comando."))
		}
		if err := os.Remove(caminho); err != nil {
			return comIdentidade(falhaEstadoIncerto("Não foi possível baixar o registro da tentativa encerrada.", "Consulte a pendência e não repita o comando sem revisão."))
		}
		if err := sincronizarDiretorio(filepath.Dir(caminho)); err != nil {
			return err
		}
		// Os recibos não são apagados até a baixa durável da pendência.
		limparRecibosBanco(ex, cfg, tentativa.recibos)
		return erroOperacao
	}, nil
}

func limparRecibosBanco(ex Executor, cfg *config, pastas []string) {
	if len(pastas) == 0 {
		return
	}
	ctx, cancelar := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancelar()
	const limpar = `for pasta do
  if [ -d "$pasta" ] && [ ! -L "$pasta" ]; then
    rm -f -- "$pasta/fim" && rmdir -- "$pasta" || exit 1
  fi
done`
	_ = ex.Executar(ctx, Comando{
		Nome: "docker", Args: cfg.argumentosExecFixado("frequenciapp-man-recibos", append([]string{"sh", "-c", limpar, "sh"}, pastas...)...),
		Dir: cfg.DiretorioCompose, Env: ambienteCompose(), SemTerminal: true,
	})
}

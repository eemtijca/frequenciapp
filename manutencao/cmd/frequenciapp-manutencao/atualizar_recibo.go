// Recibo durável da subida pendente e sua leitura estrita na recuperação.
package main

import (
	"fmt"
	"os"
	"path/filepath"
)

const limiteReciboSubida = 4096

type reciboSubida struct {
	Caminho   string
	Transacao string
	Fase      string
	Tentativa string
	Servico   string
}

type reciboSubidaArquivo struct {
	Esquema   int    `json:"esquema"`
	Transacao string `json:"transacao"`
	Fase      string `json:"fase"`
	Tentativa string `json:"tentativa"`
	Servico   string `json:"servico"`
	Status    *int   `json:"status"`
}

func diretorioRecibosSubida(cfg *config) string {
	return filepath.Join(cfg.DiretorioEstado, "recibos-subida")
}

func caminhoReciboSubida(cfg *config, transacao, tentativa string) string {
	return filepath.Join(diretorioRecibosSubida(cfg), fmt.Sprintf("%s-%s.json", transacao, tentativa))
}

func prepararDiretorioRecibosSubida(cfg *config) error {
	if err := exigirDiretorioEstadoPrivado("diretorioEstado", cfg.DiretorioEstado); err != nil {
		return err
	}
	diretorio := diretorioRecibosSubida(cfg)
	if err := exigirDiretorioEstadoPrivado("recibos de subida", diretorio); err != nil {
		if !os.IsNotExist(err) {
			return err
		}
		if err := os.Mkdir(diretorio, 0o700); err != nil && !os.IsExist(err) {
			return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o diretório de recibos de subida.")
		}
		if err := exigirDiretorioEstadoPrivado("recibos de subida", diretorio); err != nil {
			return err
		}
		return sincronizarDiretorio(cfg.DiretorioEstado)
	}
	return nil
}

// O recibo liga a tentativa exata à transação, fase e serviço. Só status zero
// comprova que o comando de subida terminou com sucesso.
func novoReciboSubida(cfg *config, transacao, fase, servico string) (*reciboSubida, error) {
	if !regexTokenTransacao.MatchString(transacao) || !faseSubidaEmVoo(fase) ||
		!regexServico.MatchString(servico) || len(servico) > 128 {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "A tentativa de subida não tem um recibo válido.")
	}
	tentativa, err := novoIdTransacao()
	if err != nil {
		return nil, err
	}
	return &reciboSubida{
		Caminho:   caminhoReciboSubida(cfg, transacao, tentativa),
		Transacao: transacao,
		Fase:      fase,
		Tentativa: tentativa,
		Servico:   servico,
	}, nil
}

func (c *config) reciboSubidaConclusivo(reg *registroAtualizacao, servico string) bool {
	if reg == nil || reg.Subida == nil || reg.Subida.Servico != servico ||
		!regexTokenTransacao.MatchString(reg.Id) ||
		!regexTokenTransacao.MatchString(reg.Subida.Tentativa) ||
		!regexServico.MatchString(servico) || len(servico) > 128 {
		return false
	}
	if err := exigirDiretorioEstadoPrivado("recibos de subida", diretorioRecibosSubida(c)); err != nil {
		return false
	}
	caminho := caminhoReciboSubida(c, reg.Id, reg.Subida.Tentativa)
	var recibo reciboSubidaArquivo
	if _, err := lerJSONPrivado(caminho, limiteReciboSubida, &recibo); err != nil {
		return false
	}
	return recibo.Esquema == 1 &&
		recibo.Transacao == reg.Id &&
		recibo.Fase == reg.Fase &&
		recibo.Tentativa == reg.Subida.Tentativa &&
		recibo.Servico == servico &&
		recibo.Status != nil && *recibo.Status == 0
}

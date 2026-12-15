// Cópia descartável da configuração do rclone para leituras sem alterar o original.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
)

type objetoRemoto struct {
	Nome string `json:"Name"`
	Size int64  `json:"Size"`
	Dir  bool   `json:"IsDir"`
}

func (c *config) obterObjetoRemoto(ctx context.Context, ex Executor, caminho string, esperado int64) (*objetoRemoto, error) {
	var saida bufferLimitado
	saida.limite = 64 * 1024
	var stderr bytes.Buffer
	if err := c.executarRclone(ctx, ex, nil, &saida, &stderr, "lsjson", "--stat", caminho); err != nil {
		if saida.excedeu {
			return nil, novaFalha(codigoRecusa, "formato_invalido", "O metadado remoto excede o limite permitido.")
		}
		return nil, falhaComDica(codigoOperacional, "falha_envio", "Não foi possível consultar o objeto remoto.", "Confira o destino rclone e a configuração de transporte.")
	}
	var objeto objetoRemoto
	if err := json.Unmarshal(saida.buffer.Bytes(), &objeto); err != nil {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O metadado remoto não é um JSON válido.")
	}
	if objeto.Dir {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O caminho remoto é um diretório, não um arquivo.")
	}
	if objeto.Size < 0 {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O tamanho remoto é inválido.")
	}
	if esperado > 0 && objeto.Size != esperado {
		return nil, novaFalha(codigoRecusa, "divergencia_hash", "O tamanho remoto diverge do manifesto.")
	}
	return &objeto, nil
}

type escritorLimitado struct {
	escritor io.Writer
	restante int64
	excedeu  bool
}

func (e *escritorLimitado) Write(dados []byte) (int, error) {
	if e.restante <= 0 {
		e.excedeu = true
		return 0, errLimiteExcedido
	}
	original := len(dados)
	if int64(len(dados)) > e.restante {
		dados = dados[:e.restante]
		e.excedeu = true
	}
	n, err := e.escritor.Write(dados)
	e.restante -= int64(n)
	if e.excedeu {
		return n, errLimiteExcedido
	}
	if n != original && err == nil {
		return n, io.ErrShortWrite
	}
	return n, err
}

func prepararRcloneTemporario(cfg *config) (*config, func(), error) {
	if cfg.ArquivoRclone == "" || cfg.Remoto == "" {
		return cfg, func() {}, nil
	}
	diretorio, err := os.MkdirTemp("", "frequenciapp-rclone-")
	if err != nil {
		return nil, nil, novaFalha(codigoOperacional, "falha_envio", "Não foi possível preparar a cópia temporária da configuração do rclone.")
	}
	limpar := func() { _ = os.RemoveAll(diretorio) }
	copia := filepath.Join(diretorio, "rclone.conf")
	origem, err := os.Open(cfg.ArquivoRclone)
	if err != nil {
		limpar()
		return nil, nil, novaFalha(codigoOperacional, "falha_envio", "Não foi possível abrir a configuração do rclone.")
	}
	defer origem.Close()
	destino, err := os.OpenFile(copia, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		limpar()
		return nil, nil, novaFalha(codigoOperacional, "falha_envio", "Não foi possível copiar a configuração do rclone.")
	}
	if _, err := io.Copy(destino, origem); err != nil {
		erroFechar := destino.Close()
		limpar()
		if erroFechar != nil {
			return nil, nil, novaFalha(codigoOperacional, "falha_envio", "Não foi possível copiar e fechar a configuração do rclone.")
		}
		return nil, nil, novaFalha(codigoOperacional, "falha_envio", "Não foi possível copiar a configuração do rclone.")
	}
	if err := destino.Sync(); err != nil {
		erroFechar := destino.Close()
		limpar()
		if erroFechar != nil {
			return nil, nil, novaFalha(codigoOperacional, "falha_envio", "Não foi possível sincronizar e fechar a configuração temporária do rclone.")
		}
		return nil, nil, novaFalha(codigoOperacional, "falha_envio", "Não foi possível sincronizar a configuração temporária do rclone.")
	}
	if err := destino.Close(); err != nil {
		limpar()
		return nil, nil, novaFalha(codigoOperacional, "falha_envio", "Não foi possível fechar a configuração temporária do rclone.")
	}
	copiaConfig := *cfg
	copiaConfig.ArquivoRclone = copia
	return &copiaConfig, limpar, nil
}

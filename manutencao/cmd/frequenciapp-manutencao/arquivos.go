// Trava exclusiva, sincronização e checksums auxiliares do conjunto.
package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

type trava struct {
	arquivo *os.File
}

func travar(cfg *config) (*trava, error) {
	arquivo, err := os.OpenFile(cfg.CaminhoTrava, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, novaFalha(codigoOperacional, "falha_trava", "Não foi possível abrir a trava de manutenção.")
	}
	if err := syscall.Flock(int(arquivo.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		if erroFechar := arquivo.Close(); erroFechar != nil {
			return nil, novaFalha(codigoOperacional, "falha_trava", "A trava falhou e o arquivo não pôde ser fechado.")
		}
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			return nil, falhaComDica(codigoTrava, "trava_ocupada", "Outra operação de manutenção está em curso.", "Aguarde a conclusão e repita o comando.")
		}
		return nil, novaFalha(codigoOperacional, "falha_trava", "Não foi possível adquirir a trava de manutenção.")
	}
	guarda := &trava{arquivo: arquivo}
	if pendencia := verificarPendencia(cfg); pendencia != nil {
		guarda.liberar()
		return nil, pendencia
	}
	return guarda, nil
}

func (t *trava) liberar() {
	if t == nil || t.arquivo == nil {
		return
	}
	_ = syscall.Flock(int(t.arquivo.Fd()), syscall.LOCK_UN)
	_ = t.arquivo.Close()
	t.arquivo = nil
}

func prepararDiretorioEstado(cfg *config) error {
	if err := exigirDiretorioEstadoPrivado("diretorioEstado", cfg.DiretorioEstado); err != nil {
		if !os.IsNotExist(err) {
			return err
		}
		if _, err := exigirDiretorioCanonico("diretório pai do estado", filepath.Dir(cfg.DiretorioEstado), true); err != nil {
			if os.IsNotExist(err) {
				return novaFalha(codigoUso, "configuracao_invalida", "O diretório pai do estado precisa existir antes da operação.")
			}
			return err
		}
		if err := os.Mkdir(cfg.DiretorioEstado, 0o700); err != nil && !os.IsExist(err) {
			return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o diretório de confirmações.")
		}
		if err := exigirDiretorioEstadoPrivado("diretorioEstado", cfg.DiretorioEstado); err != nil {
			return err
		}
	}
	conjuntos := filepath.Join(cfg.DiretorioEstado, "conjuntos")
	if err := exigirDiretorioEstadoPrivado("estado/conjuntos", conjuntos); err != nil {
		if !os.IsNotExist(err) {
			return err
		}
		if err := os.Mkdir(conjuntos, 0o700); err != nil && !os.IsExist(err) {
			return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o diretório de confirmações.")
		}
		if err := exigirDiretorioEstadoPrivado("estado/conjuntos", conjuntos); err != nil {
			return err
		}
	}
	// As instâncias de subida só são consideradas atômicas depois do recibo.
	if err := prepararDiretorioRecibosSubida(cfg); err != nil {
		return err
	}
	// Sincroniza também a entrada de um diretório já visível após tentativa interrompida.
	if err := sincronizarDiretorio(cfg.DiretorioEstado); err != nil {
		return err
	}
	return sincronizarDiretorio(filepath.Dir(cfg.DiretorioEstado))
}

func sincronizarArquivo(caminho string) error {
	arquivo, err := os.Open(caminho)
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível abrir o arquivo para sincronizar.")
	}
	defer arquivo.Close()
	if err := arquivo.Sync(); err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível sincronizar o arquivo.")
	}
	return nil
}

func sincronizarDiretorio(diretorio string) error {
	aberto, err := os.Open(diretorio)
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível abrir o diretório para sincronizar.")
	}
	defer aberto.Close()
	if err := aberto.Sync(); err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível sincronizar o diretório.")
	}
	return nil
}

func escreverSha(caminho, hash, nome string) error {
	return escreverArquivoAtomico(caminho, []byte(hash+"  "+nome+"\n"), 0o600, false)
}

func lerSha(caminho string, nome string) (string, error) {
	arquivo, err := abrirArquivoLocal(caminho)
	if err != nil {
		return "", novaFalha(codigoRecusa, "divergencia_hash", "O checksum auxiliar do membro não foi encontrado.")
	}
	defer arquivo.Close()
	info, err := arquivo.Stat()
	const limiteSha = 4096
	if err != nil || !info.Mode().IsRegular() || info.Size() > limiteSha {
		return "", novaFalha(codigoRecusa, "divergencia_hash", "O checksum auxiliar do membro não é um arquivo regular privado.")
	}
	dados, err := io.ReadAll(io.LimitReader(arquivo, limiteSha+1))
	if err != nil || len(dados) > limiteSha {
		return "", novaFalha(codigoRecusa, "divergencia_hash", "Não foi possível ler o checksum dentro do limite.")
	}
	texto := strings.TrimRight(string(dados), "\n")
	partes := strings.SplitN(texto, "  ", 2)
	if len(partes) != 2 || partes[1] != nome || !validarSha256(partes[0]) {
		return "", novaFalha(codigoRecusa, "divergencia_hash", "O checksum auxiliar do membro é inválido.")
	}
	return partes[0], nil
}

func verificarMembroLocal(diretorio string, membro membroManifesto) error {
	arquivo, err := abrirMembroLocal(diretorio, membro)
	if err != nil {
		return err
	}
	defer arquivo.Close()
	hasher := sha256.New()
	if err := copiarMembroExato(hasher, arquivo, membro.Bytes); err != nil || fmt.Sprintf("%x", hasher.Sum(nil)) != membro.Sha256 {
		return novaFalha(codigoRecusa, "divergencia_hash", fmt.Sprintf("O membro %s diverge do manifesto.", membro.Nome))
	}
	sha, err := lerSha(caminhoShaMembro(diretorio, membro.Nome), membro.Nome)
	if err != nil {
		return err
	}
	if sha != membro.Sha256 {
		return novaFalha(codigoRecusa, "divergencia_hash", fmt.Sprintf("O checksum auxiliar de %s diverge do manifesto.", membro.Nome))
	}
	return nil
}

func abrirArquivoLocal(caminho string) (*os.File, error) {
	return os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}

func abrirMembroLocal(diretorio string, membro membroManifesto) (*os.File, error) {
	arquivo, err := abrirArquivoLocal(filepath.Join(diretorio, membro.Nome))
	if err == nil {
		info, erroInfo := arquivo.Stat()
		if erroInfo == nil && info.Mode().IsRegular() && info.Size() == membro.Bytes {
			return arquivo, nil
		}
		_ = arquivo.Close()
	}
	return nil, novaFalha(codigoRecusa, "divergencia_hash", fmt.Sprintf("O membro %s não é um arquivo regular com o tamanho declarado.", membro.Nome))
}

func copiarMembroExato(destino io.Writer, origem io.Reader, tamanho int64) error {
	if _, err := io.CopyN(destino, origem, tamanho); err != nil {
		return err
	}
	var extra [1]byte
	if _, err := io.ReadFull(origem, extra[:]); err != io.EOF {
		return errors.New("Não foi possível comprovar o fim do membro no tamanho declarado.")
	}
	return nil
}

func criarShaLocal(diretorio string, membro membroManifesto) error {
	return escreverSha(caminhoShaMembro(diretorio, membro.Nome), membro.Sha256, membro.Nome)
}

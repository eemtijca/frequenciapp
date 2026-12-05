// Publica somente objetos conferidos e nunca substitui nomes existentes.
package espelho

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

var erroEstagio = errors.New("Não foi possível preparar o estágio privado do conjunto.")
var erroDurabilidade = errors.New("Durabilidade da publicação incerta; objetos preservados.")

func novoEstagio(raiz *os.Root) (string, *os.Root, error) {
	nome := ".espelho-" + rand.Text()
	if err := raiz.Mkdir(nome, 0700); err != nil {
		return "", nil, erroEstagio
	}
	estagio, err := raiz.OpenRoot(nome)
	if err != nil {
		_ = raiz.Remove(nome)
		return "", nil, erroEstagio
	}
	return nome, estagio, nil
}

func sincronizar(raiz *os.Root) error {
	f, err := raiz.Open(".")
	if err != nil {
		return err
	}
	return errors.Join(f.Sync(), f.Close())
}

func (l *Local) copiar(ctx context.Context, origem, estagio *os.Root, m Membro) error {
	f, err := estagio.OpenFile(m.Nome, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return erroEstagio
	}
	if err := l.transferir(ctx, origem, m, f); err != nil {
		_ = f.Close()
		return err
	}
	if err := errors.Join(f.Sync(), f.Close()); err != nil {
		return erroEstagio
	}
	return nil
}

// Publicar recebe o diretório que contém diretamente os membros do conjunto.
// Membros de uma tentativa parcial só são reutilizados se conferirem; um
// recibo já publicado nunca é sobrescrito nem autoriza reparar o conjunto.
func (l *Local) Publicar(ctx context.Context, diretorioOrigem string, m Manifesto) error {
	membros, err := l.exigirEscopo(m)
	if err != nil {
		return err
	}
	origem, id, err := abrirDiretorio(diretorioOrigem)
	if err != nil {
		return err
	}
	defer origem.Close()
	if os.SameFile(l.identidade, id) {
		return erroEscopo
	}
	ctx, cancelar := context.WithTimeout(ctx, prazo)
	defer cancelar()
	if err := ctx.Err(); err != nil {
		return err
	}
	recibo := membros[len(membros)-1]
	_, err = l.raiz.Lstat(recibo.Nome)
	if err == nil {
		if err := l.conferir(ctx, membros); err != nil {
			return err
		}
		if err := sincronizar(l.raiz); err != nil {
			return erroDurabilidade
		}
		return ctx.Err()
	}
	if !errors.Is(err, os.ErrNotExist) {
		return erroMembro
	}

	var pendentes []Membro
	for _, membro := range membros {
		_, err := l.raiz.Lstat(membro.Nome)
		switch {
		case errors.Is(err, os.ErrNotExist):
			pendentes = append(pendentes, membro)
		case err != nil:
			return erroMembro
		default:
			if err := l.transferir(ctx, l.raiz, membro, io.Discard); err != nil {
				return fmt.Errorf("Objeto existente divergente: %s: %w", membro.Nome, err)
			}
			if err := l.transferir(ctx, origem, membro, io.Discard); err != nil {
				return fmt.Errorf("Origem: %s: %w", membro.Nome, err)
			}
		}
	}
	nome, estagio, err := novoEstagio(l.raiz)
	if err != nil {
		return err
	}
	defer l.raiz.RemoveAll(nome)
	defer estagio.Close()
	for _, membro := range pendentes {
		if err := l.copiar(ctx, origem, estagio, membro); err != nil {
			return fmt.Errorf("Origem: %s: %w", membro.Nome, err)
		}
	}
	for _, membro := range pendentes {
		if membro.Nome == recibo.Nome {
			break
		}
		if err := l.ligar(ctx, nome, membro.Nome); err != nil {
			return err
		}
	}
	// O recibo só aparece após a releitura e a sincronização dos demais nomes.
	if err := l.conferir(ctx, membros[:len(membros)-1]); err != nil {
		return err
	}
	if err := sincronizar(l.raiz); err != nil {
		return erroDurabilidade
	}
	if err := l.ligar(ctx, nome, recibo.Nome); err != nil {
		return err
	}
	if err := sincronizar(l.raiz); err != nil {
		return erroDurabilidade
	}
	return l.conferir(ctx, membros)
}

func (l *Local) ligar(ctx context.Context, estagio, nome string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !l.destinoAtual() {
		return erroEscopo
	}
	// Link cria o nome atomicamente ou falha se já existir, mesmo após o preflight.
	if err := l.raiz.Link(filepath.Join(estagio, nome), nome); err != nil {
		return fmt.Errorf("Publicação sem sobrescrita recusada: %s.", nome)
	}
	return nil
}

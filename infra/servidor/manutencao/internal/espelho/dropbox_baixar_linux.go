// Materializa a segunda cópia cifrada sem sobrescrever arquivos locais.
package espelho

import (
	"context"
	"errors"
	"os"
	"path/filepath"
)

// Baixar entrega somente um estágio privado completo, verificado contra um
// manifesto independente. O chamador mantém sua custódia e faz a remoção.
func (d *Dropbox) Baixar(ctx context.Context, diretorioEstagio string, m Manifesto) (string, error) {
	pai, id, err := abrirDiretorioDropbox(diretorioEstagio)
	if err != nil {
		return "", err
	}
	defer pai.Close()
	var caminho string
	err = d.comSessao(ctx, m, true, func(ctx context.Context, s *sessaoDropbox, membros []Membro) error {
		objetos, err := s.inventario(ctx, membros)
		if err != nil {
			return err
		}
		if len(objetos) != len(membros) {
			return erroDropboxObjeto
		}
		nome, estagio, err := novoEstagio(pai)
		if err != nil {
			return err
		}
		defer func() {
			_ = estagio.Close()
			if caminho == "" {
				_ = pai.RemoveAll(nome)
			}
		}()
		if err := estagio.Mkdir(m.Base, 0700); err != nil {
			return erroEstagio
		}
		conjunto, err := estagio.OpenRoot(m.Base)
		if err != nil {
			return erroEstagio
		}
		defer conjunto.Close()
		for _, m := range membros {
			f, err := conjunto.OpenFile(m.Nome, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				return erroEstagio
			}
			err = s.baixarMembro(ctx, m, objetos[m.Nome], f)
			if err != nil {
				_ = f.Close()
				return err
			}
			if errors.Join(f.Sync(), f.Close()) != nil {
				return erroEstagio
			}
		}
		if err := s.reobservar(ctx, membros, objetos); err != nil {
			return err
		}
		if sincronizar(conjunto) != nil || sincronizar(estagio) != nil || sincronizar(pai) != nil {
			return erroEstagio
		}
		atual, info, err := abrirDiretorioDropbox(diretorioEstagio)
		if err != nil {
			return err
		}
		_ = atual.Close()
		if !os.SameFile(id, info) {
			return erroEscopo
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		caminho = filepath.Join(diretorioEstagio, nome)
		return nil
	})
	return caminho, err
}

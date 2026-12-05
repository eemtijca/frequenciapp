// Isola a exclusão condicional Dropbox de um único membro, sem integração operacional.
package espelho

import (
	"context"
	"errors"
)

var erroDropboxExclusao = errors.New("Dropbox: exclusão não confirmada; não repetir sem reconciliação independente.")

// excluirMembroSeRevisao recebe um manifesto independente e o metadado fixado
// no inventário anterior. O chamador deve registrar intenção durável e manter
// a autoridade sobre o conjunto; esta primitiva não confirma o journal.
func (d *Dropbox) excluirMembroSeRevisao(ctx context.Context, manifesto Manifesto, esperado metadadoDropbox, autorizar func(context.Context) error) error {
	if autorizar == nil {
		return erroDropboxEscopo
	}
	return d.comSessao(ctx, manifesto, true, func(ctx context.Context, s *sessaoDropbox, membros []Membro) error {
		for _, m := range membros {
			if m.Nome != esperado.Nome {
				continue
			}
			if err := s.reler(ctx, m, esperado); err != nil {
				return err
			}
			esperado.Tag = "" // O inventário normaliza FileMetadata após conferir a tag.
			if err := s.reobservar(ctx, []Membro{m}, map[string]metadadoDropbox{m.Nome: esperado}); err != nil {
				return err
			}
			s.autorizarEscrita = autorizar
			args := map[string]string{"path": esperado.ID, "parent_rev": esperado.Revisao}
			var resultado struct {
				Metadado metadadoDropbox `json:"metadata"`
			}
			if err := s.rpc(ctx, rotaExclui, args, &resultado, 64<<10); err != nil {
				return errors.Join(erroDropboxExclusao, err)
			}
			removido := resultado.Metadado
			// O Dropbox não garante path_lower na resposta de exclusão.
			if removido.Tag != "file" || removido.ID != esperado.ID || removido.Revisao != esperado.Revisao ||
				removido.Nome != m.Nome || removido.Tamanho != m.Bytes || (removido.Caminho != "" && removido.Caminho != esperado.Caminho) {
				return erroDropboxExclusao
			}
			return nil
		}
		return erroDropboxObjeto
	})
}

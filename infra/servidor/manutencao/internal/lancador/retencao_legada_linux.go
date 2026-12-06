// Liga o expurgo plano ao supervisor sem habilitar um comando ou um provedor na CLI.
package lancador

import (
	"context"
	"path/filepath"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

// O provisionador confiável fixa origem, pins e política antes do despacho.
// A decisão final deve vincular também o manifesto ativo e a adoção efetiva e
// atestar as duas autoridades juntas. Não pode derivar a expectativa do pedido.
type retencaoLegadaProtegida struct {
	origem               retencao.OrigemLegada
	politica             retencao.Politica
	banco, estado, dados pino
	observar             retencao.ConferirFonteLegada
	confirmar            func(context.Context, geracoes.Manifesto, rotina.Adocao, retencao.ConsultaExpurgoLegado) (retencao.ConfirmacaoExpurgoLegado, error)
}

func (p retencaoLegadaProtegida) habilitada(f fonte, c configuracao) bool {
	if p.observar == nil || p.confirmar == nil || p.politica.Copia != retencao.Local || p.politica.Minimo == nil || p.politica.Dias == nil {
		return false
	}
	a, o, e := c.adocao(), p.origem, p.politica.Escopo
	trava := c.pinos.Recursos["trava"]
	if o.Travas != a.RaizTrava || o.JournalGo != a.RaizJournal || o.AncoraGo != a.AncoraQualificacaoSHA256 ||
		o.Trava != (execucao.IdentidadeArquivo{Dev: trava.Dispositivo, Ino: trava.Inode}) ||
		e.Alvo != a.Alvo || e.Banco != a.Banco.Nome || e.Schema != a.Schema {
		return false
	}
	for _, caminho := range []string{o.Banco, o.Estado, o.Dados} {
		if !caminhoValido(caminho) {
			return false
		}
	}
	// O controlador pode guardar o banco em Dados/backups/banco. São os
	// subdiretórios protegidos, não o ancestral comum, que não podem se sobrepor.
	for _, caminho := range []string{f.raiz, a.RaizTrava, a.RaizJournal, a.DiretorioCopia, a.Banco.Socket, a.ChaveiroGPG,
		a.DiretorioPostgres, a.BinarioGPG, o.Estado, filepath.Join(o.Dados, "pins"), filepath.Join(o.Dados, "journal")} {
		if sobreposto(o.Banco, caminho) {
			return false
		}
	}
	for _, pin := range c.pinos.Recursos {
		if p.banco == pin {
			return false
		}
	}
	return p.banco != p.estado && p.banco != p.dados
}

func (p retencaoLegadaProtegida) conferePinos(f fonte, c configuracao) bool {
	if !f.mesmaConfiguracao(c) {
		return false
	}
	for _, nome := range []string{"diretorioTrava", "trava", "journal", "copia"} {
		if !c.confereRecurso(nome, f.uid) {
			return false
		}
	}
	for _, item := range []struct {
		caminho string
		pin     pino
	}{{p.origem.Banco, p.banco}, {p.origem.Estado, p.estado}, {p.origem.Dados, p.dados}} {
		if id, err := observarRecurso(recurso{caminho: item.caminho, tipo: diretorioPrivado}, f.uid); err != nil || id != item.pin {
			return false
		}
	}
	return true
}

func despacharRetencaoLegada(ctx context.Context, f fonte, c configuracao, prova *autoridade, m geracoes.Manifesto, op operacao) (resposta, int) {
	if prova.expurgoLegado == nil {
		return respostaDaFalha(rotina.ErrAutoridade), 3
	}
	p, a := *prova.expurgoLegado, c.adocao()
	if !p.habilitada(f, c) {
		return respostaDaFalha(rotina.ErrAutoridade), 3
	}
	vigente := func(ctx context.Context) bool { return ctx.Err() == nil && p.conferePinos(f, c) && ctx.Err() == nil }
	motor, err := execucao.Abrir(execucao.Configuracao{Alvo: a.Alvo, RaizTrava: a.RaizTrava, RaizJournal: a.RaizJournal,
		AncoraQualificacaoSHA256: a.AncoraQualificacaoSHA256,
		ConferirLegado: func(ctx context.Context) (string, error) {
			if !vigente(ctx) || prova.conferir(ctx, m, op, a) != nil || !vigente(ctx) {
				return "", rotina.ErrAutoridade
			}
			return a.Alvo, nil
		}})
	if err != nil {
		return respostaDaFalha(err), 3
	}
	e, err := retencao.ExecutarLegadoLocal(ctx, motor, p.origem, p.politica, retencao.AutoridadeExpurgoLegado{
		Observar: func(ctx context.Context, o retencao.OrigemLegada, e retencao.Escopo) (retencao.ProvaLegada, error) {
			if !vigente(ctx) {
				return retencao.ProvaLegada{}, rotina.ErrAutoridade
			}
			r, err := p.observar(ctx, o, e)
			if err != nil || !vigente(ctx) {
				return retencao.ProvaLegada{}, rotina.ErrAutoridade
			}
			return r, nil
		},
		Confirmar: func(ctx context.Context, consulta retencao.ConsultaExpurgoLegado) (retencao.ConfirmacaoExpurgoLegado, error) {
			if !vigente(ctx) {
				return retencao.ConfirmacaoExpurgoLegado{}, rotina.ErrAutoridade
			}
			r, err := p.confirmar(ctx, m, a, consulta)
			// Depois da única decisão conjunta só há guardas locais, sem segunda consulta.
			if err != nil || !vigente(ctx) {
				return retencao.ConfirmacaoExpurgoLegado{}, rotina.ErrAutoridade
			}
			return r, nil
		},
	})
	if err != nil {
		return respostaDaFalha(err), 3
	}
	if e.Desfecho == execucao.Aplicado {
		return resposta{Resultado: "retencao_legada_confirmada"}, 0
	}
	if e == (execucao.Evidencia{}) {
		return resposta{Resultado: "sem_candidato"}, 0
	}
	return respostaDaFalha(execucao.ErrIncerta), 3
}

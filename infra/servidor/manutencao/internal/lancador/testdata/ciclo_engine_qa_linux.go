//go:build fa_qa_ciclo

// Provisiona a fonte descartável e liga a fixture ao despacho do supervisor.
package lancador

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

// FonteCicloQA guarda o perfil e os pinos originais entre os dois disparos.
// Só existe na cópia privada compilada pelo ensaio hospedado.
type FonteCicloQA struct {
	f fonte
	c configuracao
}

// PrepararFonteCicloQA provisiona uma única fonte com as identidades físicas do ensaio.
func PrepararFonteCicloQA(dir string, a rotina.Adocao) (*FonteCicloQA, error) {
	f := fonte{dir, uint32(os.Geteuid())}
	p := perfil{Versao: 1, Alvo: a.Alvo, RaizTrava: a.RaizTrava, RaizJournal: a.RaizJournal,
		AncoraQualificacaoSHA256: a.AncoraQualificacaoSHA256, DiretorioCopia: a.DiretorioCopia, Pausada: a.Pausada,
		InicioMinuto: a.Janela.InicioMinuto, FimMinuto: a.Janela.FimMinuto, Socket: a.Banco.Socket, Porta: a.Banco.Porta,
		Usuario: a.Banco.Usuario, Banco: a.Banco.Nome, Cluster: a.Banco.Cluster, Schema: a.Schema,
		DiretorioPostgres: a.DiretorioPostgres, BinarioGPG: a.BinarioGPG, ChaveiroGPG: a.ChaveiroGPG, DestinatarioGPG: a.DestinatarioGPG}
	if !p.valido(dir) {
		return nil, errConfiguracao
	}
	b, err := json.Marshal(p)
	if err != nil {
		return nil, err
	}
	pins := pinos{1, hashBytes(b), make(map[string]pino)}
	for nome, r := range p.recursos() {
		pin, err := observarRecurso(r, f.uid)
		if err != nil {
			return nil, fmt.Errorf("pino administrativo recusado (%s): %w", nome, err)
		}
		pins.Recursos[nome] = pin
	}
	pi, err := json.Marshal(pins)
	if err != nil {
		return nil, err
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, "perfil.json"), b, 0600); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, "pinos.json"), pi, 0600); err != nil {
		return nil, err
	}
	c, err := f.carregar()
	if err != nil {
		return nil, err
	}
	a.RevisaoSHA256, a.Dropbox = pins.PerfilSHA256, espelho.AdocaoDropbox{}
	if c.adocao() != a || !f.revalidar(c, false) {
		return nil, errConfiguracao
	}
	return &FonteCicloQA{f, c}, nil
}

// RevisaoPerfil vincula o pedido protegido aos bytes provisionados antes do despacho.
func (s *FonteCicloQA) RevisaoPerfil() string { return s.c.pinos.PerfilSHA256 }

// Executar chama a mesma entrada da CLI. A fixture fornece a autoridade da
// instalação de fora do despacho, não por argumentos ou ambiente do operador.
func (s *FonteCicloQA) Executar(ctx context.Context, args []string, saida io.Writer, selecao *geracoes.Supervisor,
	p ciclomanutencao.PedidoElegivel, a ciclomanutencao.AutoridadeElegivel,
	conferir func(context.Context, geracoes.Manifesto, string, rotina.Adocao) error) int {
	var prova *autoridade
	if selecao != nil && conferir != nil {
		prova = &autoridade{selecao: selecao, ciclo: &cicloProtegido{pedido: p, autoridade: a},
			conferir: func(ctx context.Context, m geracoes.Manifesto, op operacao, adotada rotina.Adocao) error {
				atual, err := s.f.carregar()
				if !op.atualizar || err != nil || atual.identidades != s.c.identidades {
					return rotina.ErrAutoridade
				}
				return conferir(ctx, m, string(op.modo), adotada)
			}}
	}
	return executar(ctx, args, saida, s.f, prova)
}

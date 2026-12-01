// Confere os objetos Git e o histórico independente usados no plano aditivo.
package migracaooperacional

import (
	"slices"

	inventariogit "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// PrimeiroPaiAditivo vem de fontes protegidas pelo supervisor: árvore e blobs
// dos objetos Git, primeiro pai do alvo e histórico observado à parte. Não
// recebe esses dados dos recibos nem os considera provas de origem por si sós.
type PrimeiroPaiAditivo struct {
	Base, Alvo inventariogit.Inventario
	Historico  []inventariogit.Registro
}

type recusaLoteAditivo string

func (r recusaLoteAditivo) Error() string { return string(r) }

// ConferirLoteAditivo devolve somente os bytes conferidos, sem I/O. O motor
// composto repete esta conferência, mesmo se já houver cálculo da expectativa.
func ConferirLoteAditivo(i PrimeiroPaiAditivo, a migrador.Aprovacao) ([]migrador.Arquivo, error) {
	d := inventariogit.Classificar(i.Base, i.Alvo, i.Historico)
	if d.Classe != inventariogit.RequerEnsaio {
		if d.Motivo != "" {
			return nil, recusaLoteAditivo(d.Motivo)
		}
		return nil, recusaLoteAditivo(d.Classe)
	}
	arquivos, err := ConferirArquivos(i.Alvo, d, a)
	if err != nil {
		return nil, recusaLoteAditivo("historico_ou_migracoes_divergentes")
	}
	if err := migrador.ValidarExpectativaAditiva(a, arquivos); err != nil {
		return nil, recusaLoteAditivo("lote_fora_da_politica_aditiva")
	}
	return arquivos, nil
}

// ConferirArquivos extrai os blobs exatos do diagnóstico previamente
// classificado, sem escolher a via de execução nem validar a política SQL.
func ConferirArquivos(alvo inventariogit.Inventario, d inventariogit.Diagnostico, a migrador.Aprovacao) ([]migrador.Arquivo, error) {
	mesmaMigracao := func(p migrador.Migracao, g inventariogit.Migracao) bool {
		return p.Nome == g.Nome && p.SHA256 == g.SHA256
	}
	if d.Base != a.Base || d.Alvo != a.Alvo ||
		!slices.EqualFunc(a.Anteriores, d.Anteriores, mesmaMigracao) || !slices.EqualFunc(a.Novas, d.Novas, mesmaMigracao) {
		return nil, migrador.ErrLote
	}
	conteudo := make(map[string]string, len(alvo.Entradas))
	for _, e := range alvo.Entradas {
		conteudo[e.Caminho] = e.Conteudo
	}
	arqs := make([]migrador.Arquivo, 0, len(d.Anteriores)+len(d.Novas))
	for _, m := range slices.Concat(d.Anteriores, d.Novas) {
		arqs = append(arqs, migrador.Arquivo{Nome: m.Nome, SQL: conteudo[m.Caminho]})
	}
	return arqs, nil
}

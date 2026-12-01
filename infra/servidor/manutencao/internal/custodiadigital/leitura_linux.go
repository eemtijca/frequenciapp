// Reusa o leitor do pin nos atores de custódia, sem ligar o custodiante ao supervisor.
package custodiadigital

import "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiapin"

type Leitura = custodiapin.Leitura

// AbrirLeitura abre a projeção protegida para os atores do ensaio.
func AbrirLeitura(caminho string) (*Leitura, error) {
	return custodiapin.AbrirLeitura(caminho)
}

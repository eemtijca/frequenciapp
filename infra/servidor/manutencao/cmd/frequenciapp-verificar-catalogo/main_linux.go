// Verifica independentemente o registro custodiado de uma operação.
package main

import (
	"encoding/json"
	"os"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/catalogo"
)

func main() {
	if len(os.Args) != 6 {
		os.Exit(3)
	}
	v, err := catalogo.VerificarRegistro(os.Args[1], os.Args[2], os.Args[3], os.Args[4], os.Args[5])
	if err != nil {
		os.Exit(3)
	}
	if json.NewEncoder(os.Stdout).Encode(v) != nil {
		os.Exit(3)
	}
}

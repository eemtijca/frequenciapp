// Prepara o transporte HTTP dos binários Go sem proxy implícito e com CA extra opcional.
package httpcliente

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net/http"
	"os"
)

var ErrCA = errors.New("CA adicional inválida")

// Novo devolve um transporte sem proxy implícito. NODE_EXTRA_CA_CERTS, quando
// definido, é acrescentado às raízes do sistema; o proxy permanece desativado
// por decisão de segurança.
func Novo(desativarKeepAlive bool) (*http.Transport, error) {
	transporte := http.DefaultTransport.(*http.Transport).Clone()
	transporte.Proxy = nil
	transporte.DisableKeepAlives = desativarKeepAlive
	caminho := os.Getenv("NODE_EXTRA_CA_CERTS")
	if caminho == "" {
		return transporte, nil
	}
	b, err := os.ReadFile(caminho)
	if err != nil {
		return nil, errors.Join(ErrCA, err)
	}
	raizes, err := x509.SystemCertPool()
	if err != nil || raizes == nil {
		raizes = x509.NewCertPool()
	}
	if !raizes.AppendCertsFromPEM(b) {
		return nil, ErrCA
	}
	transporte.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: raizes}
	return transporte, nil
}

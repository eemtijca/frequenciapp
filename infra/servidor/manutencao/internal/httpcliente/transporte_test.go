package httpcliente

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func certificado(t *testing.T) []byte {
	t.Helper()
	chave, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	modelo := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "qa"},
		NotBefore:    time.Now().Add(-time.Minute),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, modelo, modelo, &chave.PublicKey, chave)
	if err != nil {
		t.Fatal(err)
	}
	var b bytes.Buffer
	if err := pem.Encode(&b, &pem.Block{Type: "CERTIFICATE", Bytes: der}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestNovoDesativaProxyESemCA(t *testing.T) {
	t.Setenv("NODE_EXTRA_CA_CERTS", "")
	tr, err := Novo(true)
	if err != nil || tr.Proxy != nil || !tr.DisableKeepAlives || (tr.TLSClientConfig != nil && tr.TLSClientConfig.RootCAs != nil) {
		t.Fatalf("transporte sem CA divergente: %+v, %v", tr, err)
	}
}

func TestNovoAcrescentaCAConfigurada(t *testing.T) {
	caminho := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(caminho, certificado(t), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NODE_EXTRA_CA_CERTS", caminho)
	tr, err := Novo(false)
	if err != nil || tr.TLSClientConfig == nil || tr.TLSClientConfig.RootCAs == nil || tr.Proxy != nil {
		t.Fatalf("CA configurada não foi incorporada: %+v, %v", tr, err)
	}
}

func TestNovoRecusaCAInvalida(t *testing.T) {
	caminho := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(caminho, []byte("não é certificado\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NODE_EXTRA_CA_CERTS", caminho)
	if _, err := Novo(false); !errors.Is(err, ErrCA) {
		t.Fatalf("CA inválida não foi recusada: %v", err)
	}
	t.Setenv("NODE_EXTRA_CA_CERTS", filepath.Join(t.TempDir(), "ausente"))
	if _, err := Novo(false); !errors.Is(err, ErrCA) {
		t.Fatalf("CA ausente não foi recusada: %v", err)
	}
}

//go:build integration

// Resume falhas da importação sem publicar a saída bruta do CLI ou do daemon.
package compose

import (
	"context"
	"strings"
	"sync"
	"syscall"
	"testing"
)

const limiteDiagnosticoEngineQA = 16 << 10

type diagnosticoEngineQA struct {
	mu sync.Mutex
	b  [limiteDiagnosticoEngineQA]byte
	n  int
}

func (d *diagnosticoEngineQA) Write(p []byte) (int, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	n := len(p)
	if n >= len(d.b) {
		d.n = copy(d.b[:], p[n-len(d.b):])
		return n, nil
	}
	if sobra := d.n + n - len(d.b); sobra > 0 {
		d.n = copy(d.b[:], d.b[sobra:d.n])
	}
	d.n += copy(d.b[d.n:], p)
	return n, nil
}

func (d *diagnosticoEngineQA) reiniciar() {
	d.mu.Lock()
	d.n = 0
	d.mu.Unlock()
}

func (d *diagnosticoEngineQA) categoria() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	s := strings.ToLower(string(d.b[:d.n]))
	switch {
	case strings.Contains(s, "no space left on device"), strings.Contains(s, "disk quota exceeded"):
		return "espaco_ou_cota"
	case strings.Contains(s, "failed to mount overlay"), strings.Contains(s, "driver not supported"):
		return "driver_overlay_indisponivel"
	case strings.Contains(s, "digest mismatch"), strings.Contains(s, "verification failed"), strings.Contains(s, "unexpected digest"):
		return "digest_divergente"
	case strings.Contains(s, "unsupported media type"):
		return "midia_oci_nao_suportada"
	case strings.Contains(s, "manifest unknown"), strings.Contains(s, "blob unknown"), strings.Contains(s, "404 not found"):
		return "objeto_oci_ausente"
	case strings.Contains(s, "connection refused"), strings.Contains(s, "server gave http response to https client"):
		return "transporte_registro"
	case strings.Contains(s, "failed to register layer"), strings.Contains(s, "failed to apply layer"):
		return "registro_da_camada"
	case d.n == 0:
		return "sem_saida"
	default:
		return "erro_nao_classificado"
	}
}

func (e *engineQA) puxarImagemQA(t *testing.T, ctx context.Context, img ImagemSelada) {
	t.Helper()
	papel := "app"
	if strings.HasPrefix(img.Identidade.Referencia, enderecoRegistroQA+"/qa/db@") {
		papel = "postgresql"
	}
	e.diagnostico.reiniciar()
	cli := &diagnosticoEngineQA{}
	if _, err := e.dockerComStderrQA(ctx, nil, 2<<20, cli, "pull", "--quiet", img.Identidade.Referencia); err != nil {
		var fs syscall.Statfs_t
		if syscall.Statfs(e.dados, &fs) == nil {
			t.Logf("Store privado após a falha: bytes livres=%d, inodes livres=%d", fs.Bavail*uint64(fs.Bsize), fs.Ffree)
		}
		t.Fatalf("Importação OCI de %s não confirmada (cli: %s, daemon: %s, contexto cancelado: %t)", papel, cli.categoria(), e.diagnostico.categoria(), ctx.Err() != nil)
	}
}

func TestDiagnosticoDoEngineSoEmiteCategoriasFixas(t *testing.T) {
	for _, caso := range []struct{ entrada, categoria string }{
		{"failed to register layer: write /segredo: no space left on device", "espaco_ou_cota"},
		{"failed to mount overlay: permission denied", "driver_overlay_indisponivel"},
		{"unexpected digest sha256:1234", "digest_divergente"},
		{"unsupported media type", "midia_oci_nao_suportada"},
		{"manifest unknown", "objeto_oci_ausente"},
		{"dial tcp: connection refused", "transporte_registro"},
		{"failed to register layer: erro interno", "registro_da_camada"},
		{"Authorization: Bearer sentinela", "erro_nao_classificado"},
	} {
		d := &diagnosticoEngineQA{}
		grande := []byte("connection refused" + strings.Repeat("x", 2*limiteDiagnosticoEngineQA))
		n, err := d.Write(grande)
		if n != len(grande) || err != nil || d.n != limiteDiagnosticoEngineQA {
			t.Fatal("a captura não preservou o limite ou interrompeu o subprocesso")
		}
		// Exercita uma assinatura repartida em escritas diferentes.
		meio := len(caso.entrada) / 2
		_, _ = d.Write([]byte(caso.entrada[:meio]))
		_, _ = d.Write([]byte(caso.entrada[meio:]))
		if obtido := d.categoria(); obtido != caso.categoria {
			t.Fatalf("categoria esperada %s, obtida %s", caso.categoria, obtido)
		}
		d.reiniciar()
		if d.categoria() != "sem_saida" {
			t.Fatal("uma operação herdou o diagnóstico da anterior")
		}
	}
}

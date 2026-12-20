// Contratos de manifesto, histórico e orientação de retomada do backup.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

type executorObjetosContrato map[string][]byte

func (e executorObjetosContrato) Executar(_ context.Context, c Comando) error {
	caminho := c.Args[len(c.Args)-1]
	dados, ok := e[caminho]
	if c.Nome != "rclone" || !ok {
		return fmt.Errorf("objeto de teste inesperado: %s", caminho)
	}
	if slices.Contains(c.Args, "lsjson") {
		_, err := fmt.Fprintf(c.Stdout, `{"Size":%d,"IsDir":false}`, len(dados))
		return err
	}
	_, err := c.Stdout.Write(dados)
	return err
}

func (executorObjetosContrato) Iniciar(context.Context, Comando) (Processo, error) {
	return nil, errors.New("a verificação não inicia sessão no banco")
}

func TestVerificarMesmoManifestoNasDuasOrigens(t *testing.T) {
	a := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, a.CFG.DiretorioBackup)
	p := caminhoManifesto(a.CFG.DiretorioBackup, m.Conjunto)
	valido, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	membro := m.Membros[0]
	dump, err := os.ReadFile(filepath.Join(a.CFG.DiretorioBackup, membro.Nome))
	if err != nil {
		t.Fatal(err)
	}
	sha := membro.Sha256 + "  " + membro.Nome + "\n"
	var campos map[string]any
	if err := json.Unmarshal(valido, &campos); err != nil {
		t.Fatal(err)
	}
	campos["nota"] = "metadado adicional de teste"
	comCampoExtra, err := json.Marshal(campos)
	if err != nil {
		t.Fatal(err)
	}
	for _, caso := range []struct {
		nome   string
		dados  []byte
		aceito bool
	}{
		{"válido", valido, true},
		{"campo extra", comCampoExtra, false},
		{"conteúdo após objeto", append(slices.Clone(valido), []byte(" {}")...), false},
		{"acima do limite", append(slices.Clone(valido), make([]byte, limiteManifestoBytes)...), false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			escreverTeste(t, p, string(caso.dados), 0o600)
			ex := executorObjetosContrato{
				caminhoNoRemoto(a.CFG, m.Conjunto+".json"):    caso.dados,
				caminhoNoRemoto(a.CFG, membro.Nome):           dump,
				caminhoNoRemoto(a.CFG, membro.Nome+".sha256"): []byte(sha),
			}
			for _, remoto := range []bool{false, true} {
				t.Run(fmt.Sprintf("remoto=%t", remoto), func(t *testing.T) {
					r, err := comandoVerificar(t.Context(), ex, &opcoes{config: a.Caminho, conjunto: m.Conjunto, remoto: remoto}, io.Discard)
					if caso.aceito {
						if err != nil || !r.Ok {
							t.Fatalf("controle válido: %+v %v", r, err)
						}
						return
					}
					f := exigirFalhaTeste(t, err, codigoRecusa)
					if f.motivo != "formato_invalido" {
						t.Fatalf("motivo inesperado: %s", f.motivo)
					}
				})
			}
		})
	}
	if _, err := os.Stat(a.CFG.DiretorioEstado); !os.IsNotExist(err) {
		t.Fatalf("verificar escreveu estado: %v", err)
	}
}

func TestSituacaoDistingueAusenciaDeEspelhoInvalido(t *testing.T) {
	a := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, a.CFG.DiretorioBackup)
	criarConfirmacaoTeste(t, a.CFG, m)
	p := caminhoManifesto(a.CFG.DiretorioBackup, m.Conjunto)
	conferir := func(esperado string) {
		t.Helper()
		r, err := comandoSituacao(&opcoes{config: a.Caminho})
		if err != nil || !r.Ok {
			t.Fatalf("situação: %+v, %v", r, err)
		}
		conf, ok := r.Dados["ultimoConfirmado"].(*resumoConfirmacao)
		if !ok || conf.Nome != m.Conjunto || conf.EspelhoLocal != esperado {
			t.Fatalf("confirmação histórica: %+v; esperado %s", conf, esperado)
		}
	}
	conferir("corresponde")
	dados, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	escreverTeste(t, p, strings.ReplaceAll(string(dados), m.Conjunto, "frequenciapp-20261211T010101Z-deadbeef"), 0o600)
	conferir("diverge")
	escreverTeste(t, p, "{\n", 0o600)
	conferir("invalido")
	if err := os.Remove(p); err != nil {
		t.Fatal(err)
	}
	conferir("ausente")
}

func TestVerificarLocalRecusaMembroSimbolico(t *testing.T) {
	a := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, a.CFG.DiretorioBackup)
	p := filepath.Join(a.CFG.DiretorioBackup, m.Membros[0].Nome)
	if err := os.Rename(p, p+".reserva"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(p+".reserva", p); err != nil {
		t.Fatal(err)
	}
	_, err := comandoVerificar(t.Context(), executorVazio{}, &opcoes{config: a.Caminho, conjunto: m.Conjunto}, io.Discard)
	if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "divergencia_hash" {
		t.Fatalf("motivo: %s", f.motivo)
	}
}

type sessaoContratoBackup struct{ processoVazio }

func (sessaoContratoBackup) Stdout() io.ReadCloser {
	return io.NopCloser(strings.NewReader("00000003-00000001-1\n[]\n"))
}

type executorPrimeiroEnvioFalha struct{}

func (executorPrimeiroEnvioFalha) Iniciar(context.Context, Comando) (Processo, error) {
	return sessaoContratoBackup{}, nil
}

func (executorPrimeiroEnvioFalha) Executar(_ context.Context, c Comando) error {
	switch {
	case slices.Contains(c.Args, scriptConferirTerminoNoBanco):
		_, err := io.WriteString(c.Stdout, "0\n")
		return err
	case c.Nome == "rclone":
		return errors.New("primeiro envio indisponível")
	case c.Nome == "age":
		if _, err := io.Copy(io.Discard, c.Stdin); err != nil {
			return err
		}
		_, err := io.WriteString(c.Stdout, "cifra sintética")
		return err
	case slices.Contains(c.Args, "pg_dump"):
		_, err := io.WriteString(c.Stdout, "dump sintético")
		return err
	}
	return nil
}

func TestBackupFalhaAntesDoManifestoNaoOrientaConfirmar(t *testing.T) {
	a := criarAmbienteTeste(t)
	op := &opcoes{config: a.Caminho, comando: "backup", json: true}
	var saida bytes.Buffer
	ex := executorMontagemTeste{Executor: novoExecutorAtualizacaoFalso(), rclone: executorPrimeiroEnvioFalha{}.Executar}
	resp, err := comandoBackup(t.Context(), ex, op, nil, io.Discard)
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if status := finalizar(op, resp, err, &saida, io.Discard); status != codigoOperacional {
		t.Fatalf("código de saída da falha remota: %d", status)
	}
	var wire struct {
		Esquema int
		Ok      bool
		Comando string
		Codigo  int
		Motivo  string
		Dados   struct {
			Conjunto, ManifestoSha256, FaseRemota, EtapaRemota string
			CopiaLocal                                         bool
			Membros                                            []membroManifesto
		}
	}
	if err := json.Unmarshal(saida.Bytes(), &wire); err != nil || wire.Esquema != 1 || wire.Ok || wire.Comando != "backup" || wire.Codigo != codigoOperacional || wire.Motivo != "falha_envio" {
		t.Fatalf("envelope de falha remoto inválido: %v", err)
	}
	dados := wire.Dados
	if dados.Conjunto == "" || !dados.CopiaLocal || dados.EtapaRemota != "falhou" || dados.FaseRemota != "antes_do_manifesto" {
		t.Fatalf("falha sem preservação local identificada: fase %q", dados.FaseRemota)
	}
	local, err := comandoVerificar(t.Context(), nil, &opcoes{config: a.Caminho, conjunto: dados.Conjunto}, io.Discard)
	if err != nil || !local.Ok || dados.ManifestoSha256 != local.Dados["manifestoSha256"] {
		t.Fatalf("o conjunto preservado não é verificável: %v", err)
	}
	if !slices.Equal(dados.Membros, local.Dados["membros"].([]membroManifesto)) {
		t.Fatal("a falha remota não carregou o membro exato do manifesto local")
	}
	if _, err := os.Stat(caminhoConfirmacao(a.CFG, dados.Conjunto)); !os.IsNotExist(err) {
		t.Fatalf("confirmação após falha: %v", err)
	}
	if strings.Contains(f.dica, "confirmar-remoto") {
		t.Fatalf("fase e dica incompatíveis: %s", f.dica)
	}
}

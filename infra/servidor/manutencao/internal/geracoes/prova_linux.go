// Exercita o diagnóstico da geração candidata em sandbox separado e sem escrita operacional.
package geracoes

import (
	"bytes"
	"context"
	"debug/elf"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

var errDiagnostico = errors.New("diagnóstico isolado da geração não confirmado")

// ProvaDiagnosticoLinux confere somente o contrato de status v1 sobre duas
// fixtures. Não comprova compatibilidade de escrita nem saúde em produção.
// A raiz temporária é privada e controlada pelo supervisor, não pelo motor.
func ProvaDiagnosticoLinux(temporario string) Probador {
	return func(ctx context.Context, ativa, candidata *Manifesto, entrada io.Reader) error {
		if os.Geteuid() == 0 || ctx.Err() != nil || candidata == nil || candidata.Contrato != 1 || (ativa != nil && ativa.Contrato != candidata.Contrato) || !filepath.IsAbs(temporario) || filepath.Clean(temporario) != temporario {
			return errDiagnostico
		}
		real, err := filepath.EvalSymlinks(temporario)
		if err != nil || real != temporario {
			return errDiagnostico
		}
		raiz, err := abrirRaizProva(temporario)
		if err != nil {
			return errDiagnostico
		}
		_ = raiz.Close()
		b, err := io.ReadAll(io.LimitReader(entrada, limiteBinario+1))
		if err != nil || len(b) == 0 || len(b) > limiteBinario || digest(b) != candidata.SHA256 || !elfAutossuficiente(b) {
			return errDiagnostico
		}
		pasta, err := os.MkdirTemp(temporario, "prova-")
		if err != nil {
			return errDiagnostico
		}
		defer os.RemoveAll(pasta)
		motor := filepath.Join(pasta, "motor")
		if os.WriteFile(motor, b, 0500) != nil {
			return errDiagnostico
		}
		for _, incerto := range []bool{false, true} {
			if err := provarEstado(ctx, pasta, motor, incerto); err != nil {
				return err
			}
		}
		return nil
	}
}

func elfAutossuficiente(b []byte) bool {
	f, err := elf.NewFile(bytes.NewReader(b))
	if err != nil {
		return false
	}
	defer f.Close()
	if f.Type != elf.ET_EXEC && f.Type != elf.ET_DYN {
		return false
	}
	for _, p := range f.Progs {
		if p.Type == elf.PT_INTERP || p.Type == elf.PT_DYNAMIC {
			return false
		}
	}
	return true
}

const operacaoProva = "8832c499-da83-48ef-9f71-874bf69b60b6"

func provarEstado(ctx context.Context, pasta, motor string, incerto bool) error {
	alvo := strings.Repeat("a", 64)
	retrato, err := os.MkdirTemp(pasta, "retrato-")
	if err != nil {
		return errDiagnostico
	}
	if os.WriteFile(filepath.Join(retrato, "perfil.json"), []byte(`{"versao":2,"alvo":"`+alvo+`"}`), 0600) != nil {
		return errDiagnostico
	}
	journal := filepath.Join(retrato, "dados", "journal")
	if os.MkdirAll(journal, 0700) != nil {
		return errDiagnostico
	}
	codigo, esperado := 0, `{"versao":1,"resultado":"sem_pendencia_no_recorte","autoriza_mutacao":false,"encerradas_no_recorte":0,"pendencias":[]}`
	if incerto {
		p := filepath.Join(journal, operacaoProva)
		if os.Mkdir(p, 0700) != nil || os.WriteFile(filepath.Join(p, "intencao.json"), []byte(`{"versao":1,"operacao":"`+operacaoProva+`","alvo":"`+alvo+`","acao":"backup-banco"}`), 0600) != nil {
			return errDiagnostico
		}
		codigo, esperado = 3, `{"versao":1,"resultado":"incerto","autoriza_mutacao":false,"encerradas_no_recorte":0,"pendencias":[{"operacao":"`+operacaoProva+`","motivo":"conclusao_ausente"}]}`
	}
	ctx, cancelar := context.WithTimeout(ctx, 3*time.Second)
	defer cancelar()
	cmd := exec.CommandContext(ctx, "/usr/bin/setpriv", "--no-new-privs", "/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL", "--clearenv", "--die-with-parent", "--new-session", "--proc", "/proc", "--dev", "/dev", "--size", "8388608", "--tmpfs", "/tmp", "--ro-bind", motor, "/motor", "--ro-bind", retrato, "/retrato", "--chdir", "/", "/motor", "status", "--diretorio", "/retrato", "--alvo", alvo)
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	cmd.Stderr = io.Discard
	saida := &saidaDiagnostico{}
	cmd.Stdout = saida
	cmd.WaitDelay = time.Second
	err = cmd.Run()
	var saiu *exec.ExitError
	aceitouCodigo := (codigo == 0 && err == nil) || (codigo != 0 && errors.As(err, &saiu) && saiu.ExitCode() == codigo)
	if !aceitouCodigo || ctx.Err() != nil || saida.excedeu || saida.dados.String() != esperado+"\n" {
		return errDiagnostico
	}
	return nil
}

type saidaDiagnostico struct {
	dados   bytes.Buffer
	excedeu bool
}

func (s *saidaDiagnostico) Write(p []byte) (int, error) {
	if s.dados.Len()+len(p) > 16384 {
		s.excedeu = true
		return 0, errDiagnostico
	}
	return s.dados.Write(p)
}

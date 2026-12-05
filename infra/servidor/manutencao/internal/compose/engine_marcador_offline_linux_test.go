//go:build integration

// Exercita a raiz administrativa e a projeção somente leitura sem Engine ou SQL.
package compose

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestDDLPrimeiroPaiPastaMarcadorPrivada(t *testing.T) {
	marcador := pastaMarcadorReferenciaQA(t, t.TempDir())
	ausente, fechar, err := abrirMarcadorReferencia(marcador)
	if err != nil {
		t.Fatal("a raiz da fixture não atende ao contrato privado do emissor")
	}
	defer fechar()
	if !ausente() {
		t.Fatal("a referência começou com autorização presente")
	}
}

const conteudoMarcadorSinteticoQA = "autorizacao-sintetica-sem-sql"

func TestDDLPrimeiroPaiProjecaoMarcador(t *testing.T) {
	if os.Getenv("FA_QA_PROJECAO_MARCADOR") != "1" {
		t.Skip("projeção offline executada pelo lançador externo")
	}
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Fatal("a sonda externa precisa do UID e GID equivalentes aos do ator")
	}
	binario, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, modo := range []string{"revogar", "gravavel", "observar"} {
		t.Run(modo, func(t *testing.T) {
			ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancelar()
			marcador := pastaMarcadorReferenciaQA(t, t.TempDir())
			if os.WriteFile(filepath.Join(filepath.Dir(marcador), "canario"), nil, 0600) != nil {
				t.Fatal("canário administrativo indisponível")
			}
			args := []string{"--unshare-all", "--die-with-parent", "--cap-drop", "ALL", "--clearenv", "--proc", "/proc", "--dev", "/dev", "--ro-bind", binario, "/ator"}
			var pin pinoAtorPrimeiroPaiQA
			var fds []*os.File
			var p *projecaoMarcadorReferenciaQA
			if modo != "observar" {
				var err error
				p, err = projetarMarcadorReferenciaQA(marcador, conteudoMarcadorSinteticoQA)
				if err != nil {
					t.Fatal(err)
				}
				defer p.fechar()
				pin = p.pin
				inicio := len(args)
				args, fds = p.anexar(args)
				if modo == "gravavel" {
					args[inicio+3] = "--bind-fd" // Mesmo inode, apenas o bind do arquivo fica gravável.
				}
			}
			args = append(args, "--remount-ro", "/", "--setenv", "FA_QA_FILHO_MARCADOR", modo, "/ator", "-test.run=^TestProcessoMarcadorPrimeiroPai$")
			cmd := exec.CommandContext(ctx, "/usr/bin/bwrap", args...)
			cmd.Env, cmd.ExtraFiles, cmd.Stderr = []string{}, fds, os.Stderr
			in, ei := cmd.StdinPipe()
			out, eo := cmd.StdoutPipe()
			if ei != nil || eo != nil || cmd.Start() != nil {
				t.Fatal("sandbox sintético não iniciou")
			}
			defer func() {
				if cmd.ProcessState == nil {
					cancelar()
					_ = cmd.Wait()
				}
			}()
			if json.NewEncoder(in).Encode(pin) != nil {
				t.Fatal("pin sintético não entregue")
			}
			leitor := bufio.NewReader(out)
			if modo == "revogar" {
				if linha, _ := leitor.ReadString('\n'); linha != "MARCADOR LIDO\n" {
					t.Fatalf("o ator não confirmou a leitura privada: %q", linha)
				}
				if p.revogar() != nil || !semMarcadorPrimeiroPaiQA(marcador) {
					t.Fatal("revogação no lado administrativo não confirmada")
				}
			}
			_ = in.Close()
			corpo, err := io.ReadAll(io.LimitReader(leitor, 4096))
			if e := cmd.Wait(); e != nil || err != nil || string(corpo) != "PASS\n" {
				t.Fatalf("sandbox sintético não confirmou o controle: %q, %v", corpo, e)
			}
			if modo == "gravavel" && p.revogar() != nil {
				t.Fatal("revogação do marcador sintético não confirmada")
			}
		})
	}
}

func TestProcessoMarcadorPrimeiroPai(t *testing.T) {
	modo := os.Getenv("FA_QA_FILHO_MARCADOR")
	if modo == "" {
		t.Skip("filho sintético da projeção do marcador")
	}
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Fatal("identidade sintética divergente")
	}
	var pin pinoAtorPrimeiroPaiQA
	if json.NewDecoder(os.Stdin).Decode(&pin) != nil {
		t.Fatal("entrada sintética inválida")
	}
	if modo == "observar" {
		if !semMarcadorPrimeiroPaiQA(dirMarcadorAtorQA) {
			t.Fatal("a observação ainda vê o alias")
		}
		return
	}
	raiz, err := abrirProjecaoMarcadorQA(dirMarcadorAtorQA, pin)
	if modo == "gravavel" {
		if err == nil {
			_ = raiz.Close()
			t.Fatal("montagem gravável admitida")
		}
		return
	}
	if err != nil || modo != "revogar" {
		t.Fatal("projeção privada recusada")
	}
	defer raiz.Close()
	entradas, err := os.ReadDir(dirMarcadorAtorQA)
	if err != nil || len(entradas) != 1 || entradas[0].Name() != "autorizar" {
		t.Fatal("o sandbox recebeu mais que o marcador")
	}
	ler := func() bool {
		b, err := raiz.ReadFile("autorizar")
		return err == nil && string(b) == conteudoMarcadorSinteticoQA
	}
	outro := pin
	outro.Ino ^= 1
	if !ler() || conferirMarcadorAtorQA(raiz, outro) {
		t.Fatal("leitura do marcador ou recusa do inode divergente não confirmada")
	}
	_, _ = os.Stdout.WriteString("MARCADOR LIDO\n")
	if _, err := io.Copy(io.Discard, os.Stdin); err != nil || !ler() || conferirMarcadorAtorQA(raiz, pin) {
		t.Fatal("a guarda não recusou o inode revogado ainda legível")
	}
}

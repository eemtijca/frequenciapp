//go:build integration

// Executa a leitura do catálogo fixado em um processo descartável sem autorização SQL.
package compose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"

	"strconv"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

const (
	filtroCatalogoQA = "-test.run=^TestLeitorCatalogoAuxiliar$"
	modoCatalogoQA   = "FA_QA_LEITOR_CATALOGO"
	maxCatalogoQA    = 4096
)

type entradaCatalogoQA struct {
	Pin                                                       observacao.SocketEsperado
	Identidade                                                migrador.Identidade
	ImpressaoBase, ImpressaoAlvo, BackupSHA256, ClienteSHA256 string
	Namespaces                                                [3]string
}

func conferirCatalogoQA(t *testing.T, ctx context.Context, ler LeitorCatalogoReferencia, i entradaAtorSocketQA, p migrador.Pedido, esperado migrador.Estado) {
	t.Helper()
	estado, err := ler(ctx, i.destinoDDL(), p)
	if err != nil || estado != esperado {
		t.Fatalf("processo leitor: estado %v, esperado %v, erro %v", estado, esperado, err)
	}
	t.Logf("catálogo confirmado por processo separado no UID %d: %s", i.Pin.UID, estado)
}

func (i entradaAtorSocketQA) destinoDDL() migrador.Destino {
	return migrador.Destino{PSQL: clientePGQA, Socket: filepath.Dir(i.Pin.Caminho), Porta: 5432, Banco: bancoSocketQA, Usuario: "ensaio", SocketEsperado: i.Pin}
}

func leitorCatalogoQA(i entradaAtorSocketQA, hospedado bool) LeitorCatalogoReferencia {
	cliente, errCliente := os.ReadFile(clientePGQA)
	shaCliente := shaQA(cliente)
	return func(ctx context.Context, destino migrador.Destino, p migrador.Pedido) (migrador.Estado, error) {
		if ctx == nil || ctx.Err() != nil || p.Autorizacao != nil || p.IntencaoSHA256 != "" || destino != i.destinoDDL() ||
			p.Aprovacao.Identidade != i.Identidade.identidadeDDL() || destino.SocketEsperado.Conferir() != nil || migrador.ValidarTransicao(p) != nil {
			return migrador.Incerto, migrador.ErrDestino
		}
		if errCliente != nil {
			return migrador.Incerto, migrador.ErrSessao
		}
		a := p.Aprovacao
		entrada := entradaCatalogoQA{Pin: i.Pin, Identidade: a.Identidade, ImpressaoBase: a.ImpressaoBase, ImpressaoAlvo: a.ImpressaoAlvo,
			BackupSHA256: a.BackupSHA256, ClienteSHA256: shaCliente}
		ctx, cancelar := context.WithTimeout(ctx, 15*time.Second)
		defer cancelar()
		var c *exec.Cmd
		if hospedado {
			var err error
			for n, ns := range []string{"net", "mnt", "pid"} {
				entrada.Namespaces[n], err = os.Readlink("/proc/self/ns/" + ns)
				if err != nil {
					return migrador.Incerto, migrador.ErrSessao
				}
			}
			entrada.Pin.Caminho = dirAtorSocketQA + "/" + nomeSocketQA
			// O bind mantém dispositivo e inode. Somente o executável da fixture,
			// o socket, as bibliotecas do cliente e os blobs fixados são projetados.
			exe := adocaoQA + "/leitor-catalogo"
			binario, err := os.ReadFile(ferramentasQA + "/ensaio")
			if err != nil || os.WriteFile(exe, binario, 0555) != nil || os.Chmod(exe, 0555) != nil {
				return migrador.Incerto, migrador.ErrSessao
			}
			defer os.Remove(exe)
			args := argsSandboxSocketQA(exe, destino.Socket)
			// O diretório original de SQL é privado do supervisor. O leitor
			// recebe os arquivos fixados em uma projeção legível, sem escrita.
			sql, err := projetarCatalogoSQLQA(ferramentasQA+"/sql", adocaoQA)
			if err != nil {
				return migrador.Incerto, err
			}
			defer os.RemoveAll(sql)
			args = append(args, "--ro-bind", sql, "/sql", "--setenv", modoCatalogoQA, "hospedado", "--chdir", "/")
			args = append(args, argsUIDSocketQA()...)
			c = exec.CommandContext(ctx, "/usr/bin/bwrap", append(args, "/ator", filtroCatalogoQA)...)
			c.Env = []string{"PATH=/usr/bin:/bin"}
		} else {
			exe, err := os.Executable()
			if err != nil {
				return migrador.Incerto, migrador.ErrSessao
			}
			entrada.Namespaces[0] = i.RedePai
			c = exec.CommandContext(ctx, exe, filtroCatalogoQA)
			c.Env = []string{modoCatalogoQA + "=offline", "FA_QA_PID_LEITOR_PAI=" + strconv.Itoa(os.Getpid())}
		}
		b, err := json.Marshal(entrada)
		if err != nil || len(b) >= maxCatalogoQA {
			return migrador.Incerto, migrador.ErrSessao
		}
		c.Stdin = bytes.NewReader(b)
		var out bytes.Buffer
		c.Stdout, c.WaitDelay = limiteComMaxQA{&out, 64}, time.Second
		if c.Run() != nil || ctx.Err() != nil || i.Pin.Conferir() != nil {
			return migrador.Incerto, migrador.ErrSessao
		}
		for _, estado := range []migrador.Estado{migrador.SemCommit, migrador.JaAplicado} {
			if out.String() == string(estado)+"\nPASS\n" {
				return estado, nil
			}
		}
		return migrador.Incerto, migrador.ErrSessao
	}
}

func projetarCatalogoSQLQA(origem, raiz string) (string, error) {
	p, err := carregarDDLQA(origem)
	if err != nil {
		return "", err
	}
	pasta, err := os.MkdirTemp(raiz, "catalogo-sql-")
	if err != nil {
		return "", err
	}
	for _, a := range p.Arquivos {
		if err = os.WriteFile(filepath.Join(pasta, a.Nome+".sql"), []byte(a.SQL), 0600); err != nil {
			break
		}
		if err = os.Chmod(filepath.Join(pasta, a.Nome+".sql"), 0444); err != nil {
			break
		}
	}
	if err == nil {
		err = os.Chmod(pasta, 0555)
	}
	if err != nil {
		_ = os.RemoveAll(pasta)
		return "", err
	}
	return pasta, nil
}

func TestLeitorCatalogoAuxiliar(t *testing.T) {
	modo := os.Getenv(modoCatalogoQA)
	if modo == "" {
		t.Skip("processo auxiliar do catálogo descartável")
	}
	b, err := io.ReadAll(io.LimitReader(os.Stdin, maxCatalogoQA))
	var i entradaCatalogoQA
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err != nil || len(b) >= maxCatalogoQA || d.Decode(&i) != nil || d.Decode(new(any)) != io.EOF {
		t.Fatal("entrada do leitor inválida")
	}
	if i.Pin.UID != uint32(os.Geteuid()) {
		t.Fatal("UID efetivo do leitor divergente do pin")
	}
	if i.Identidade.Banco != bancoSocketQA || i.Identidade.Usuario != "ensaio" ||
		filepath.Base(i.Pin.Caminho) != nomeSocketQA || i.Pin.Conferir() != nil {
		t.Fatal("destino do leitor divergente")
	}
	pasta := "/runtime/sql"
	switch modo {
	case "offline":
		pai, err := strconv.Atoi(os.Getenv("FA_QA_PID_LEITOR_PAI"))
		if err != nil || pai != os.Getppid() || pai == os.Getpid() || !perimetroAtorSocketQA(i.Namespaces[0]) ||
			!montagensLeitorSomenteLeituraQA(pasta, clientePGQA) {
			t.Fatal("processo offline fora da fixture")
		}
	case "hospedado":
		pasta = "/sql"
		if !perimetroLeitorCatalogoQA(i) {
			t.Fatal("projeção do leitor não confirmada")
		}
	default:
		t.Fatal("modo de catálogo desconhecido")
	}
	p, err := carregarDDLQA(pasta)
	if err != nil {
		t.Fatal(err)
	}
	cliente, err := os.ReadFile(clientePGQA)
	if err != nil || shaQA(cliente) != i.ClienteSHA256 {
		t.Fatal("cliente do catálogo não corresponde à projeção fixada")
	}
	p.Aprovacao.Identidade = i.Identidade
	p.Aprovacao.ImpressaoBase, p.Aprovacao.ImpressaoAlvo, p.Aprovacao.BackupSHA256 = i.ImpressaoBase, i.ImpressaoAlvo, i.BackupSHA256
	destino := migrador.Destino{PSQL: clientePGQA, Socket: filepath.Dir(i.Pin.Caminho), Porta: 5432, Banco: bancoSocketQA, Usuario: "ensaio", SocketEsperado: i.Pin}
	estado, err := migrador.ObservarTransicao(t.Context(), destino, p)
	if err != nil || estado != migrador.SemCommit && estado != migrador.JaAplicado {
		t.Fatal("catálogo não confirmado")
	}
	fmt.Println(estado)
}

func perimetroLeitorCatalogoQA(i entradaCatalogoQA) bool {
	if i.Pin.Caminho != dirAtorSocketQA+"/"+nomeSocketQA || !perimetroAtorSocketQA(i.Namespaces[0]) {
		return false
	}
	for n, ns := range []string{"net", "mnt", "pid"} {
		p, err := os.Readlink("/proc/self/ns/" + ns)
		if err != nil || i.Namespaces[n] == "" || p == i.Namespaces[n] {
			return false
		}
	}
	grupos, err := os.Getgroups()
	status, e := os.ReadFile("/proc/self/status")
	if err != nil || len(grupos) != 0 || e != nil || !bytes.Contains(status, []byte("\nCapBnd:	0000000000000000\n")) {
		return false
	}
	for _, path := range []string{dirMarcadorDDLQA, "/run", "/runtime", adocaoQA} {
		if _, e := os.Lstat(path); !errors.Is(e, os.ErrNotExist) {
			return false
		}
	}
	return montagensLeitorSomenteLeituraQA(dirAtorSocketQA, "/sql", clientePGQA, "/ator")
}

func montagensLeitorSomenteLeituraQA(caminhos ...string) bool {
	for _, path := range caminhos {
		var fs syscall.Statfs_t
		if syscall.Statfs(path, &fs) != nil || fs.Flags&1 == 0 { // ST_RDONLY
			return false
		}
	}
	return true
}

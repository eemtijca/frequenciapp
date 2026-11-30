// Executa o supervisor one-shot e uma origem real em papéis separados da prova de corte.
package lancador

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestOrigemCorteQA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_CORTE_ORIGEM_QA") != "1" {
		t.Skip("Origem opt-in no ensaio isolado de corte.")
	}
	precisa(t, sandboxQA(false))
	if len(os.Args) != 5 || os.Args[2] != "--" || !hexSHA256.MatchString(os.Args[3]) || !hexSHA256.MatchString(os.Args[4]) {
		t.Fatal("Origem sem alvo e âncora da fixture.")
	}
	p := novoPerfil()
	p.Alvo, p.AncoraQualificacaoSHA256 = os.Args[3], os.Args[4]
	p.RaizTrava, p.RaizJournal, p.DiretorioCopia = "/trava", "/journal", "/backup"
	p.Socket, p.ChaveiroGPG = "/db-socket", "/chaveiro"
	q := prepararInstalacaoQA(t, p, true)
	c, err := (fonte{"/perfil", uint32(os.Geteuid())}).carregar()
	precisa(t, err)
	a := c.adocao()
	// O registro é emitido pelo provisionador, nunca pelo processo do backup.
	plano := serializar(t, struct {
		Acao   execucao.Acao
		Modo   rotina.Modo
		Adocao rotina.Adocao
	}{execucao.BackupBanco, rotina.Manual, a})
	registro := struct {
		Revisao, Plano, Schema, Destinatario string
		Banco                                copia.Banco
	}{a.RevisaoSHA256, hashBytes(plano), a.Schema, a.DestinatarioGPG, a.Banco}
	gravar(t, "/registro/vinculo.json", serializar(t, registro))
	fmt.Println("origem_pronta")
	s := bufio.NewScanner(io.LimitReader(os.Stdin, 4096))
	if !s.Scan() || filepath.Base(s.Text()) != s.Text() || s.Text() == "." || s.Text() == ".." {
		t.Fatal("Conjunto do ensaio não identificado.")
	}
	claro := q.gpg(q.privado, nil, "--decrypt", filepath.Join(p.DiretorioCopia, s.Text(), s.Text()+".dump.gpg"))
	dml := q.rodar(q.pg("pg_restore"), claro, "--data-only", "--schema=public", "--table=medidas", "--file=-")
	if !bytes.Contains(dml, []byte("17\ttestemunha-supervisor-qa\n")) {
		t.Fatal("A cópia não contém a testemunha da origem PostgreSQL 17.")
	}
	fmt.Println("testemunha_confirmada")
	if s.Scan() || s.Err() != nil {
		t.Fatal("Canal de verificação recebeu entrada inesperada.")
	}
}

func TestSupervisorCorteQA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_CORTE_SUPERVISOR_QA") != "1" {
		t.Skip("Supervisor opt-in no ensaio isolado de corte.")
	}
	precisa(t, sandboxQA(false))
	for _, p := range []string{"/estado", "/registro", "/antigo", "/admin"} {
		if _, err := os.Lstat(p); !os.IsNotExist(err) {
			t.Fatal("O supervisor recebeu recursos de outro papel.")
		}
	}
	if len(os.Args) < 4 || os.Args[2] != "--" {
		t.Fatal("Entrada one-shot do ensaio inválida.")
	}
	os.Exit(executarSupervisorCorteQA(t, os.Args[3:]))
}

func executarSupervisorCorteQA(t *testing.T, args []string) int {
	t.Helper()
	// O manifesto é vinculado localmente na fixture; o broker não o autentica.
	base, err := os.MkdirTemp("/tmp", "corte-selecao-qa-")
	precisa(t, err)
	defer func() { precisa(t, os.RemoveAll(base)) }()
	raiz := filepath.Join(base, "geracoes")
	_, primeira := selecaoQA(t, raiz)
	s := abrirSelecaoQA(t, raiz)
	defer func() { precisa(t, s.Fechar()) }()
	prova := &autoridade{selecao: s, conferir: func(ctx context.Context, m geracoes.Manifesto, op operacao, a rotina.Adocao) error {
		if op != (operacao{modo: rotina.Manual}) || !bytes.Equal(serializar(t, m), primeira.Manifesto) {
			return rotina.ErrAutoridade
		}
		return provarCorteQA(ctx, a)
	}}
	return executar(t.Context(), args, os.Stdout, fonte{"/perfil", uint32(os.Geteuid())}, prova)
}

func provarCorteQA(ctx context.Context, a rotina.Adocao) error {
	c, err := (&net.Dialer{Timeout: time.Second}).DialContext(ctx, "unix", "/canal")
	if err != nil {
		return err
	}
	defer c.Close()
	if err := c.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
		return err
	}
	p := struct{ Acao, Alvo, Revisao string }{"provar-backup", a.Alvo, a.RevisaoSHA256}
	if err := json.NewEncoder(c).Encode(p); err != nil {
		return err
	}
	var r struct{ Estado, Alvo, Revisao string }
	if err := json.NewDecoder(io.LimitReader(c, 4096)).Decode(&r); err != nil ||
		r.Estado != "autorizado" || r.Alvo != a.Alvo || r.Revisao != a.RevisaoSHA256 {
		return rotina.ErrAutoridade
	}
	return ctx.Err()
}

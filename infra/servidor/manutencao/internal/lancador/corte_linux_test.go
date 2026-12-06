// Executa o supervisor one-shot e uma origem real em papéis separados da prova de corte.
package lancador

import (
	"bufio"
	"bytes"
	"crypto/ed25519"
	"fmt"
	"io"

	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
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
	c = composicaoQA(c)
	a := c.adocao()
	// Seleção e chave de corte são provisionadas fora do executor. Outra
	// geração também passa no diagnóstico, mas não consta no registro de corte.
	chave, _ := selecaoQA(t, "/geracoes/adotada")
	s := abrirSelecaoQA(t, "/geracoes/adotada")
	m, _, err := s.Selecionada()
	precisa(t, err)
	a.InsumosSHA256 = insumosBackupAgendado(m, c, a)
	precisa(t, s.Fechar())
	precisa(t, os.Mkdir("/geracoes/outra", 0700))
	gravar(t, "/geracoes/outra/trava", nil)
	gravar(t, "/geracoes/outra/publica-qa", chave.Public().(ed25519.PublicKey))
	s = abrirSelecaoQA(t, "/geracoes/outra")
	precisa(t, s.Inicializar(t.Context(), pacoteSelecaoQA(t, chave, 2, diagnosticoQA(2))))
	precisa(t, s.Fechar())
	publica, privada, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	gravar(t, "/assinatura/corte.key", privada.Seed())
	gravar(t, "/perfil/corte.pub", publica)
	// O registro é emitido pelo provisionador, nunca pelo processo do backup.
	registro := struct {
		Vinculo              adocao.VinculoBackup
		Schema, Destinatario string
		Banco                copia.Banco
	}{vinculoBackupAgendado(m, c, a), a.Schema, a.DestinatarioGPG, a.Banco}
	gravar(t, "/registro/vinculo.json", serializar(t, registro))
	fmt.Println("origem_pronta")
	entrada := bufio.NewScanner(io.LimitReader(os.Stdin, 4096))
	if !entrada.Scan() || filepath.Base(entrada.Text()) != entrada.Text() || entrada.Text() == "." || entrada.Text() == ".." {
		t.Fatal("Conjunto do ensaio não identificado.")
	}
	claro := q.gpg(q.privado, nil, "--decrypt", filepath.Join(p.DiretorioCopia, entrada.Text(), entrada.Text()+".dump.gpg"))
	dml := q.rodar(q.pg("pg_restore"), claro, "--data-only", "--schema=public", "--table=medidas", "--file=-")
	if !bytes.Contains(dml, []byte("17\ttestemunha-supervisor-qa\n")) {
		t.Fatal("A cópia não contém a testemunha da origem PostgreSQL 17.")
	}
	fmt.Println("testemunha_confirmada")
	if entrada.Scan() || entrada.Err() != nil {
		t.Fatal("Canal de verificação recebeu entrada inesperada.")
	}
}

func TestSupervisorCorteQA(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_CORTE_SUPERVISOR_QA") != "1" {
		t.Skip("Supervisor opt-in no ensaio isolado de corte.")
	}
	precisa(t, sandboxQA(false))
	for _, p := range []string{"/estado", "/registro", "/antigo", "/admin", "/assinatura"} {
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
	s := abrirSelecaoQA(t, "/geracao")
	defer func() { precisa(t, s.Fechar()) }()
	publica, err := os.ReadFile("/perfil/corte.pub")
	precisa(t, err)
	v, err := adocao.AbrirVerificadorBackup("/canal-pasta/socket", publica, uint32(os.Geteuid()), uint32(os.Getegid()))
	precisa(t, err)
	c, err := (fonte{"/perfil", uint32(os.Geteuid())}).carregar()
	precisa(t, err)
	c = composicaoQA(c)
	prova := &autoridade{selecao: s, backupAgendado: v}
	return executarConfig(t.Context(), args, os.Stdout, fonte{"/perfil", uint32(os.Geteuid())}, prova, &c)
}

func composicaoQA(c configuracao) configuracao {
	c.identidadesComposicao = [2]pino{
		{SHA256: strings.Repeat("a", 64)},
		{SHA256: strings.Repeat("b", 64)},
	}
	c.composicao.Catalogo = catalogoComposicao{Diretorio: "/catalogo", MinimoConjuntos: 30}
	return c
}

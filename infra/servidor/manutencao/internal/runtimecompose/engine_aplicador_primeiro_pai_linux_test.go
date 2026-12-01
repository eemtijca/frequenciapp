// Executa o aplicador e o leitor da referência em processos distintos, sem chaves ou Engine.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

const modoSQLPrimeiroPaiQA = "FA_QA_SQL_PRIMEIRO_PAI"
const dirMarcadorAtorQA = "/autorizacao"

type entradaSQLPrimeiroPaiQA struct {
	Pin            observador.SocketEsperado
	Aprovacao      migrador.Aprovacao
	Rede           string
	Marcador       pinoAtorPrimeiroPaiQA
	IntencaoSHA256 string `json:",omitempty"`
}

// operarSQLPrimeiroPaiQA é a entrada somente leitura usada também pelo supervisor da adoção.
func operarSQLPrimeiroPaiQA(t *testing.T, ctx context.Context, b instanciaPrimeiroPaiQA, p migrador.Pedido, marcador string) (migrador.Estado, error) {
	t.Helper()
	if marcador != "" {
		return migrador.Incerto, errReferenciaPrimeiroPaiQA
	}
	return executarProcessoSQLPrimeiroPaiQA(t, ctx, b, p, nil)
}

func executarProcessoSQLPrimeiroPaiQA(t *testing.T, ctx context.Context, b instanciaPrimeiroPaiQA, p migrador.Pedido, intencao *registroIntencaoDDLReferenciaQA) (migrador.Estado, error) {
	t.Helper()
	if ctx.Err() != nil || b.conferir(ctx) != nil || p.Autorizacao != nil || p.IntencaoSHA256 != "" || migrador.ValidarAditiva(p) != nil {
		return migrador.Incerto, errReferenciaPrimeiroPaiQA
	}
	rede, err := os.Readlink("/proc/self/ns/net")
	if err != nil {
		return migrador.Incerto, err
	}
	pin := b.Banco.Socket
	pin.Caminho = socketAdocaoPrimeiroPaiQA
	i := entradaSQLPrimeiroPaiQA{Pin: pin, Aprovacao: p.Aprovacao, Rede: rede}
	args := argsSandboxSocketQA(ferramentasQA+"/ensaio", filepath.Dir(b.Banco.Socket.Caminho))
	modo := "observar"
	var arquivos []*os.File
	var revogar func() error
	if intencao != nil {
		marcador := filepath.Join(intencao.pasta, "autorizar")
		if marcador != referenciaQA+"/marcador/autorizar" {
			return migrador.Incerto, errReferenciaPrimeiroPaiQA
		}
		projecao, err := intencao.projetar(&i)
		if err != nil {
			return migrador.Incerto, err
		}
		args, arquivos = projecao.anexar(args)
		revogar = projecao.revogar
		defer func() {
			if revogar != nil {
				_ = revogar()
			}
			projecao.fechar()
		}()
		modo = "aplicar"
	}
	entrada, err := json.Marshal(i)
	if err != nil || len(entrada) > limiteAtorPrimeiroPaiQA {
		return migrador.Incerto, errReferenciaPrimeiroPaiQA
	}
	args = append(args, "--setenv", modoSQLPrimeiroPaiQA, modo, "--chdir", "/", "--remount-ro", "/")
	args = append(args, argsUIDSocketQA()...)
	cmd := exec.CommandContext(ctx, "/usr/bin/bwrap", append(args, "/ator", "-test.run=^TestProcessoSQLPrimeiroPai$", "-test.timeout=2m10s")...)
	cmd.Env = []string{}
	cmd.Stdin, cmd.ExtraFiles = bytes.NewReader(entrada), arquivos
	var out bytes.Buffer
	cmd.Stdout, cmd.WaitDelay = limiteComMaxQA{&out, 4096}, time.Second
	if intencao != nil && (!intencao.conferir() || ctx.Err() != nil) {
		return migrador.Incerto, errReferenciaPrimeiroPaiQA
	}
	err = cmd.Run()
	if revogar != nil {
		erroRevogacao := revogar()
		revogar = nil
		if erroRevogacao != nil {
			return migrador.Incerto, errReferenciaPrimeiroPaiQA
		}
	}
	if err != nil || ctx.Err() != nil || b.conferir(ctx) != nil || (intencao != nil && !intencao.conferir()) {
		return migrador.Incerto, errReferenciaPrimeiroPaiQA
	}
	for _, estado := range []migrador.Estado{migrador.SemCommit, migrador.JaAplicado, migrador.Aplicado} {
		if out.String() == string(estado)+"\nPASS\n" {
			return estado, nil
		}
	}
	return migrador.Incerto, errReferenciaPrimeiroPaiQA
}

func TestProcessoSQLPrimeiroPai(t *testing.T) {
	modo := os.Getenv(modoSQLPrimeiroPaiQA)
	if modo == "" {
		t.Skip("auxiliar hospedado de SQL de primeiro pai")
	}
	i, err := lerQuadroPrimeiroPaiQA[entradaSQLPrimeiroPaiQA](os.Stdin, limiteAtorPrimeiroPaiQA)
	if err != nil || !perimetroAtorSocketQA(i.Rede) || !somenteLeituraAtorQA(dirAtorSocketQA) ||
		i.Pin.Caminho != socketAdocaoPrimeiroPaiQA || i.Pin.Conferir() != nil || i.identidadeInvalida() {
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
	estado, err := executarSQLPrimeiroPaiQA(t.Context(), modo, i, clientePGQA)
	if err != nil {
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
	_, _ = os.Stdout.WriteString(string(estado) + "\n")
}

func executarSQLPrimeiroPaiQA(ctx context.Context, modo string, i entradaSQLPrimeiroPaiQA, cliente string) (migrador.Estado, error) {
	a := i.Aprovacao
	p := migrador.Pedido{Base: a.Base, Alvo: a.Alvo, Aprovacao: a, Arquivos: []migrador.Arquivo{{Nome: historicaPrimeiroPaiQA, SQL: sqlBasePrimeiroPaiQA}, {Nome: aditivaPrimeiroPaiQA, SQL: sqlNovoPrimeiroPaiQA}}}
	d := migrador.Destino{PSQL: cliente, Socket: dirAtorSocketQA, Porta: 5432, Banco: nomeBancoPrimeiroPaiQA, Usuario: aplicadorPrimeiroPaiQA, SocketEsperado: i.Pin}
	switch modo {
	case "observar":
		if i.IntencaoSHA256 != "" || i.Marcador != (pinoAtorPrimeiroPaiQA{}) || !semMarcadorPrimeiroPaiQA(dirMarcadorAtorQA) {
			return migrador.Incerto, errReferenciaPrimeiroPaiQA
		}
		return migrador.ObservarAditiva(ctx, d, p)
	case "aplicar":
		if !hashValido.MatchString(i.IntencaoSHA256) {
			return migrador.SemCommit, migrador.ErrAutorizacao
		}
		raiz, err := abrirProjecaoMarcadorQA(dirMarcadorAtorQA, i.Marcador)
		if err != nil {
			return migrador.Incerto, err
		}
		defer raiz.Close()
		p.Autorizacao, p.IntencaoSHA256 = raiz, i.IntencaoSHA256
		r, err := migrador.ExecutarAditivaVinculada(ctx, d, p, func(ctx context.Context) error {
			if e := ctx.Err(); e != nil {
				return e
			}
			if !conferirMarcadorAtorQA(raiz, i.Marcador) {
				return errReferenciaPrimeiroPaiQA
			}
			return i.Pin.Conferir()
		})
		if err != nil {
			return r.Estado, err
		}
		if r.Estado != migrador.Aplicado || r.Aplicadas != 1 {
			return migrador.Incerto, errReferenciaPrimeiroPaiQA
		}
		return r.Estado, nil
	default:
		return migrador.Incerto, errReferenciaPrimeiroPaiQA
	}
}

func (i entradaSQLPrimeiroPaiQA) identidadeInvalida() bool {
	a := i.Aprovacao.Identidade
	return a.Banco != nomeBancoPrimeiroPaiQA || a.Usuario != aplicadorPrimeiroPaiQA || a.Schema != schemaPrimeiroPaiQA
}

func pastaMarcadorReferenciaQA(t *testing.T, referencia string) string {
	t.Helper()
	pasta := filepath.Join(referencia, "marcador")
	criarDirPrimeiroPaiQA(t, pasta, os.Geteuid(), 0700)
	return filepath.Join(pasta, "autorizar")
}

func emitirPrimeiroPaiProvisionadoQA(t *testing.T, ctx context.Context, p pedidoReferenciaPrimeiroPaiQA, g genealogiaPrimeiroPaiQA) (Emissao, error) {
	t.Helper()
	// Estes preparadores usam Fatal; publica a fase mesmo se não retornarem.
	preparo := "referencia.engine"
	defer func() {
		if preparo != "" && t.Failed() {
			registrarCadeiaQA(preparo, false)
		}
	}()
	e := iniciarEngineEmQA(t, ctx, referenciaQA, engineReferenciaPrimeiroPaiQA)
	registrarCadeiaQA(preparo, true)
	preparo = "referencia.pilha"
	pilha := e.subirPrimeiroPai(t, ctx, g)
	registrarCadeiaQA(preparo, true)
	preparo = ""
	if p.Adocao.Engine.Redes[redeQA] == pilha.esperado.Engine.Redes[redeQA] || p.Adocao.Engine.Socket.Dispositivo == e.pin.Dispositivo ||
		p.Adocao.Banco.Socket.Dispositivo == pilha.banco.Banco.Socket.Dispositivo {
		registrarCadeiaQA("referencia.separacao", false)
		return Emissao{}, errReferenciaPrimeiroPaiQA
	}
	registrarCadeiaQA("referencia.separacao", true)
	plano, err := implantacao.Preparar(pilha.cfg)
	registrarCadeiaQA("referencia.plano", err == nil)
	if err != nil {
		return Emissao{}, err
	}
	troca := pedidoInventariosQA(t, plano, p.Adocao, p.Plano.Vinculo.AlvoOperacional, g.base, g.alvo)
	preparo = "referencia.marcador"
	marcador := pastaMarcadorReferenciaQA(t, referenciaQA)
	preparo = ""
	a := g.aprovacaoPrimeiroPai(pilha.banco.Banco)
	// Gera o pin a partir de uma cifra própria do banco de referência.
	recibo := backupReferenciaPrimeiroPaiQA(t, ctx, e, pilha.banco)
	a.BackupSHA256 = recibo.SHA256
	d := migrador.Destino{PSQL: clientePGQA, Socket: filepath.Dir(pilha.banco.Banco.Socket.Caminho), Porta: 5432, Banco: a.Identidade.Banco, Usuario: a.Identidade.Usuario, SocketEsperado: pilha.banco.Banco.Socket}
	dados, err := e.medirLinhaPrimeiroPai(ctx, pilha.banco)
	registrarCadeiaQA("referencia.testemunha", err == nil)
	if err != nil {
		return Emissao{}, err
	}
	troca, i, err := prepararEmissaoPrimeiroPaiQA(p, g, troca, EntradaEmissaoTransicao{EntradaEmissao: entradaQA(p.Adocao, pilha.esperado, pilha.cfg, pilha.imagens),
		PedidoDDL: migrador.Pedido{Aprovacao: a}, DestinoDDL: d, Marcador: marcador, DadosSHA256: dados})
	if err != nil {
		return Emissao{}, err
	}
	var intencao *registroIntencaoDDLReferenciaQA
	defer func() {
		if intencao != nil {
			_ = intencao.raiz.Close()
		}
	}()
	ator := AtorDDLReferencia{MedirDados: func(ctx context.Context, b retratoapp.BancoEsperado) (string, error) {
		if b != pilha.banco.Banco {
			return "", errReferenciaPrimeiroPaiQA
		}
		return e.medirLinhaPrimeiroPai(ctx, pilha.banco)
	}, Aplicar: func(ctx context.Context, destino migrador.Destino, p migrador.Pedido, m string) error {
		if m != marcador || destino != d || intencao != nil || ctx.Err() != nil || pilha.banco.conferir(ctx) != nil {
			registrarCadeiaQA("referencia.ddl_precondicoes", false)
			return errReferenciaPrimeiroPaiQA
		}
		var err error
		intencao, err = registrarIntencaoDDLReferenciaQA(m, plano.Dados(), p, d.SocketEsperado, dados, recibo)
		registrarCadeiaQA("referencia.ddl_intencao", err == nil)
		if err != nil {
			return errReferenciaPrimeiroPaiQA
		}
		r, err := executarProcessoSQLPrimeiroPaiQA(t, ctx, pilha.banco, p, intencao)
		ok := err == nil && r == migrador.Aplicado
		registrarCadeiaQA("referencia.ddl_aplicacao", ok)
		if !ok {
			return errReferenciaPrimeiroPaiQA
		}
		return nil
	}}
	ler := func(ctx context.Context, destino migrador.Destino, p migrador.Pedido) (migrador.Estado, error) {
		if destino != d || !semMarcadorPrimeiroPaiQA(marcador) || (intencao != nil && !intencao.conferir()) {
			registrarCadeiaQA("referencia.catalogo_guarda", false)
			return migrador.Incerto, errReferenciaPrimeiroPaiQA
		}
		estado, err := operarSQLPrimeiroPaiQA(t, ctx, pilha.banco, p, "")
		if err != nil {
			registrarCadeiaQA("referencia.catalogo_leitura", false)
		}
		return estado, err
	}
	// As duas bases foram observadas por seus supervisores antes da cópia.
	historico := append([]lote.Registro(nil), p.Historico...)
	emissao, err := EmitirAditivaEmReferencia(ctx, troca, i, historico, p.Config, p.Qualificar, e.executorQA(t), ator, ler)
	registrarCadeiaQA("referencia.emissao", err == nil)
	if err != nil {
		return Emissao{}, err
	}
	if intencao == nil || !intencao.conferir() {
		registrarCadeiaQA("referencia.pos_ddl_intencao", false)
		return Emissao{}, errReferenciaPrimeiroPaiQA
	}
	if !semMarcadorPrimeiroPaiQA(marcador) {
		registrarCadeiaQA("referencia.pos_ddl_marcador", false)
		return Emissao{}, errReferenciaPrimeiroPaiQA
	}
	registrarCadeiaQA("referencia.pos_ddl_marcador", true)
	preparo = "referencia.pos_troca_app"
	appAlvo := e.idServico(t, ctx, "app")
	preparo = ""
	if appAlvo == pilha.esperado.Engine.Servicos["app"].ID {
		registrarCadeiaQA("referencia.pos_troca_app", false)
		return Emissao{}, errReferenciaPrimeiroPaiQA
	}
	if e.conferirContainerCgroupQA(ctx, appAlvo, 0, "") != nil {
		registrarCadeiaQA("referencia.pos_troca_cgroup_app", false)
		return Emissao{}, errReferenciaPrimeiroPaiQA
	}
	if e.conferirContainerCgroupQA(ctx, pilha.banco.id, pilha.banco.pid, pilha.banco.inicio) != nil {
		registrarCadeiaQA("referencia.pos_troca_cgroup_banco", false)
		return Emissao{}, errReferenciaPrimeiroPaiQA
	}
	registrarCadeiaQA("referencia.pos_troca_cgroup_banco", true)
	return emissao, nil
}

func backupReferenciaPrimeiroPaiQA(t *testing.T, ctx context.Context, e *engineQA, b instanciaPrimeiroPaiQA) reciboCifraReferenciaQA {
	t.Helper()
	// A chave simétrica efêmera não deixa o processo de referência. A cifra é
	// descartada após medir seus bytes; não é o backup recuperado da adoção.
	chave := make([]byte, 32)
	_, err := rand.Read(chave)
	exigirCadeiaQA(t, "referencia.backup_chave", err)
	chaveHex := hex.EncodeToString(chave)
	home := referenciaQA + "/gpg"
	func() {
		defer func() { registrarCadeiaQA("referencia.backup_chaveiro", !t.Failed()) }()
		criarDirPrimeiroPaiQA(t, home, 0, 0700)
	}()
	const dump = `export PGPASSWORD="$POSTGRES_PASSWORD"; exec pg_dump -w --format=custom -h "$PGHOST" -p 5432 -U postgres -d "$POSTGRES_DB" --schema=public`
	exigirCadeiaQA(t, "referencia.backup_pin", b.conferir(ctx))
	dados, err := e.dockerLimitado(ctx, nil, 1<<20, "exec", b.id, "sh", "-ec", dump)
	exigirCadeiaQA(t, "referencia.backup_dump", err)
	cmd := exec.CommandContext(ctx, "/usr/bin/gpg", "--no-options", "--homedir", home, "--batch", "--pinentry-mode", "loopback", "--passphrase-fd", "3", "--symmetric", "--output", "-")
	r, w, err := os.Pipe()
	exigirCadeiaQA(t, "referencia.backup_canal_chave", err)
	defer r.Close()
	_, err = w.WriteString(chaveHex + "\n")
	exigirCadeiaQA(t, "referencia.backup_escrever_chave", errors.Join(err, w.Close()))
	cmd.ExtraFiles = []*os.File{r}
	cmd.Stdin = bytes.NewReader(dados)
	cmd.Env = []string{"HOME=/nonexistent", "PATH=/usr/bin:/bin", "LC_ALL=C"}
	var out bytes.Buffer
	cmd.Stdout, cmd.WaitDelay = limiteComMaxQA{&out, 2 << 20}, time.Second
	exigirCadeiaQA(t, "referencia.backup_cifra", cmd.Run())
	t.Cleanup(func() {
		vida, parar := context.WithTimeout(context.Background(), 5*time.Second)
		defer parar()
		c := exec.CommandContext(vida, "/usr/bin/gpgconf", "--homedir", home, "--kill", "gpg-agent")
		c.Env = cmd.Env
		err := c.Run()
		registrarCadeiaQA("referencia.backup_agente", err == nil)
		if err != nil {
			t.Error("agente da referência não recolhido")
		}
	})
	if out.Len() == 0 {
		registrarCadeiaQA("referencia.backup_saida", false)
		t.Fatal("cifra da referência não confirmada")
	}
	exigirCadeiaQA(t, "referencia.backup_pin_final", b.conferir(ctx))
	return reciboCifraReferenciaQA{SHA256: shaQA(out.Bytes()), Bytes: out.Len()}
}

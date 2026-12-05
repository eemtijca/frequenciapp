// Delimita os insumos e o canal privado da futura emissão de primeiro pai.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"io"
	"os"
	"slices"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

const limitePedidoPrimeiroPaiQA = 64 << 10
const limiteRespostaPrimeiroPaiQA = 4 * limiteProva

var errReferenciaPrimeiroPaiQA = errors.New("canal privado de referência não confirmado")

// O plano e o retrato contêm pins, não acesso à adoção. As únicas chaves no
// quadro são efêmeras, dedicadas à assinatura pela referência descartável.
// Não enviar modelos Compose, credenciais do banco/espelho, dump ou journal.
type pedidoReferenciaPrimeiroPaiQA struct {
	Adocao             retratoapp.Esperado
	Historico          []lote.Registro `json:",omitempty"`
	Plano              migracaooperacional.Plano
	Epoca, Sequencia   uint64
	Config, Qualificar ed25519.PrivateKey
}

func (p pedidoReferenciaPrimeiroPaiQA) confere() bool {
	a, v, m := p.Adocao, p.Plano.Vinculo, p.Plano.Aprovacao
	prefixo := adocaoQA + "/dados/volumes/" + volumeQA + "/_data"
	return a.Engine.Raiz == adocaoQA+"/dados" && a.Engine.Socket.Caminho == adocaoQA+"/engine.sock" &&
		a.Engine.Socket.UID == 0 && a.Engine.Socket.Inode != 0 && a.Banco.Socket.Inode != 0 &&
		a.Engine.VolumeBanco.Origem == prefixo && a.Banco.Socket.Caminho == socketAdocaoPrimeiroPaiQA && a.Banco.Socket.UID == uidAtorSocketQA &&
		a.Banco.Porta == 5432 && a.Banco.Cluster != "" && a.Banco.Cluster == m.Identidade.Cluster &&
		a.Banco.Nome == m.Identidade.Banco && a.Banco.Schema == m.Identidade.Schema &&
		a.Banco.BancoOID == m.Identidade.BancoOID && a.Banco.SchemaOID == m.Identidade.SchemaOID &&
		revisaoGitQA.MatchString(v.Base) && revisaoGitQA.MatchString(v.Alvo) && v.Base != v.Alvo &&
		a.Engine.RevisaoApp == v.Base && m.Base == v.Base && m.Alvo == v.Alvo &&
		hashValido.MatchString(m.BackupSHA256) && hashValido.MatchString(p.Plano.TestemunhoSHA256) &&
		hashValido.MatchString(p.Plano.AmbienteSHA256) && hashValido.MatchString(p.Plano.CustodiaSHA256) &&
		p.Epoca != 0 && p.Sequencia != 0 && chaveValida(p.Config) && chaveValida(p.Qualificar) && !bytes.Equal(p.Config, p.Qualificar)
}

func lerQuadroPrimeiroPaiQA[T any](r io.Reader, limite int64) (T, error) {
	var quadro, zero T
	b, err := io.ReadAll(io.LimitReader(r, limite+1))
	if err != nil || int64(len(b)) > limite {
		return zero, errReferenciaPrimeiroPaiQA
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(&quadro) != nil || d.Decode(new(json.RawMessage)) != io.EOF {
		return zero, errReferenciaPrimeiroPaiQA
	}
	canonico, err := json.Marshal(quadro)
	if err != nil || !bytes.Equal(b, canonico) {
		return zero, errReferenciaPrimeiroPaiQA
	}
	return quadro, nil
}

const testeReferenciaPrimeiroPaiQA = "TestEmitirDDLPrimeiroPaiNaReferencia"

func emitirEmReferenciaPrimeiroPaiQA(t *testing.T, ctx context.Context, p pedidoReferenciaPrimeiroPaiQA, fonte observador.SocketEsperado, pidPG int32) (Emissao, string, error) {
	t.Helper()
	if ctx == nil || ctx.Err() != nil {
		registrarCadeiaQA("referencia_pai.contexto_inicial", false)
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	if !p.confere() {
		registrarCadeiaQA("referencia_pai.pedido", false)
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	if !perimetroOrigemPrimeiroPaiQA(p.Adocao) {
		registrarCadeiaQA("referencia_pai.perimetro_origem", false)
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	ctx, cancelar := context.WithTimeout(ctx, 5*time.Minute)
	defer cancelar()
	pg, err := projetarPinPGAdoQA(ctx, p.Adocao, fonte, pidPG)
	registrarCadeiaQA("referencia_pai.pin_origem", err == nil)
	if err != nil {
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	defer pg.Close()
	b, err := json.Marshal(p)
	if err != nil || len(b) > limitePedidoPrimeiroPaiQA {
		registrarCadeiaQA("referencia_pai.serializacao_pedido", false)
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	canal, err := os.CreateTemp(raizQA, "primeiro-pai-")
	if err != nil {
		registrarCadeiaQA("referencia_pai.criar_descritor", false)
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	defer canal.Close()
	if os.Remove(canal.Name()) != nil {
		registrarCadeiaQA("referencia_pai.desvincular_descritor", false)
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	registrarCadeiaQA("referencia_pai.descritor_privado", true)
	// O construtor pode recusar a captura dos namespaces com Fatal.
	preparado := false
	defer func() {
		if !preparado && t.Failed() {
			registrarCadeiaQA("referencia_pai.namespaces", false)
		}
	}()
	cmd := comandoReferenciaQA(t, ctx, testeReferenciaPrimeiroPaiQA, "4m30s")
	preparado = true
	cmd.Stdin, cmd.ExtraFiles = bytes.NewReader(b), []*os.File{canal}
	cmd.WaitDelay = 2 * time.Second
	cmd.Stderr = novaTrilhaFilhoCadeiaQA(os.Stderr, etapasReferenciaCadeiaQA)
	err = cmd.Start()
	registrarCadeiaQA("referencia_pai.iniciar", err == nil)
	if err != nil {
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	err = cmd.Wait()
	registrarCadeiaQA("referencia_pai.saida", err == nil)
	if ctx.Err() != nil {
		registrarCadeiaQA("referencia_pai.contexto_final", false)
	}
	if err != nil || ctx.Err() != nil {
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	return relerEmissaoCadeiaQA(canal)
}

func relerEmissaoCadeiaQA(canal io.ReadSeeker) (Emissao, string, error) {
	if _, err := canal.Seek(0, io.SeekStart); err != nil {
		registrarCadeiaQA("manifesto.rebobinar", false)
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	emissao, err := lerQuadroPrimeiroPaiQA[Emissao](canal, limiteRespostaPrimeiroPaiQA)
	registrarCadeiaQA("manifesto.quadro_canonico", err == nil)
	if err != nil {
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	completa := emissaoCompletaPrimeiroPaiQA(emissao)
	registrarCadeiaQA("manifesto.envelopes_completos", completa)
	if !completa {
		return Emissao{}, "", errReferenciaPrimeiroPaiQA
	}
	sha := somaProva(emissao.Recibo.Manifesto)
	registrarCadeiaQA("manifesto.digest_fixado", true)
	return emissao, sha, nil
}

// O gate inicial exige uma raiz vazia. Aqui a adoção já está provisionada,
// portanto reconferimos o /run descartável e os sockets físicos esperados.
func perimetroOrigemPrimeiroPaiQA(a retratoapp.Esperado) bool {
	if os.Getenv("FA_QA_ENGINE") != "1" || os.Geteuid() != 0 {
		return false
	}
	var fs syscall.Statfs_t
	var st syscall.Stat_t
	if syscall.Statfs(raizQA, &fs) != nil || fs.Type != 0x01021994 ||
		syscall.Lstat(raizQA, &st) != nil || st.Mode != syscall.S_IFDIR|0700 || st.Uid != 0 {
		return false
	}
	pid1, err := os.ReadFile("/proc/1/comm")
	return err == nil && string(pid1) == "bash\n" && a.Engine.Socket.Caminho == adocaoQA+"/engine.sock" && a.Engine.Socket.UID == 0 &&
		a.Engine.Raiz == adocaoQA+"/dados" && a.Engine.Socket.Conferir() == nil
}

func emissaoCompletaPrimeiroPaiQA(e Emissao) bool {
	return len(e.Prova) > 0 && len(e.Recibo.Manifesto) > 0 && len(e.Assinatura) == ed25519.SignatureSize && len(e.Recibo.Assinatura) == ed25519.SignatureSize
}

type emissorPrimeiroPaiQA func(*testing.T, context.Context, pedidoReferenciaPrimeiroPaiQA, genealogiaPrimeiroPaiQA) (Emissao, error)

// prepararEmissaoPrimeiroPaiQA liga a genealogia lida do Git ao plano recebido
// pelo quadro privado. Destino, catálogo, digest da cifra e massa da referência
// são fornecidos pelo provisionador local, não pelo lado da adoção.
func prepararEmissaoPrimeiroPaiQA(p pedidoReferenciaPrimeiroPaiQA, g genealogiaPrimeiroPaiQA,
	troca implantacao.Pedido, entrada EntradaEmissaoTransicao) (implantacao.Pedido, EntradaEmissaoTransicao, error) {
	m := p.Plano
	if !p.confere() || g.base.Revisao != m.Vinculo.Base || g.alvo.Revisao != m.Vinculo.Alvo ||
		troca.AlvoOperacional != m.Vinculo.AlvoOperacional || len(entrada.PedidoDDL.Arquivos) != 0 ||
		entrada.PlanoAdotado.Vinculo != (migracaooperacional.Plano{}).Vinculo || entrada.PedidoDDL.Autorizacao != nil || entrada.PedidoDDL.IntencaoSHA256 != "" {
		registrarCadeiaQA("referencia.vinculo_entrada", false)
		return implantacao.Pedido{}, EntradaEmissaoTransicao{}, errReferenciaPrimeiroPaiQA
	}
	arquivos, err := migracaooperacional.ConferirLoteAditivo(migracaooperacional.PrimeiroPaiAditivo{Base: g.base, Alvo: g.alvo, Historico: g.historico}, m.Aprovacao)
	if err != nil || !slices.Equal(arquivos, g.arquivos) {
		registrarCadeiaQA("referencia.lote_aditivo", false)
		return implantacao.Pedido{}, EntradaEmissaoTransicao{}, errReferenciaPrimeiroPaiQA
	}
	troca.MigracoesBase, troca.MigracoesAlvo = g.base, g.alvo
	entrada.Adocao, entrada.PlanoAdotado = p.Adocao, m
	entrada.Epoca, entrada.Sequencia = p.Epoca, p.Sequencia
	ddl := &entrada.PedidoDDL
	ddl.Base, ddl.Alvo, ddl.Arquivos = g.base.Revisao, g.alvo.Revisao, arquivos
	ddl.Aprovacao.Base, ddl.Aprovacao.Alvo = ddl.Base, ddl.Alvo
	ddl.Aprovacao.Anteriores, ddl.Aprovacao.Novas = slices.Clone(m.Aprovacao.Anteriores), slices.Clone(m.Aprovacao.Novas)
	if ddl.Aprovacao.BackupSHA256 == m.Aprovacao.BackupSHA256 {
		registrarCadeiaQA("referencia.ddl_backup_independente", false)
		return implantacao.Pedido{}, EntradaEmissaoTransicao{}, errReferenciaPrimeiroPaiQA
	}
	if migrador.ValidarAditiva(*ddl) != nil {
		registrarCadeiaQA("referencia.ddl_pedido", false)
		return implantacao.Pedido{}, EntradaEmissaoTransicao{}, errReferenciaPrimeiroPaiQA
	}
	registrarCadeiaQA("referencia.ddl_pedido", true)
	return troca, entrada, nil
}

func TestEmitirDDLPrimeiroPaiNaReferencia(t *testing.T) {
	servirReferenciaPrimeiroPaiQA(t, emitirPrimeiroPaiProvisionadoQA)
}

func servirReferenciaPrimeiroPaiQA(t *testing.T, emitir emissorPrimeiroPaiQA) {
	t.Helper()
	if os.Getenv("FA_QA_ENGINE") != "" {
		defer func() {
			if t.Failed() {
				// As recusas das etapas posteriores já foram publicadas.
			}
		}()
	}
	etapaFatal := "referencia.perimetro"
	defer func() {
		if etapaFatal != "" && t.Failed() {
			registrarCadeiaQA(etapaFatal, false)
		}
	}()
	exigirPerimetroQA(t, true)
	registrarCadeiaQA(etapaFatal, true)
	etapaFatal = ""
	if emitir == nil {
		registrarCadeiaQA("referencia.emissor", false)
		t.Fatal("adaptadores do ensaio DDL de primeiro pai não instalados")
	}
	syscall.CloseOnExec(3)
	saida := os.NewFile(3, "emissao-primeiro-pai")
	if saida == nil {
		registrarCadeiaQA("referencia.descritor", false)
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
	var st syscall.Stat_t
	if syscall.Fstat(3, &st) != nil || st.Mode != syscall.S_IFREG|0600 || st.Nlink != 0 || st.Uid != uint32(os.Geteuid()) || st.Size != 0 {
		_ = saida.Close()
		registrarCadeiaQA("referencia.descritor", false)
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
	registrarCadeiaQA("referencia.descritor", true)
	var b []byte
	var pronta bool
	// Registra a saída antes do provisionamento: as limpezas do emissor são
	// recolhidas em ordem inversa. A falha da limpeza não publica envelopes.
	t.Cleanup(func() {
		defer saida.Close()
		if !pronta || len(b) == 0 {
			return
		}
		registrarCadeiaQA("referencia.limpeza", !t.Failed())
		if !t.Failed() {
			n, err := saida.Write(b)
			ok := err == nil && n == len(b)
			registrarCadeiaQA("referencia.publicacao", ok)
			if !ok {
				t.Error(errReferenciaPrimeiroPaiQA)
			}
		}
	})
	p, err := lerQuadroPrimeiroPaiQA[pedidoReferenciaPrimeiroPaiQA](os.Stdin, limitePedidoPrimeiroPaiQA)
	registrarCadeiaQA("referencia.quadro", err == nil)
	if err != nil {
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
	confere := p.confere()
	registrarCadeiaQA("referencia.pedido", confere)
	if !confere {
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
	exigirAdocaoOcultaPrimeiroPaiQA(t, "referencia.adocao_oculta")
	ctx, cancelar := context.WithTimeout(t.Context(), 4*time.Minute)
	defer cancelar()
	etapaFatal = "referencia.ler_genealogia"
	g := lerGenealogiaPrimeiroPaiQA(t, ctx, ferramentasQA+"/primeiro-pai.git")
	etapaFatal = ""
	if p.Plano.Vinculo.Base != g.base.Revisao || p.Plano.Vinculo.Alvo != g.alvo.Revisao || !slices.Equal(p.Historico, g.historico) {
		registrarCadeiaQA("referencia.genealogia", false)
		t.Fatal("pedido não corresponde à genealogia da referência")
	}
	registrarCadeiaQA("referencia.genealogia", true)
	e, err := emitir(t, ctx, p, g)
	if err != nil {
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
	completa := emissaoCompletaPrimeiroPaiQA(e)
	registrarCadeiaQA("referencia.envelopes", completa)
	if !completa {
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
	if ctx.Err() != nil {
		registrarCadeiaQA("referencia.contexto_emissao", false)
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
	exigirAdocaoOcultaPrimeiroPaiQA(t, "referencia.adocao_oculta_final")
	b, err = json.Marshal(e)
	pronta = err == nil && len(b) <= limiteRespostaPrimeiroPaiQA
	registrarCadeiaQA("referencia.serializacao", pronta)
	if !pronta {
		t.Fatal(errReferenciaPrimeiroPaiQA)
	}
}

func exigirAdocaoOcultaPrimeiroPaiQA(t *testing.T, etapa string) {
	t.Helper()
	for _, nome := range []string{adocaoQA, socketAdocaoPrimeiroPaiQA, cofreAdocaoPrimeiroPaiQA} {
		if _, err := os.Lstat(nome); !errors.Is(err, os.ErrNotExist) {
			registrarCadeiaQA(etapa, false)
			t.Fatal("projeção da adoção visível na referência")
		}
	}
	registrarCadeiaQA(etapa, true)
}

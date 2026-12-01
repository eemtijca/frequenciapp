// Compõe os recursos descartáveis e o canal usado pela rodada Go de primeiro pai.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

const estadoRodadaPrimeiroPaiQA = "/rodada-qa"

// DiretorioCopiasRodadaPrimeiroPaiQA é a origem local vista pelo coordenador.
const DiretorioCopiasRodadaPrimeiroPaiQA = "/tmp/copias-rodada"

// Entradas públicas da fixture de teste. Não incluem as chaves da referência.
type EntradaRodadaPrimeiroPaiQA struct {
	Alvo, Ancora, RetratoOrigem  string
	Modelos                      implantacao.Configuracao
	Identidade                   implantacao.Identidade
	AppBase                      implantacao.App
	Evidencia                    implantacao.EvidenciaAtestada
	MigracoesBase, MigracoesAlvo lote.Inventario
	Historico                    []lote.Registro
	Plano                        migracaooperacional.Plano
	QualificacaoPolitica         autoridade.Politica
	ConfiguracaoPublica          ed25519.PublicKey
	Origem, Receptor             copia.Banco
	PinReceptor                  observador.SocketEsperado
}

type projecaoRodadaPrimeiroPaiQA struct {
	estado, autorizacao, entrada string
	receptor                     instanciaPrimeiroPaiQA
}

func (p projecaoRodadaPrimeiroPaiQA) projetar(t *testing.T, ctx context.Context, args []string, fds []*os.File) ([]string, []*os.File) {
	t.Helper()
	socket, err := p.receptor.Banco.Socket.Fixar(ctx, p.receptor.pid)
	exigirEtapaPrimeiroPaiQA(t, "fixação do socket do receptor", err)
	t.Cleanup(func() { _ = socket.Close() })
	// Só as ferramentas fixas e os sockets individuais são visíveis. Nem o
	// diretório do volume nem o armazenamento do Engine entram no ator.
	alias := p.entrada + "-socket"
	criarDirPrimeiroPaiQA(t, alias, uidAtorSocketQA, 0700)
	exigirEtapaPrimeiroPaiQA(t, "ponto do socket de recuperação", os.WriteFile(alias+"/"+nomeSocketQA, nil, 0400))
	args = append(args, "--ro-bind", alias, "/tmp/pg-receptor", "--ro-bind-fd", "5", pinoReceptorPrimeiroPaiQA(p.receptor).Caminho)
	args = p.projetarEstado(args)
	args = append(args, "--ro-bind", p.entrada, "/entrada-rodada", "--setenv", "FA_QA_RODADA_PRIMEIRO_PAI", "1", "--setenv", "TMPDIR", estadoRodadaPrimeiroPaiQA,
		"--perms", "0755", "--dir", "/usr/bin", "--symlink", "usr/bin", "/bin")
	for _, nome := range []string{"/usr/bin/gpg", "/usr/bin/gpg-agent", "/usr/bin/gpgconf", "/usr/bin/gpg-connect-agent",
		"/usr/lib/postgresql/17/bin/pg_dump", "/usr/lib/postgresql/17/bin/pg_restore"} {
		args = append(args, "--ro-bind", nome, nome)
	}
	return args, append(fds, socket)
}

func (p projecaoRodadaPrimeiroPaiQA) projetarEstado(args []string) []string {
	// O custodiante conserva acesso RO a estado/copias. No ator, somente o
	// bind sob /tmp é gravável, sem consumir espaço do tmpfs privado de /tmp.
	copias := p.estado + "/copias"
	return append(args, "--bind", p.estado, estadoRodadaPrimeiroPaiQA,
		"--bind", p.autorizacao, autorizarAdocaoPrimeiroPaiQA,
		"--ro-bind", p.estado+"/trava", estadoRodadaPrimeiroPaiQA+"/trava",
		"--ro-bind", copias, estadoRodadaPrimeiroPaiQA+"/copias",
		"--bind", copias, DiretorioCopiasRodadaPrimeiroPaiQA)
}

// ExecutarAtorRodadaPrimeiroPaiQA expõe o handoff ao teste externo que importa
// o coordenador. A confirmação não faz limpeza nem afirma quiescência do Engine.
func ExecutarAtorRodadaPrimeiroPaiQA(t *testing.T, executar func(EntradaRodadaPrimeiroPaiQA, migracaooperacional.Ensaio, func(ed25519.PublicKey) Configuracao,
	func(context.Context, MaterialCanalPrimeiroPaiQA) (Emissao, string, error), func(context.Context) (string, error))) {
	t.Helper()
	servirAtorAdocaoPrimeiroPaiQA(t, func(e migracaooperacional.Ensaio, a *executorAtorPrimeiroPaiQA) {
		if os.Getenv("FA_QA_RODADA_PRIMEIRO_PAI") != "1" || executar == nil {
			t.Fatal(errAtorPrimeiroPaiQA)
		}
		f, err := os.Open("/entrada-rodada")
		exigirEtapaPrimeiroPaiQA(t, "entrada da rodada", err)
		i, err := lerQuadroPrimeiroPaiQA[EntradaRodadaPrimeiroPaiQA](f, limitePedidoPrimeiroPaiQA)
		_ = f.Close()
		if err != nil || i.Origem.Socket != e.Destino.Socket || i.Origem.Nome != e.Destino.Banco || i.Origem.Usuario != e.Destino.Usuario ||
			i.PinReceptor.Caminho != "/tmp/pg-receptor/"+nomeSocketQA || i.PinReceptor.Conferir() != nil || !somenteLeituraAtorQA("/tmp/pg-receptor") ||
			i.Receptor.Socket != filepath.Dir(i.PinReceptor.Caminho) || i.Receptor.Cluster == i.Origem.Cluster || !hashValido.MatchString(i.RetratoOrigem) {
			t.Fatal(errAtorPrimeiroPaiQA)
		}
		a.marcar = RegistrarMarcoAtorRodadaQA
		executar(i, e, a.composeAditivo, a.pedirEmissao, a.relerReceptor)
	})
}

const testeAtorRodadaPrimeiroPaiQA = "TestAtorRodadaPrimeiroPaiFilho"

// EnsaiarRodadaPrimeiroPaiQA é chamado somente pelo binário de teste projetado.
func EnsaiarRodadaPrimeiroPaiQA(t *testing.T) {
	if os.Getenv("FA_QA_ENGINE") == "" {
		t.Skip("exige o lançador do runner hospedado")
	}
	retencao, err := admitirRodadaPrimeiroPaiQA()
	if err != nil {
		t.Fatal(err)
	}
	defer retencao.Close()
	ensaiarComRetencaoPrimeiroPaiQA(t, retencao)
}

func ensaiarComRetencaoPrimeiroPaiQA(t *testing.T, retencao *canalRetencaoCgroupQA) {
	exigirPerimetroQA(t, false)
	ctx, cancelar := context.WithTimeout(t.Context(), 9*time.Minute)
	defer cancelar()
	vigiarSocketPadraoQA(t)
	t.Setenv("TMPDIR", raizQA)
	g := lerGenealogiaPrimeiroPaiQA(t, ctx, ferramentasQA+"/primeiro-pai.git")
	engine := iniciarEngineEmQA(t, ctx, adocaoQA, engineAdocaoPrimeiroPaiQA)
	perimetro, err := fixarPerimetroPartidaPrimeiroPaiQA(ctx, engine.pin, engine.pid, engine.instancia.pidInit, engine.instancia.parar)
	exigirEtapaPrimeiroPaiQA(t, "perímetro dedicado da partida", err)
	defer perimetro.init.Close()
	pilha := engine.subirPrimeiroPai(t, ctx, g)
	receptor, _, _ := engine.subirBancoPrimeiroPai(t, ctx, g, pilha.imagens.Banco, true)
	if receptor.Banco.Cluster == pilha.banco.Banco.Cluster || receptor.Volume == pilha.banco.Volume || receptor.Banco.Socket == pilha.banco.Banco.Socket {
		t.Fatal("receptor compartilha a origem")
	}
	descarte, err := prepararDescarteEnginePrimeiroPaiQA(engine, pilha.banco, receptor, pilha.esperado.Engine.Redes[redeQA])
	exigirEtapaPrimeiroPaiQA(t, "pins físicos do armazenamento da adoção", err)
	defer descarte.raiz.Close()
	plano, err := implantacao.Preparar(pilha.cfg)
	exigirEtapaPrimeiroPaiQA(t, "plano selado", err)
	pin := pilha.banco.Banco.Socket
	pin.Caminho = socketAdocaoPrimeiroPaiQA
	origem, err := pilha.banco.origemCopia(pin)
	exigirEtapaPrimeiroPaiQA(t, "origem de cópia pinada", err)
	adotada := pilha.esperado
	adotada.Banco.Socket = pin
	destinoHost := receptorCopiaPrimeiroPaiQA(receptor, receptor.Banco.Socket)
	pinReceptor := pinoReceptorPrimeiroPaiQA(receptor)
	destinoAtor := receptorCopiaPrimeiroPaiQA(receptor, pinReceptor)
	retrato, err := medirMassaRecuperacaoPrimeiroPaiQA(ctx, pilha.banco.Banco, g.historico, clientePGQA)
	exigirEtapaPrimeiroPaiQA(t, "retrato anterior ao backup", err)
	observarReceptor := vincularLeitorRecuperacaoPrimeiroPaiQA(destinoHost, receptor.Banco, retrato, g.historico, clientePGQA)
	pubConfig, privConfig, err := ed25519.GenerateKey(nil)
	exigirEtapaPrimeiroPaiQA(t, "chaves públicas da rodada", err)
	pubQual, privQual, err := ed25519.GenerateKey(nil)
	exigirEtapaPrimeiroPaiQA(t, "chave de qualificação", err)
	entrada := entradaQA(adotada, retratoapp.Esperado{}, pilha.cfg, pilha.imagens)
	estado, cofre, autorizacao := adocaoQA+"/rodada", adocaoQA+"/custodia", adocaoQA+"/autorizacao-rodada"
	for _, dir := range []string{estado, cofre, autorizacao} {
		criarDirPrimeiroPaiQA(t, dir, uidAtorSocketQA, 0700)
	}
	alvo := shaQA([]byte("alvo descartável primeiro pai:" + adotada.Engine.Daemon))
	journal, trava := estado+"/journal", estado+"/trava"
	criarDirPrimeiroPaiQA(t, journal, uidAtorSocketQA, 0700)
	criarDirPrimeiroPaiQA(t, trava, uidAtorSocketQA, 0700)
	criarDirPrimeiroPaiQA(t, estado+"/copias", uidAtorSocketQA, 0700)
	ancora := sha256.Sum256([]byte("âncora:" + alvo))
	ancorab := ancora[:]
	gravarEstadoRodadaQA(t, journal+"/ancora-qualificacao", ancorab)
	arqTrava := trava + "/operacoes-" + alvo + ".lock"
	gravarEstadoRodadaQA(t, arqTrava, nil)
	raiz, err := os.OpenRoot(journal)
	exigirEtapaPrimeiroPaiQA(t, "journal físico", err)
	defer raiz.Close()
	travaFD, err := os.Open(arqTrava)
	exigirEtapaPrimeiroPaiQA(t, "trava física", err)
	defer travaFD.Close()
	journalInfo, err := raiz.Stat(".")
	exigirEtapaPrimeiroPaiQA(t, "identidade do journal", err)
	travaInfo, err := travaFD.Stat()
	exigirEtapaPrimeiroPaiQA(t, "identidade da trava", err)
	exigirEtapaPrimeiroPaiQA(t, "fixação externa da trava antes do ator", retencao.transmitir(ctx, 'T', syscall.UnixRights(int(travaFD.Fd()))))
	fonteTerminal := execucao.FonteTerminal{Alvo: alvo, AncoraSHA256: shaQA(ancorab),
		Journal: identidadeFisicaPrimeiroPaiQA(journalInfo), Trava: identidadeFisicaPrimeiroPaiQA(travaInfo)}
	partida := &partidaRetidaQA{trava: travaFD}
	defer partida.fechar()
	p := pedidoInventariosQA(t, plano, adotada, alvo, g.base, g.alvo)
	if p.Identidade.Banco != pilha.retrato.ImpressaoBanco {
		t.Fatal("pin de banco diverge da origem observada")
	}
	p.Evidencia = implantacao.EvidenciaAtestada{Vinculo: plano.Dados(), ImagemBaseID: adotada.Engine.ImagemAppID, ImagemAlvoID: adotada.Engine.ImagemCandidataID}
	v := plano.Dados()
	m := migracaooperacional.Plano{Vinculo: autoridade.Vinculo{AlvoOperacional: alvo, Base: v.Base, Alvo: v.Alvo, ImagemBaseID: p.Evidencia.ImagemBaseID, ImagemAlvo: pilha.imagens.Alvo.Identidade,
		ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo, PerfilSHA256: entrada.PerfilSHA256}, Aprovacao: g.aprovacaoPrimeiroPai(pilha.banco.Banco)}
	politica := autoridade.Politica{ChavePublica: pubQual, Epoca: entrada.Epoca, ValidadeMaxima: entrada.Validade}
	p.Qualificacao = implantacao.Qualificacao{Politica: politica, ImagemAlvo: m.Vinculo.ImagemAlvo, PerfilSHA256: m.Vinculo.PerfilSHA256}
	arqEntrada := adocaoQA + "/entrada-rodada"
	i := EntradaRodadaPrimeiroPaiQA{Alvo: alvo, Ancora: shaQA(ancorab), RetratoOrigem: retrato, Modelos: pilha.cfg, Identidade: p.Identidade, AppBase: p.AppBase, Evidencia: p.Evidencia,
		MigracoesBase: g.base, MigracoesAlvo: g.alvo, Historico: pilha.retrato.Historico, Plano: m, QualificacaoPolitica: politica, ConfiguracaoPublica: pubConfig, Origem: origem, Receptor: destinoAtor, PinReceptor: pinReceptor}
	exigirEtapaPrimeiroPaiQA(t, "insumos limitados da rodada", os.WriteFile(arqEntrada, jsonQA(t, i), 0400))
	exigirEtapaPrimeiroPaiQA(t, "projeção de leitura da entrada", os.Chmod(arqEntrada, 0444))
	exec := engine.executorQA(t)
	var efeitos supervisorPartidaPrimeiroPaiQA
	var manifesto string
	var vinculo vinculoFinalizacaoPrimeiroPaiQA
	var final finalizarAdocaoPrimeiroPaiQA
	marcar := func(m string) { t.Logf("supervisor: %s", m) }
	supervisor := supervisorPartidaPrimeiroPaiQA{engine: engine.pin, modelo: v.SHA256ModeloAlvo, conferirSocket: exec.ConferirSocket,
		marcar: marcar,
		recuperacao: func(ctx context.Context) (string, error) {
			if receptor.conferir(ctx) != nil {
				marcar("pin-receptor-recusado")
				return "", errObservacaoPrimeiroPaiQA
			}
			return observarReceptor(ctx, destinoHost, schemaPrimeiroPaiQA)
		},
		fixar: func(ctx context.Context, pid int32, intencao, recibo string) error {
			if efeitos.fixar == nil {
				return errAtorPrimeiroPaiQA
			}
			return efeitos.fixar(ctx, pid, intencao, recibo)
		},
		observar: func(ctx context.Context, f FaseAditiva) (RetratoAditivo, error) {
			if efeitos.observar == nil {
				marcar("observador-adocao-ausente")
				return RetratoAditivo{}, errAtorPrimeiroPaiQA
			}
			r, err := efeitos.observar(ctx, f)
			if err != nil || f != ObservarAppAlvo {
				return r, err
			}
			app := r.Estado.App.ID
			if vinculo.Operacao == "" || app == p.AppBase.ID || r.Estado.App.Revisao != v.Alvo ||
				r.Estado.Preservados["db"].ID != pilha.banco.id || r.Estado.Redes[redeQA] != descarte.rede {
				marcar("app-alvo-ou-identidades-divergentes")
				return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
			}
			if engine.conferirContainerCgroupQA(ctx, app, 0, "") != nil ||
				engine.conferirContainerCgroupQA(ctx, pilha.banco.id, pilha.banco.pid, pilha.banco.inicio) != nil ||
				engine.conferirContainerCgroupQA(ctx, receptor.id, receptor.pid, receptor.inicio) != nil {
				marcar("app-alvo-ou-bancos-fora-do-perimetro")
				return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
			}
			ids, err := descarte.ler(ctx, app)
			if err != nil || (vinculo.Inventario.valido() && vinculo.Inventario != ids) {
				marcar("inventario-app-alvo-nao-confirmado")
				return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
			}
			vinculo.Inventario = ids
			marcar("app-alvo-e-inventario-observados")
			return r, nil
		},
		conferirPartida: func(ctx context.Context, pid int32, intencao, recibo string) error {
			if efeitos.conferirPartida == nil {
				return errAtorPrimeiroPaiQA
			}
			if perimetro.conferir(ctx) != nil {
				return errAtorPrimeiroPaiQA
			}
			return efeitos.conferirPartida(ctx, pid, intencao, recibo)
		},
		partir: func(ctx context.Context) error {
			if efeitos.partir == nil || !partida.travada() {
				return errAtorPrimeiroPaiQA
			}
			return efeitos.partir(ctx)
		},
	}
	supervisor.emitir = func(ctx context.Context, pid int32, mater MaterialCanalPrimeiroPaiQA) (Emissao, error) {
		switch {
		case manifesto != "":
			marcar("emissao-repetida")
			return Emissao{}, errAtorPrimeiroPaiQA
		case !flockAtorQA(travaFD, pid):
			marcar("trava-ator-nao-confirmada-pre-emissao")
			return Emissao{}, errAtorPrimeiroPaiQA
		case receptor.conferir(ctx) != nil:
			marcar("pin-receptor-divergente-pre-emissao")
			return Emissao{}, errAtorPrimeiroPaiQA
		case pilha.banco.conferir(ctx) != nil:
			marcar("pin-origem-divergente-pre-emissao")
			return Emissao{}, errAtorPrimeiroPaiQA
		case !conferePlanoRodadaQA(m, mater.Plano):
			marcar("plano-adocao-divergente-pre-emissao")
			return Emissao{}, errAtorPrimeiroPaiQA
		}
		observado, err := supervisor.recuperacao(ctx)
		if err != nil || observado != retrato {
			marcar("releitura-recuperacao-nao-confirmada")
			return Emissao{}, errObservacaoPrimeiroPaiQA
		}
		marcar("releitura-recuperacao-confirmada")
		mat, err := conferirMaterialRodadaQA(ctx, raiz, i, cofre, mater)
		if err != nil {
			marcar("material-cifrado-nao-confirmado")
			return Emissao{}, err
		}
		marcar("material-cifrado-confirmado")
		// Nenhum segredo, socket, cifra, caminho gravável ou journal da adoção é projetado na referência.
		prova, sha, err := emitirEmReferenciaPrimeiroPaiQA(t, ctx, pedidoReferenciaPrimeiroPaiQA{Adocao: adotada, Historico: pilha.retrato.Historico, Plano: mater.Plano,
			Epoca: entrada.Epoca, Sequencia: entrada.Sequencia, Config: privConfig, Qualificar: privQual}, pilha.banco.Banco.Socket, pilha.banco.pid)
		if err != nil {
			marcar("emissao-da-referencia-nao-confirmada")
			return Emissao{}, errAtorPrimeiroPaiQA
		}
		if !flockAtorQA(travaFD, pid) {
			marcar("trava-ator-nao-confirmada-pos-emissao")
			return Emissao{}, errAtorPrimeiroPaiQA
		}
		observador, err := observadorAdocaoPrimeiroPaiQA(p, Configuracao{Chave: pubConfig, Prova: prova.Prova, Assinatura: prova.Assinatura}, adotada, pilha.banco.Banco.Socket, pilha.banco.pid)
		if err != nil {
			marcar("observador-adocao-nao-preparado")
			return Emissao{}, err
		}
		esperado, err := implantacao.CalcularExpectativaAditiva(p, i.Historico, mater.Plano, shaQA(prova.Prova))
		if err != nil {
			marcar("expectativa-aditiva-nao-confirmada")
			return Emissao{}, err
		}
		guarda := guardaPartidaAdocaoQA{journal: raiz, trava: travaFD, alvo: alvo, plano: esperado.Vinculo.PlanoSHA256, backup: mat.vinculo,
			consumo: execucao.ConsumoQualificacao{Epoca: entrada.Epoca, Sequencia: entrada.Sequencia, ManifestoSHA256: sha, AnteriorSHA256: i.Ancora}}
		vCustodia := custodiadigital.Vinculo{Alvo: alvo, ReciboSHA256: mater.Recibo, Manifesto: mat.manifesto}
		aplicar := func(ctx context.Context, v custodiadigital.Vinculo) error {
			// A guarda já conferiu a intenção e o flock. Entrega uma cópia
			// antes do ACK da fixação, portanto antes de autorizar o DDL.
			copia := partidaRetidaQA{trava: travaFD}
			if err := copia.fixar(pid); err != nil {
				marcar("copia-da-trava-nao-fixada")
				return err
			}
			defer copia.fechar()
			if err := retencao.transmitir(ctx, 'P', syscall.UnixRights(copia.descritor)); err != nil {
				marcar("retencao-da-trava-nao-confirmada")
				return err
			}
			if err := custodiaRodadaQA(ctx, estado, cofre, custodiaPedidoRodadaQA{Acao: "fixar", Vinculo: v}); err != nil {
				marcar("fixacao-custodia-nao-confirmada")
				return err
			}
			marcar("fixacao-custodia-confirmada")
			return nil
		}
		conferir := func(ctx context.Context, v custodiadigital.Vinculo) error {
			if !semMarcadorRodadaQA(autorizacao, raiz, v.IntencaoSHA256) {
				marcar("revogacao-da-autorizacao-ddl-nao-confirmada")
				return errAtorPrimeiroPaiQA
			}
			if custodiaRodadaQA(ctx, estado, cofre, custodiaPedidoRodadaQA{Acao: "conferir", Vinculo: v}) != nil {
				marcar("releitura-custodia-recusada")
				return errAtorPrimeiroPaiQA
			}
			d := migrador.Pedido{Base: g.base.Revisao, Alvo: g.alvo.Revisao, Arquivos: g.arquivos, Aprovacao: mater.Plano.Aprovacao}
			estado, err := operarSQLPrimeiroPaiQA(t, ctx, pilha.banco, d, "")
			if err != nil || estado != migrador.JaAplicado {
				marcar("ddl-adocao-nao-confirmado-por-leitura-independente")
				return errObservacaoPrimeiroPaiQA
			}
			_, err = engine.medirLinhaPrimeiroPai(ctx, pilha.banco)
			if err != nil {
				marcar("testemunha-pos-ddl-divergente")
				return err
			}
			marcar("ddl-adocao-e-testemunha-confirmados")
			return err
		}
		registrar := func(op, digest string) { vinculo.Operacao, vinculo.IntencaoSHA256 = op, digest }
		efeitos = supervisorAdocaoPrimeiroPaiQA(exec, plano, guarda, vCustodia, partida, registrar, aplicar, conferir, observador)
		final = finalizacaoPartidaPrimeiroPaiQA{
			partida: partida, perimetro: perimetro, plano: esperado.Vinculo.PlanoSHA256,
			marcar: marcar,
			admitirTerminal: func(ctx context.Context) error {
				return retencao.transmitir(ctx, 'C', nil)
			},
			vinculo: func(context.Context) (vinculoFinalizacaoPrimeiroPaiQA, error) { return vinculo, nil },
			inventario: func(ctx context.Context) (inventarioPartidaPrimeiroPaiQA, error) {
				return descarte.ler(ctx, vinculo.Inventario.App)
			},
			terminal: func(ctx context.Context, op, digest string) (custodiadigital.ReciboTerminal, error) {
				var r custodiadigital.ReciboTerminal
				fd, _, errno := syscall.Syscall(syscall.SYS_FCNTL, uintptr(partida.descritor), syscall.F_DUPFD_CLOEXEC, 0)
				if errno != 0 {
					return r, errno
				}
				trava := os.NewFile(fd, "descrição retida para o custodiante")
				defer trava.Close()
				err := executarCustodiaRodadaQA(ctx, estado, cofre, custodiaPedidoRodadaQA{
					Acao: "terminal", Vinculo: vCustodia, Fonte: fonteTerminal, Operacao: op, Plano: esperado.Vinculo.PlanoSHA256, Intencao: digest,
				}, &r, trava)
				return r, err
			},
			descartar: descarte.descartar, residuos: descarte.residuos,
		}.finalizador()
		if efeitos.partir == nil {
			marcar("supervisor-adocao-nao-preparado")
			return Emissao{}, errAtorPrimeiroPaiQA
		}
		manifesto = sha
		return prova, nil
	}
	pai, filho, err := parAtorPrimeiroPaiQA()
	exigirEtapaPrimeiroPaiQA(t, "canal privado do ator", err)
	defer pai.Close()
	defer filho.Close()
	cmd, fechar := comandoAtorAdocaoQA(t, ctx, adotada, pilha.banco.Banco.Socket, pilha.banco.pid, cofre, plano, filho, &projecaoRodadaPrimeiroPaiQA{estado, autorizacao, arqEntrada, receptor})
	defer fechar()
	exigirEtapaPrimeiroPaiQA(t, "inventário físico antes do ator", descarte.selarRaiz())
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = canalSaidaAtorRodadaQA(&out, os.Stderr)
	exigirEtapaPrimeiroPaiQA(t, "partida do ator", cmd.Start())
	marcar("processo-ator-iniciado")
	_ = filho.Close()
	fim := make(chan error, 1)
	go func() {
		err := errAtorPrimeiroPaiQA
		defer func() {
			if err != nil {
				cancelar()
			}
			fim <- err
		}()
		err = supervisor.servir(ctx, pai)
	}()
	err = cmd.Wait()
	if err != nil {
		cancelar()
	}
	errBroker := <-fim
	if err := concluirRodadaPrimeiroPaiQA(ctx, final, vinculo.IntencaoSHA256, manifesto, out.Bytes(), err, errBroker); err != nil {
		t.Fatal(err)
	}
	t.Log("partida observada, instância recolhida, terminal confirmado e armazenamento descartado sem resíduo")
}

func concluirRodadaPrimeiroPaiQA(ctx context.Context, final finalizarAdocaoPrimeiroPaiQA, intencao, manifesto string, saida []byte, ator, broker error) error {
	esperaOK, manifestoPresente := ator == nil, manifesto != ""
	marcadorPass := bytes.Contains(saida, []byte("--- PASS: "+testeAtorRodadaPrimeiroPaiQA+" ("))
	if !manifestoPresente || !marcadorPass {
		ator = errAtorPrimeiroPaiQA
	}
	if err := final.recolher(ctx, intencao, ator, broker); err != nil {
		return fmt.Errorf("rodada recusada ou efeito incerto; sem reaplicação ou limpeza alternativa: espera_ator_ok=%t broker_ok=%t manifesto_presente=%t marcador_pass=%t %w",
			esperaOK, broker == nil, manifestoPresente, marcadorPass, err)
	}
	return nil
}

func gravarEstadoRodadaQA(t *testing.T, p string, b []byte) {
	t.Helper()
	exigirEtapaPrimeiroPaiQA(t, "registro inicial", os.WriteFile(p, b, 0600))
	exigirEtapaPrimeiroPaiQA(t, "proprietário do registro inicial", os.Chown(p, uidAtorSocketQA, uidAtorSocketQA))
}

func conferePlanoRodadaQA(esperado, recebido migracaooperacional.Plano) bool {
	if !hashValido.MatchString(recebido.Aprovacao.BackupSHA256) || !hashValido.MatchString(recebido.AmbienteSHA256) || !hashValido.MatchString(recebido.CustodiaSHA256) || !hashValido.MatchString(recebido.TestemunhoSHA256) {
		return false
	}
	esperado.Aprovacao.BackupSHA256, esperado.AmbienteSHA256, esperado.CustodiaSHA256, esperado.TestemunhoSHA256 = recebido.Aprovacao.BackupSHA256, recebido.AmbienteSHA256, recebido.CustodiaSHA256, recebido.TestemunhoSHA256
	return reflect.DeepEqual(esperado, recebido)
}

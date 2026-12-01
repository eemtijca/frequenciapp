// Exercita o canal do ator com sockets, journal e flock reais, sem iniciar serviços.
package runtimecompose

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

type partidaComCanalQA struct {
	*executorAtorPrimeiroPaiQA
	antes     func(context.Context) error
	confirmar func()
}

func (a partidaComCanalQA) ExecutarCompose(ctx context.Context, pin observador.SocketEsperado, p implantacao.Partida) error {
	if err := a.antes(ctx); err != nil {
		return err
	}
	if err := a.executorAtorPrimeiroPaiQA.ExecutarCompose(ctx, pin, p); err != nil {
		return err
	}
	a.confirmar()
	return nil
}

func TestDDLPrimeiroPaiCanalRecebePartidaReal(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Skip("canal de teste exige UID e GID 1000")
	}
	// O runtime e o motor são os reais. O aplicativo e a autoridade de
	// custódia são sintéticos; este controle não executa um lote SQL.
	e := prepararEnsaio(t)
	// O runtime só recebe o nome do supervisor, que não existe na visão do
	// ator. A fixture usa outro nome para a verificação física do broker.
	fisico := e.prova.Base.Engine.Socket
	pin := fisico
	pin.Caminho = filepath.Join(t.TempDir(), "engine-ausente.sock")
	e.prova.Base.Engine.Socket = pin
	if pin.Conferir() == nil {
		t.Fatal("o socket do Engine não pode existir no lado do ator")
	}
	plano := e.p.Plano.Dados().SHA256ModeloAlvo
	sha := id("a")
	ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelar()
	pai, filho, err := parAtorPrimeiroPaiQA()
	if err != nil {
		t.Fatal(err)
	}
	c, err := abrirCanalAtorQA(filho)
	_ = filho.Close()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	lock, err := os.Open(e.trava)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	var solicitou string
	efeitos := make(chan struct{}, 1)
	s := supervisorPartidaPrimeiroPaiQA{engine: pin, modelo: plano,
		conferirSocket: func(_ context.Context, s observador.SocketEsperado) error {
			if s != pin {
				return errAtorPrimeiroPaiQA
			}
			return fisico.Conferir()
		},
		observar: func(ctx context.Context, fase FaseAditiva) (RetratoAditivo, error) {
			expectativa, modelo := e.prova.Base, e.prova.Evidencia.SHA256ModeloBase
			if fase == ObservarAppAlvo {
				expectativa, modelo = e.prova.faseAlvo(), plano
			}
			r, err := observarFase(ctx, e.observar(t, nil), expectativa, e.prova.ImpressaoBanco, modelo)
			return RetratoAditivo{Fase: fase, ProvaSHA256: sha, Estado: r}, err
		},
		fixar: func(_ context.Context, pid int32, intencao, recibo string) error {
			if !flockAtorQA(lock, pid) || recibo != id("c") {
				return errAtorPrimeiroPaiQA
			}
			r, err := execucao.InspecionarRetrato(e.journal, e.cfgMotor.Alvo, e.cfgMotor.AncoraQualificacaoSHA256)
			if err != nil || r.Pendente == "" {
				return errAtorPrimeiroPaiQA
			}
			b, err := os.ReadFile(filepath.Join(e.journal, r.Pendente, "intencao.json"))
			if err != nil || shaQA(b) != intencao {
				return errAtorPrimeiroPaiQA
			}
			solicitou = intencao
			return nil
		},
		conferirPartida: func(_ context.Context, pid int32, intencao, _ string) error {
			if intencao != solicitou || !flockAtorQA(lock, pid) {
				return errAtorPrimeiroPaiQA
			}
			return nil
		},
		partir: func(context.Context) error { efeitos <- struct{}{}; return nil },
	}
	fim := make(chan error, 1)
	go func() { fim <- s.servir(ctx, pai) }()
	a := &executorAtorPrimeiroPaiQA{canal: c, engine: pin, manifesto: plano}
	cfg := a.composeAditivo(e.c.Chave)
	executor := partidaComCanalQA{a, func(ctx context.Context) error {
		e.exigirConsumoAntesDoCompose(t, 2, 7)
		r, err := execucao.InspecionarRetrato(e.journal, e.cfgMotor.Alvo, e.cfgMotor.AncoraQualificacaoSHA256)
		if err != nil || r.Pendente == "" {
			return errAtorPrimeiroPaiQA
		}
		b, err := os.ReadFile(filepath.Join(e.journal, r.Pendente, "intencao.json"))
		if err != nil {
			return err
		}
		return a.solicitar(ctx, custodiadigital.Vinculo{IntencaoSHA256: shaQA(b), ReciboSHA256: id("c")})
	}, func() {
		select {
		case <-efeitos:
			e.partidas++
		default:
			t.Fatal("resposta de sucesso sem efeito sintético")
		}
	}}
	// O motor de troca fornece a Partida real. O adaptador abaixo seleciona
	// exatamente o transporte usado no runtime composto, sem aplicar DDL.
	rt := &runtime{prova: e.prova, executor: executor, observarAditiva: cfg.ObservadorAditivo, provaAditivaSHA256: sha}
	e.p.Evidencia = e.prova.Evidencia
	r := implantacao.Implantar(ctx, e.p, rt, e.motor)
	_ = c.Close()
	if err := <-fim; err != nil || r.Estado != implantacao.Confirmado || e.partidas != 1 || e.observacoes != 2 {
		t.Fatalf("partida real não passou pelo canal: %v, %v", r, err)
	}
	e.exigirJournal(t, 1, true)
}

func TestDDLPrimeiroPaiPinDoAtor(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA {
		t.Skip("sonda exige UID 1000")
	}
	var a retratoapp.Esperado
	a.Engine.VolumeBanco.Origem = t.TempDir()
	dir := filepath.Join(a.Engine.VolumeBanco.Origem, "socket")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	p, l := abrirSocketPrivado(t, filepath.Join(dir, nomeSocketQA))
	defer l.Close()
	a.Banco.Socket = p
	a.Banco.Socket.Caminho = socketAdocaoPrimeiroPaiQA
	pid := int32(os.Getpid())
	f, err := projetarPinPGAdoQA(t.Context(), a, p, pid)
	if err != nil {
		t.Fatal("pin e alias corretos não fixaram o peer")
	}
	defer f.Close()
	for _, caso := range []struct {
		nome   string
		editar func(*retratoapp.Esperado, *observador.SocketEsperado, *int32)
	}{
		{"nome físico no lugar do alias", func(a *retratoapp.Esperado, p *observador.SocketEsperado, _ *int32) {
			a.Banco.Socket.Caminho = p.Caminho
		}},
		{"inode incorreto", func(a *retratoapp.Esperado, _ *observador.SocketEsperado, _ *int32) { a.Banco.Socket.Inode++ }},
		{"peer incorreto", func(_ *retratoapp.Esperado, _ *observador.SocketEsperado, p *int32) { *p++ }},
		{"volume incorreto", func(a *retratoapp.Esperado, _ *observador.SocketEsperado, _ *int32) {
			a.Engine.VolumeBanco.Origem += "-outro"
		}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			a, p, pid := a, p, pid
			caso.editar(&a, &p, &pid)
			if f, err := projetarPinPGAdoQA(t.Context(), a, p, pid); err == nil {
				f.Close()
				t.Fatal("pin divergente aceito")
			}
		})
	}
	if err := os.Rename(p.Caminho, p.Caminho+".anterior"); err != nil {
		t.Fatal(err)
	}
	_, outro := abrirSocketPrivado(t, p.Caminho)
	defer outro.Close()
	var st syscall.Stat_t
	if syscall.Fstat(int(f.Fd()), &st) != nil || uint64(st.Dev) != p.Dispositivo || st.Ino != p.Inode {
		t.Fatal("descritor não conservou o inode original")
	}
	if fd, err := projetarPinPGAdoQA(t.Context(), a, p, pid); err == nil {
		fd.Close()
		t.Fatal("substituto aceito")
	}
}

func TestDDLPrimeiroPaiPartidaDoAtor(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Skip("canal de teste exige UID e GID 1000")
	}
	for _, caso := range []struct {
		nome     string
		erro     bool
		partidas int
	}{
		{"uma partida", false, 1}, {"fecha após fixação sem partir", true, 0}, {"partida duplicada", true, 1}, {"sem fixação", true, 0}, {"modelo diferente", true, 0},
		{"perde a trava", true, 0}, {"consumo divergente", true, 0}, {"cofre revogado", true, 0}, {"engine diferente", true, 0},
		{"sem intenção", true, 0}, {"falha após envio", true, 1}, {"campo fora do protocolo", true, 0},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			ctx, cancelar := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancelar()
			g, digest := guardaSinteticaAtorQA(t, caso.nome != "sem intenção")
			if !flockAtorQA(g.trava, int32(os.Getpid())) {
				t.Fatal("o kernel não atribuiu o flock da fixture ao processo")
			}
			pin, engine := abrirSocketPrivado(t, filepath.Join(t.TempDir(), "engine.sock"))
			defer engine.Close()
			modelo := id("b")
			var partidas int
			var custodianteFixou bool
			broker := supervisorPartidaPrimeiroPaiQA{engine: pin, modelo: modelo,
				conferirSocket: func(ctx context.Context, p observador.SocketEsperado) error {
					f, err := p.Fixar(ctx, int32(os.Getpid()))
					if err != nil {
						return err
					}
					return f.Close()
				},
				fixar: func(_ context.Context, pid int32, intencao, recibo string) error {
					if err := g.conferir(pid, intencao, recibo); err != nil {
						return err
					}
					custodianteFixou = true
					return nil
				},
				conferirPartida: func(_ context.Context, pid int32, intencao, recibo string) error {
					if !custodianteFixou || caso.nome == "cofre revogado" {
						return errAtorPrimeiroPaiQA
					}
					if caso.nome == "consumo divergente" {
						g.consumo.Sequencia++
					}
					return g.conferir(pid, intencao, recibo)
				},
				partir: func(context.Context) error {
					partidas++
					if caso.nome == "falha após envio" {
						return errAtorPrimeiroPaiQA
					}
					return nil
				},
			}
			pai, filho, err := parAtorPrimeiroPaiQA()
			if err != nil {
				t.Fatal(err)
			}
			c, err := abrirCanalAtorQA(filho)
			_ = filho.Close()
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			fim := make(chan error, 1)
			go func() { fim <- broker.servir(ctx, pai) }()
			a := &executorAtorPrimeiroPaiQA{canal: c, engine: pin, manifesto: modelo}
			if err := a.ConferirSocket(ctx, pin); err != nil {
				t.Fatal("conferência inicial não confirmada:", err)
			}
			q := quadroAtorPrimeiroPaiQA{Acao: "partir", Engine: pin, IntencaoSHA256: digest, ModeloSHA256: modelo}
			if caso.nome == "sem fixação" {
				err = a.enviar(ctx, q)
			} else {
				err = a.solicitar(ctx, custodiadigital.Vinculo{IntencaoSHA256: digest, ReciboSHA256: g.backup.ReciboSHA256})
				if err == nil {
					// O adaptador legítimo não envia uma Partida de valor zero.
					if err := a.ExecutarCompose(ctx, pin, implantacao.Partida{}); err == nil {
						t.Fatal("valor zero aceito")
					}
					switch caso.nome {
					case "modelo diferente":
						q.ModeloSHA256 = id("a")
					case "engine diferente":
						q.Engine.Inode++
					case "perde a trava":
						if err := syscall.Flock(int(g.trava.Fd()), syscall.LOCK_UN); err != nil {
							t.Fatal(err)
						}
					}
					if caso.nome == "fecha após fixação sem partir" {
						_ = c.Close()
						if err := <-fim; err == nil || partidas != 0 {
							t.Fatal("EOF sem partida confirmou a rodada")
						}
						return
					} else if caso.nome == "campo fora do protocolo" {
						_, _ = c.Write([]byte(`{"Acao":"partir","Argv":["marcador"]}`))
						_, err = c.Read(make([]byte, 1))
					} else {
						err = a.enviar(ctx, q)
					}
					if err == nil && caso.nome == "partida duplicada" {
						err = a.enviar(ctx, q)
					}
				}
			}
			_ = c.Close()
			s := <-fim
			if (err != nil) != caso.erro || (s != nil) != caso.erro || partidas != caso.partidas || ctx.Err() != nil {
				t.Fatalf("ator=%v supervisor=%v partidas=%d contexto=%v", err, s, partidas, ctx.Err())
			}
		})
	}
}

func TestDDLPrimeiroPaiCredencialDoCanal(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("controle exige o UID do supervisor")
	}
	pai, filho, err := parAtorPrimeiroPaiQA()
	if err != nil {
		t.Fatal(err)
	}
	defer pai.Close()
	defer filho.Close()
	if _, err := filho.Write([]byte(`{}`)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := receberAtorQA(pai, uidAtorSocketQA); !errors.Is(err, errAtorPrimeiroPaiQA) {
		t.Fatal("mensagem de UID 0 admitida")
	}
}

func guardaSinteticaAtorQA(t *testing.T, escrever bool) (guardaPartidaAdocaoQA, string) {
	t.Helper()
	pasta := t.TempDir()
	trava, err := os.OpenFile(filepath.Join(pasta, "trava"), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = trava.Close() })
	if err := syscall.Flock(int(trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	journal := filepath.Join(pasta, "journal")
	if err := os.Mkdir(journal, 0700); err != nil {
		t.Fatal(err)
	}
	r, err := os.OpenRoot(journal)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.Close() })
	g := guardaPartidaAdocaoQA{journal: r, trava: trava, alvo: id("1"), plano: id("2"),
		consumo: execucao.ConsumoQualificacao{Epoca: 3, Sequencia: 4, ManifestoSHA256: id("5"), AnteriorSHA256: id("6")},
		backup:  recuperacao.Vinculo{Base: "frequenciapp-20261130T000000Z-aaaaaaaa", ReciboSHA256: id("7"), DumpSHA256: id("8"), TestemunhoSHA256: id("9")}}
	const operacao = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
	b, err := json.Marshal(map[string]any{"versao": 1, "operacao": operacao, "alvo": g.alvo,
		"pedido": execucao.Pedido{Acao: execucao.AtualizarComMigracao, PlanoSHA256: g.plano}, "qualificacao": g.consumo, "backup": g.backup})
	if err != nil {
		t.Fatal(err)
	}
	if escrever {
		if err := r.Mkdir(operacao, 0700); err != nil {
			t.Fatal(err)
		}
		if err := r.WriteFile(operacao+"/intencao.json", b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	return g, shaQA(b)
}

// O lançador offline usa um cofre tmpfs somente leitura e um tmpfs gravável
// de controle. Não tenta trocar UIDs dentro de uma userns aninhada.
func TestDDLPrimeiroPaiCofreProjetado(t *testing.T) {
	if os.Getenv("FA_QA_COFRE_OFFLINE") != "1" {
		t.Skip("exige projeções controladas pelo lançador offline")
	}
	if !perimetroAtorSocketQA(os.Getenv("FA_DDL_QA_REDE_HOST")) || !somenteLeituraAtorQA(cofreAdocaoPrimeiroPaiQA) || somenteLeituraAtorQA("/tmp/cofre-gravavel") {
		t.Fatal("cofre ou controle gravável não isolado")
	}
	l, err := custodiadigital.AbrirLeitura(cofreAdocaoPrimeiroPaiQA)
	if err != nil {
		t.Fatal("leitor de custódia recusou a montagem RO")
	}
	defer l.Close()
	if outro, err := custodiadigital.AbrirLeitura("/tmp/cofre-gravavel"); err == nil {
		outro.Close()
		t.Fatal("leitor aceitou a projeção gravável")
	}
	if err := os.WriteFile(cofreAdocaoPrimeiroPaiQA+"/sonda-inerte", nil, 0600); !errors.Is(err, syscall.EROFS) {
		t.Fatal("cofre permitiu gravação ou recusou fora do mount RO")
	}
}

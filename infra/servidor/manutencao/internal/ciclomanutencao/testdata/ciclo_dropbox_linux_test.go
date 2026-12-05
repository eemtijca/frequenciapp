// Verifica os efeitos anteriores à partida com PostgreSQL 17 e Dropbox TLS descartáveis.
package espelho_test

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/atualizacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

func TestDropboxCicloElegivelPostgres17(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_DROPBOX_QA") != "1" {
		t.Skip("Ensaio opt-in no sandbox PostgreSQL.")
	}
	conferirSandbox(t)
	q := prepararPostgres(t)
	q.sql("CREATE TABLE public._prisma_migrations (migration_name text PRIMARY KEY, checksum text NOT NULL); INSERT INTO public._prisma_migrations VALUES ('" + migracaoCiclo + "', '" + hash([]byte(sqlCiclo)) + "')")
	ancora := sha256.Sum256([]byte("âncora do ciclo descartável"))
	q.a.AncoraQualificacaoSHA256 = hash(ancora[:])
	precisa(t, os.WriteFile(filepath.Join(q.a.RaizJournal, "ancora-qualificacao"), ancora[:], 0600))
	selecao := q.dir("selecao")
	pSel := filepath.Join(selecao, "trava")
	precisa(t, os.WriteFile(pSel, nil, 0600))
	pOp := filepath.Join(q.a.RaizTrava, "operacoes-"+q.a.Alvo+".lock")
	travaAntes, err := os.Stat(pOp)
	precisa(t, err)
	pub, chave, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	s, err := geracoes.Abrir(selecao, geracoes.Politica{Alvo: alvoSelecao, Contrato: 1, Chave: pub},
		func(_ context.Context, _, m *geracoes.Manifesto, b io.Reader) error {
			dados, err := io.ReadAll(b)
			if err != nil || hash(dados) != m.SHA256 {
				return geracoes.ErrProva
			}
			return nil
		})
	precisa(t, err)
	defer func() { precisa(t, s.Fechar()) }()
	var anterior map[string]string
	var conjuntos []copia.Conjunto
	for i := range 3 {
		bin := []byte(fmt.Sprintf("geração sintética do ensaio %d", i+1))
		m := geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: alvoSelecao, Contrato: 1, Versao: uint64(i + 1), SHA256: hash(bin)}
		dados, err := json.Marshal(m)
		precisa(t, err)
		pacote := geracoes.Pacote{Manifesto: dados, Assinatura: ed25519.Sign(chave, dados), Binario: bin}
		if i == 0 {
			precisa(t, s.Inicializar(t.Context(), pacote))
		} else {
			precisa(t, s.Promover(t.Context(), pacote))
		}
		q.sql(fmt.Sprintf("UPDATE public.medidas SET valor = 'testemunha-%d'", i+1))
		const consulta = "SELECT valor FROM public.medidas"
		retrato := q.sql(consulta)
		receptor := prepararReceptor(t, q, i)
		synctest.Test(t, func(t *testing.T) {
			// Cada rodada avança o relógio da agenda antes de abrir seus sockets.
			time.Sleep(time.Duration(i*24+12) * time.Hour)
			d, adotada, _, _, _ := espelho.CenarioTLS(t)
			p, guarda := pedidoCiclo(t, q, receptor, d, adotada)
			conf := func(_ context.Context, v ciclomanutencao.VinculoElegivel) error {
				conferirFlocks(t, pSel, pOp)
				if v.Geracao != m || v.Modo != rotina.Agendado || v.Recuperacao != p.Recuperacao ||
					v.Troca.Base != p.Atualizacao.Modelos.Base || v.Troca.Alvo != p.Atualizacao.Modelos.Alvo || v.BancoSHA256 != p.Atualizacao.Troca.Identidade.Banco {
					return rotina.ErrAutoridade
				}
				if v.Etapa == ciclomanutencao.VerificarBackup {
					if v.ReciboSHA256 == "" && v.CatalogoSHA256 == "" && v.Recuperada == (execucao.Evidencia{}) {
						return nil
					}
					return rotina.ErrAutoridade
				}
				c := copia.Conjunto{Base: v.BaseCopia, ReciboSHA256: v.ReciboSHA256}
				a := p.Recuperacao.Origem
				copiador := copia.Motor{BinarioGPG: a.BinarioGPG, ChaveiroGPG: a.ChaveiroGPG, DiretorioPostgres: a.DiretorioPostgres}
				manifesto, err := copiador.ConferirManifesto(a.Banco, a.Schema, a.DiretorioCopia, c, a.DestinatarioGPG, a.Dropbox.Destino())
				if err != nil || (rotina.CatalogoDropbox{Conjunto: c, Manifesto: manifesto}).SHA256(a) != v.CatalogoSHA256 ||
					!conferirDesfecho(t, q.snapshot(), execucao.BackupBanco, v.CatalogoSHA256, "") {
					return rotina.ErrAutoridade
				}
				if v.Etapa == ciclomanutencao.VerificarAtualizacao && !conferirDesfecho(t, q.snapshot(), execucao.Restaurar, v.Recuperada.ProvaSHA256, v.Recuperada.IntencaoSHA256) {
					return rotina.ErrAutoridade
				}
				return nil
			}
			observacoes := 0
			autoridade := ciclomanutencao.AutoridadeElegivel{Conferir: conf, ObservarRecuperacao: func(_ context.Context, b copia.Banco, schema string) (string, error) {
				conferirFlocks(t, pSel, pOp)
				observacoes++
				const historico = "SELECT migration_name || ':' || checksum FROM public._prisma_migrations"
				if b != receptor || schema != "public" || consultarReceptor(q, b, consulta) != retrato || q.sql(consulta) != retrato ||
					consultarReceptor(q, b, historico) != migracaoCiclo+":"+hash([]byte(sqlCiclo)) || i == 2 {
					return "", errors.New("retratos da recuperação divergentes")
				}
				return hash([]byte(retrato)), nil
			}}
			semChave := p
			semChave.Compose.Chave = nil
			antes := q.snapshot()
			semEfeito, err := ciclomanutencao.ExecutarElegivel(t.Context(), s, semChave, autoridade)
			if !errors.Is(err, rotina.ErrAutoridade) || semEfeito.Backup.Conjunto.Base != "" || observacoes != 0 || guarda.conferencias != 0 {
				t.Fatal("A falta da chave do Compose não bloqueou o ciclo antes do backup.")
			}
			comparar(t, antes, q.snapshot())
			r, err := ciclomanutencao.ExecutarElegivel(t.Context(), s, p, autoridade)
			if r.Geracao != m || r.Backup.CatalogoDropbox == nil || r.Backup.Conjunto.Base == "" || observacoes != 1 {
				t.Fatalf("Backup e restauração não chegaram à conferência real: fase %s, erro %v", r.Atualizacao.Motivo, err)
			}
			if i < 2 {
				precisa(t, err)
				if r.Recuperacao.Desfecho != execucao.Aplicado || guarda.conferencias != 1 || r.Atualizacao.Motivo != "base_divergente" {
					t.Fatalf("A troca não chegou à recusa deliberada do transporte: %v, guardas %d", r.Atualizacao, guarda.conferencias)
				}
				antes := q.snapshot()
				duplicado, err := ciclomanutencao.ExecutarElegivel(t.Context(), s, p, autoridade)
				if err != nil || duplicado.Backup.Decisao != agenda.Encerrada || duplicado.Recuperacao != (execucao.Evidencia{}) || guarda.conferencias != 1 {
					t.Fatal("O segundo disparo no dia mudou o ciclo.")
				}
				comparar(t, antes, q.snapshot())
			} else {
				if !errors.Is(err, execucao.ErrIncerta) || r.Recuperacao != (execucao.Evidencia{}) || guarda.conferencias != 0 || r.Atualizacao != (implantacao.Resultado{}) {
					t.Fatal("A divergência de restauração não impediu a troca.")
				}
				antes := q.snapshot()
				_, err := ciclomanutencao.ExecutarElegivel(t.Context(), s, p, autoridade)
				if !errors.Is(err, execucao.ErrPendente) || observacoes != 1 || guarda.conferencias != 0 {
					t.Fatal("O relançamento não preservou a intenção pendente.")
				}
				comparar(t, antes, q.snapshot())
			}
			j, err := execucao.InspecionarRetrato(q.a.RaizJournal, q.a.Alvo, q.a.AncoraQualificacaoSHA256)
			precisa(t, err)
			fechadas := 2 * (i + 1)
			if i == 2 {
				fechadas--
			}
			if j.Encerradas != fechadas || (j.Pendente != "") != (i == 2) {
				t.Fatalf("Journal inesperado: %+v", j)
			}
			atual := q.snapshot()
			for p, b := range anterior {
				if atual[p] != b {
					t.Fatal("O ciclo reescreveu um registro anterior.")
				}
			}
			anterior = atual
			for _, c := range conjuntos {
				if c.Base == r.Backup.Conjunto.Base || c.ReciboSHA256 == r.Backup.Conjunto.ReciboSHA256 {
					t.Fatal("Um ciclo reutilizou a cópia anterior.")
				}
			}
			conjuntos = append(conjuntos, r.Backup.Conjunto)
		})
		trava, err := os.Stat(pOp)
		precisa(t, err)
		if !os.SameFile(travaAntes, trava) {
			t.Fatal("A trava física mudou.")
		}
	}
}

func TestDropboxCicloElegivelFechamentoDaJanela(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_DROPBOX_QA") != "1" {
		t.Skip("Ensaio opt-in no sandbox PostgreSQL.")
	}
	conferirSandbox(t)
	for _, caso := range []string{"antes_do_backup_manual", "antes_do_dump_manual", "antes_do_dump_agendado", "durante_o_backup", "na_admissão_da_recuperação", "antes_do_download", "depois_do_download"} {
		t.Run(caso, func(t *testing.T) {
			q := prepararPostgres(t)
			ancora := sha256.Sum256([]byte("âncora do ensaio de janela"))
			q.a.AncoraQualificacaoSHA256 = hash(ancora[:])
			precisa(t, os.WriteFile(filepath.Join(q.a.RaizJournal, "ancora-qualificacao"), ancora[:], 0600))
			selecao := q.dir("selecao")
			pSel := filepath.Join(selecao, "trava")
			precisa(t, os.WriteFile(pSel, nil, 0600))
			pOp := filepath.Join(q.a.RaizTrava, "operacoes-"+q.a.Alvo+".lock")
			pub, chave, err := ed25519.GenerateKey(nil)
			precisa(t, err)
			s, err := geracoes.Abrir(selecao, geracoes.Politica{Alvo: alvoSelecao, Contrato: 1, Chave: pub},
				func(context.Context, *geracoes.Manifesto, *geracoes.Manifesto, io.Reader) error { return nil })
			precisa(t, err)
			t.Cleanup(func() { precisa(t, s.Fechar()) })
			b := []byte("geração sintética para ensaio de janela")
			m := geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: alvoSelecao, Contrato: 1, Versao: 1, SHA256: hash(b)}
			manifesto, err := json.Marshal(m)
			precisa(t, err)
			precisa(t, s.Inicializar(t.Context(), geracoes.Pacote{Manifesto: manifesto, Assinatura: ed25519.Sign(chave, manifesto), Binario: b}))
			receptor := prepararReceptor(t, q, 0)
			// O Accept real não pode impedir o avanço do relógio dentro da bolha.
			d, adotada, _, _, contarChamadas := espelho.CenarioTLS(t)
			inicio := time.Now().Truncate(time.Minute).Add(time.Minute)
			fortaleza, err := time.LoadLocation("America/Fortaleza")
			precisa(t, err)
			local := inicio.In(fortaleza)
			synctest.Test(t, func(t *testing.T) {
				time.Sleep(inicio.Sub(time.Now()))
				p, guarda := pedidoCiclo(t, q, receptor, d, adotada)
				minuto := local.Hour()*60 + local.Minute()
				p.Recuperacao.Origem.Janela.InicioMinuto = minuto
				p.Recuperacao.Origem.Janela.FimMinuto = minuto + 1
				if caso == "antes_do_backup_manual" || caso == "antes_do_dump_manual" {
					p.Modo = rotina.Manual
				}
				origem := p.Recuperacao.Origem
				lerJournal := func() execucao.Retrato {
					j, err := execucao.InspecionarRetrato(origem.RaizJournal, origem.Alvo, origem.AncoraQualificacaoSHA256)
					precisa(t, err)
					return j
				}
				lerDiretorio := func(dir string) []os.DirEntry {
					entradas, err := os.ReadDir(dir)
					precisa(t, err)
					return entradas
				}
				const receptorVazio = "SELECT to_regclass('public.medidas') IS NULL"
				fechou := false
				fechar := func() { time.Sleep(time.Minute); fechou = true }
				antesDoDump := caso == "antes_do_dump_manual" || caso == "antes_do_dump_agendado"
				var pendente string
				var chamadasAntes int
				observacoes := 0
				a := ciclomanutencao.AutoridadeElegivel{
					Conferir: func(_ context.Context, v ciclomanutencao.VinculoElegivel) error {
						conferirFlocks(t, pSel, pOp)
						if v.Etapa == ciclomanutencao.VerificarBackup && !fechou {
							copias := lerDiretorio(origem.DiretorioCopia)
							if caso == "antes_do_backup_manual" || (caso == "durante_o_backup" && len(copias) > 1) {
								fechar()
							}
							if antesDoDump {
								if j := lerJournal(); j.Pendente != "" {
									if len(copias) != 0 || j.Encerradas != 0 {
										t.Fatal("A fixture deve fechar a janela antes do primeiro backup.")
									}
									pendente = j.Pendente
									chamadasAntes, _ = contarChamadas()
									fechar()
								}
							}
						}
						if v.Etapa == ciclomanutencao.VerificarRecuperacao && !fechou {
							switch caso {
							case "na_admissão_da_recuperação":
								fechar()
							case "antes_do_download", "depois_do_download":
								j := lerJournal()
								if j.Pendente == "" || (len(lerDiretorio(p.Recuperacao.DiretorioEstagio)) == 0) != (caso == "antes_do_download") {
									return nil
								}
								if j.Encerradas != 1 || consultarReceptor(q, receptor, receptorVazio) != "t" {
									t.Fatal("A fixture deve fechar a janela com backup confirmado e antes da escrita no receptor.")
								}
								pendente = j.Pendente
								chamadasAntes, _ = contarChamadas()
								fechar()
							}
						}
						return nil
					},
					ObservarRecuperacao: func(_ context.Context, b copia.Banco, _ string) (string, error) {
						conferirFlocks(t, pSel, pOp)
						observacoes++
						const consulta = "SELECT valor FROM public.medidas"
						valor := consultarReceptor(q, b, consulta)
						if valor != q.sql(consulta) {
							return "", errors.New("receptor divergente")
						}
						return hash([]byte(valor)), nil
					},
				}
				r, err := ciclomanutencao.ExecutarElegivel(t.Context(), s, p, a)
				j := lerJournal()
				copias := lerDiretorio(origem.DiretorioCopia)
				if antesDoDump || caso == "antes_do_download" {
					chamadas, uploads := contarChamadas()
					if !fechou || pendente == "" || chamadas != chamadasAntes || observacoes != 0 || guarda.conferencias != 0 ||
						len(lerDiretorio(p.Recuperacao.DiretorioEstagio)) != 0 || consultarReceptor(q, receptor, receptorVazio) != "t" {
						t.Fatalf("A fase partiu após o fechamento: entradas de backup=%d, novas requisições Dropbox=%d, observações=%d, guardas de troca=%d", len(copias), chamadas-chamadasAntes, observacoes, guarda.conferencias)
					}
					if !errors.Is(err, execucao.ErrIncerta) || j.Pendente != pendente || r.Recuperacao != (execucao.Evidencia{}) || r.Atualizacao != (implantacao.Resultado{}) {
						t.Fatalf("A recusa após a intenção não preservou a pendência: journal=%+v, atualização=%+v, erro=%v", j, r.Atualizacao, err)
					}
					if antesDoDump {
						if len(copias) != 0 || uploads != 0 || j.Encerradas != 0 || r.Backup != (rotina.Resultado{}) {
							t.Fatal("A recusa antes do dump não deve deixar cópia nem desfecho.")
						}
					} else if r.Backup.CatalogoDropbox == nil || len(copias) != 2 || j.Encerradas != 1 ||
						!conferirDesfecho(t, q.snapshot(), execucao.BackupBanco, r.Backup.CatalogoDropbox.SHA256(origem), "") {
						t.Fatal("A recusa antes do download não preservou o backup confirmado.")
					}
					return
				}
				precisa(t, err)
				if !fechou || r.Geracao != m || r.Atualizacao.Estado != implantacao.Deferido || r.Atualizacao.Motivo != string(agenda.ForaDaJanela) || guarda.conferencias != 0 {
					t.Fatalf("Fechamento não deferiu a próxima partida: %+v", r.Atualizacao)
				}

				querCopias, querEncerradas, querObservacoes := 1, 1, 0
				numeroCopias := 0
				for _, item := range copias {
					if item.Name() != ".copia.lock" {
						numeroCopias++
					}
				}
				if caso == "antes_do_backup_manual" {
					querCopias, querEncerradas = 0, 0
				} else if caso == "depois_do_download" {
					querEncerradas, querObservacoes = 2, 1
				}
				if numeroCopias != querCopias || j.Encerradas != querEncerradas || j.Pendente != "" || observacoes != querObservacoes ||
					(r.Backup.CatalogoDropbox != nil) != (querCopias == 1) || (r.Recuperacao.Desfecho == execucao.Aplicado) != (querObservacoes == 1) {
					t.Fatalf("Janela não separou admissão e conclusão: cópias=%d, encerradas=%d, pendente=%t, observações=%d, recuperação=%q",
						numeroCopias, j.Encerradas, j.Pendente != "", observacoes, r.Recuperacao.Desfecho)
				}
			})
		})
	}
}

func conferirFlocks(t *testing.T, caminhos ...string) {
	t.Helper()
	for _, p := range caminhos {
		f, err := os.Open(p)
		precisa(t, err)
		err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		precisa(t, f.Close())
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			t.Fatal("A autoridade não detém as duas travas.")
		}
	}
}

func prepararReceptor(t *testing.T, q *postgresQA, i int) copia.Banco {
	nome := fmt.Sprintf("receptor-%d", i)
	b := copia.Banco{Socket: q.dir("s-" + nome), Porta: 54417 + i, Usuario: q.usuario, Nome: "qa"}
	dados := filepath.Join(q.raiz, nome)
	q.rodar(t.Context(), nil, pg+"initdb", "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username="+b.Usuario)
	q.rodar(t.Context(), nil, pg+"pg_ctl", "-D", dados, "-w", "-t", "8", "-l", filepath.Join(q.raiz, nome+".log"), "-o",
		fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB", b.Socket, b.Porta), "start")
	t.Cleanup(func() {
		ctx, cancelar := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancelar()
		q.rodar(ctx, nil, pg+"pg_ctl", "-D", dados, "-w", "-t", "5", "stop", "-m", "fast")
	})
	admin := b
	admin.Nome = "postgres"
	b.Cluster = consultarReceptor(q, admin, "SELECT system_identifier FROM pg_control_system() WHERE current_setting('server_version_num')::int / 10000 = 17 AND inet_server_addr() IS NULL")
	if b.Cluster == "" || b.Cluster == q.a.Banco.Cluster {
		t.Fatal("O receptor não é um cluster PostgreSQL 17 distinto.")
	}
	consultarReceptor(q, admin, "CREATE DATABASE qa TEMPLATE template0")
	return b
}

func consultarReceptor(q *postgresQA, b copia.Banco, sql string) string {
	return strings.TrimSpace(string(q.rodar(q.ctx, nil, pg+"psql", "-XwqAt", "-h", b.Socket, "-p", fmt.Sprint(b.Porta), "-U", b.Usuario, "-d", b.Nome, "-v", "ON_ERROR_STOP=1", "-c", sql)))
}

func conferirDesfecho(t *testing.T, j map[string]string, acao execucao.Acao, prova, intencao string) bool {
	t.Helper()
	for caminho, b := range j {
		if filepath.Base(caminho) != "desfecho.json" {
			continue
		}
		i := j[filepath.Join(filepath.Dir(caminho), "intencao.json")]
		var d struct{ Evidencia execucao.Evidencia }
		precisa(t, json.Unmarshal([]byte(b), &d))
		e := d.Evidencia
		if strings.Contains(i, `"acao":"`+string(acao)+`"`) && e.IntencaoSHA256 == hash([]byte(i)) &&
			(intencao == "" || e.IntencaoSHA256 == intencao) && e.Desfecho == execucao.Aplicado && e.ProvaSHA256 == prova {
			return true
		}
	}
	return false
}

const (
	migracaoCiclo = "20261129000000_medidas"
	sqlCiclo      = "CREATE TABLE public.medidas (valor text NOT NULL);"
)

type transporteBloqueado struct{ conferencias int }

func (e *transporteBloqueado) ConferirSocket(context.Context, observador.SocketEsperado) error {
	e.conferencias++
	return errors.New("ensaio sem daemon Compose")
}

func (*transporteBloqueado) ExecutarCompose(context.Context, observador.SocketEsperado, implantacao.Partida) error {
	panic("o ensaio não pode iniciar um app")
}

func pedidoCiclo(t *testing.T, q *postgresQA, receptor copia.Banco, d *espelho.Dropbox, adotada espelho.AdocaoDropbox) (ciclomanutencao.PedidoElegivel, *transporteBloqueado) {
	t.Helper()
	a := q.a
	a.Dropbox = adotada
	modo := rotina.AdocaoRecuperacao{Origem: a, Banco: receptor, DiretorioEstagio: q.dir("estagio-" + fmt.Sprint(receptor.Porta)), ChaveiroRecuperacao: q.chaveiro}
	base, alvo := strings.Repeat("a", 40), strings.Repeat("b", 40)
	ref := "registry.example.invalid/qa/app@sha256:" + strings.Repeat("f", 64)
	modelo := `{"name":"qa","services":{"app":{"image":"%s","command":["./docker/app/entrypoint.sh"],"environment":{"MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false","COMMIT_SHA":"%s","AUTH_SECRET":"segredo-sintetico"},"healthcheck":{"test":["CMD","sonda"]},"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"networks":{"interna":null}},"db":{}},"networks":{"interna":{"name":"qa_interna"}}}`
	c := implantacao.Configuracao{Projeto: "qa", Base: base, Alvo: alvo, BaseJSON: fmt.Sprintf(modelo, "qa/app:base", base), AlvoJSON: fmt.Sprintf(modelo, ref, alvo)}
	plano, err := implantacao.Preparar(c)
	precisa(t, err)
	caminho := filepath.Join(q.raiz, "engine.sock")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: caminho, Net: "unix"})
	precisa(t, err)
	t.Cleanup(func() { precisa(t, l.Close()) })
	var st syscall.Stat_t
	precisa(t, syscall.Lstat(caminho, &st))
	pin := observador.SocketEsperado{Caminho: caminho, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}
	evid := implantacao.EvidenciaAtestada{Vinculo: plano.Dados(), ImagemBaseID: "sha256:" + hash([]byte("base")), ImagemAlvoID: "sha256:" + hash([]byte("alvo"))}
	const inicio = "2026-11-29T07:00:00Z"
	appID, dbID := hash([]byte("app")), hash([]byte("db"))
	banco := hash([]byte(a.Banco.Cluster))
	redes := map[string]string{"qa_interna": hash([]byte("rede"))}
	servicos := map[string]observador.ServicoEsperado{"app": {ID: appID, Inicio: inicio}, "db": {ID: dbID, Inicio: inicio}}
	inventario := []lote.Entrada{{Caminho: "prisma/migrations", Modo: "040000"},
		{Caminho: "prisma/migrations/" + migracaoCiclo, Modo: "040000"},
		{Caminho: "prisma/migrations/" + migracaoCiclo + "/migration.sql", Modo: "100644", Conteudo: sqlCiclo}}
	historico := []lote.Registro{{Nome: migracaoCiclo, SHA256: hash([]byte(sqlCiclo)), Completa: true}}
	p := implantacao.Pedido{AlvoOperacional: a.Alvo, Plano: plano,
		Identidade:    implantacao.Identidade{Daemon: "engine-qa", Projeto: "qa", Banco: banco, Redes: redes, Preservados: map[string]implantacao.Instancia{"db": {ID: dbID, Inicio: inicio}}},
		AppBase:       implantacao.App{Instancia: implantacao.Instancia{ID: appID, Inicio: inicio}, ImagemID: evid.ImagemBaseID, Revisao: base, RevisaoSaude: base, SHA256Modelo: plano.Dados().SHA256ModeloBase, Saudavel: true},
		MigracoesBase: lote.Inventario{Revisao: base, Entradas: inventario},
		MigracoesAlvo: lote.Inventario{Revisao: alvo, PrimeiroPai: base, Entradas: inventario}}
	// A recusa do transporte é anterior ao consumo da qualificação do app.
	chavePubApp, chaveApp, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	agora := time.Now().Unix()
	imagem := autoridade.Imagem{Referencia: ref, Manifesto: "sha256:" + strings.Repeat("f", 64), Config: evid.ImagemAlvoID, ID: evid.ImagemAlvoID}
	qApp := autoridade.Manifesto{Formato: autoridade.Formato, Papel: autoridade.Papel, Aplicativo: autoridade.Aplicativo,
		Epoca: 1, Sequencia: uint64(receptor.Porta), EmitidaEm: agora - 1, ExpiraEm: agora + 120,
		Vinculo: autoridade.Vinculo{AlvoOperacional: a.Alvo, Base: base, Alvo: alvo, ImagemBaseID: evid.ImagemBaseID, ImagemAlvo: imagem,
			ModeloBaseSHA256: evid.SHA256ModeloBase, ModeloAlvoSHA256: evid.SHA256ModeloAlvo},
		Lote:    autoridade.Lote{Anteriores: []autoridade.Migracao{{Nome: migracaoCiclo, SHA256: historico[0].SHA256}}, Novas: []autoridade.Migracao{}},
		Ensaios: autoridade.Ensaios{App: true}}
	bytesApp, err := json.Marshal(qApp)
	precisa(t, err)
	sigApp, err := chaveApp.Sign(nil, bytesApp, &ed25519.Options{Context: autoridade.ContextoAssinatura})
	precisa(t, err)
	p.Qualificacao = implantacao.Qualificacao{Politica: autoridade.Politica{ChavePublica: chavePubApp, Epoca: 1, ValidadeMaxima: 3 * time.Minute},
		Pacote: autoridade.Pacote{Manifesto: bytesApp, Assinatura: sigApp}, ImagemAlvo: imagem}
	prova := runtimecompose.ProvaConfiguracao{Formato: runtimecompose.FormatoProva, Papel: runtimecompose.PapelProva, AlvoOperacional: a.Alvo, Evidencia: evid, ImpressaoBanco: banco,
		Base: retratoapp.Esperado{Engine: observador.Esperado{Socket: pin, Daemon: "engine-qa", Projeto: "qa", RevisaoApp: base, ImagemAppID: evid.ImagemBaseID, ReferenciaCandidata: ref, ImagemCandidataID: evid.ImagemAlvoID,
			Servicos: servicos, Redes: redes, Qualificacao: &observador.ContratoQualificacao{ConfigApp: banco, HostConfigApp: banco, ConfigDB: banco, HostConfigDB: banco}}},
		Alvo: runtimecompose.PinsApp{Config: banco, HostConfig: banco}}
	pub, chave, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	dados, err := json.Marshal(prova)
	precisa(t, err)
	sig, err := chave.Sign(nil, dados, &ed25519.Options{Context: runtimecompose.ContextoAssinatura})
	precisa(t, err)
	guarda := &transporteBloqueado{}
	return ciclomanutencao.PedidoElegivel{Modo: rotina.Agendado, HistoricoAgenda: agenda.Historico{Completo: true}, Recuperacao: modo, Dropbox: d,
		Atualizacao: atualizacao.Pedido{Modelos: c, Troca: p, HistoricoBanco: historico},
		Compose:     runtimecompose.Configuracao{Chave: pub, Prova: dados, Assinatura: sig, Executor: guarda}}, guarda
}

// Exercita a preparação composta com transporte TLS e clientes PostgreSQL e GPG sintéticos.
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
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/atualizacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

func TestDropboxPreparoComposto(t *testing.T) {
	for _, caso := range []string{"novo", "observacao_divergente", "origem_divergente", "autoridade_revogada", "cifra_adulterada", "copia_anterior", "indice_catalogo_divergente", "outra_recuperacao", "alvo_trocado", "cadeia_prova_invalida", "cadeia_revogacao", "cadeia_desfecho_trocado"} {
		t.Run(caso, func(t *testing.T) {
			motor, origem, receptor, conjuntos, marca := prepararCopiaSintetica(t)
			raiz := filepath.Dir(marca)
			dir := func(nome string) string {
				p := filepath.Join(raiz, nome)
				exigeComposto(t, os.Mkdir(p, 0700))
				return p
			}
			journal, trava, selecao, estagio := dir("journal"), dir("trava"), dir("selecao"), dir("estagio")
			alvo := compostoHash("instalação sintética")
			ancora := sha256.Sum256([]byte("âncora do preparo composto"))
			ancoraHash := compostoHash(string(ancora[:]))
			exigeComposto(t, os.WriteFile(filepath.Join(journal, "ancora-qualificacao"), ancora[:], 0600))
			pSel, pOp := filepath.Join(selecao, "trava"), filepath.Join(trava, "operacoes-"+alvo+".lock")
			exigeComposto(t, os.WriteFile(pSel, nil, 0600))
			exigeComposto(t, os.WriteFile(pOp, nil, 0600))
			pub, chave, err := ed25519.GenerateKey(nil)
			exigeComposto(t, err)
			sup, err := geracoes.Abrir(selecao, geracoes.Politica{Alvo: "frequenciapp/qa", Contrato: 1, Chave: pub}, func(context.Context, *geracoes.Manifesto, *geracoes.Manifesto, io.Reader) error { return nil })
			exigeComposto(t, err)
			t.Cleanup(func() { exigeComposto(t, sup.Fechar()) })
			bin := []byte("ELF sintético do teste")
			g := geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: "frequenciapp/qa", Contrato: 1, Versao: 1, SHA256: compostoHash(string(bin))}
			mb, err := json.Marshal(g)
			exigeComposto(t, err)
			exigeComposto(t, sup.Inicializar(t.Context(), geracoes.Pacote{Manifesto: mb, Assinatura: ed25519.Sign(chave, mb), Binario: bin}))
			d, adotada, _, _, _ := espelho.CenarioTLS(t)
			a := rotina.Adocao{Alvo: alvo, RevisaoSHA256: compostoHash("adoção"), RaizTrava: trava, RaizJournal: journal, AncoraQualificacaoSHA256: ancoraHash,
				Janela: agenda.Politica{FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute}, Banco: origem, Schema: "public", DiretorioCopia: conjuntos, DiretorioPostgres: motor.DiretorioPostgres, BinarioGPG: motor.BinarioGPG, ChaveiroGPG: motor.ChaveiroGPG, DestinatarioGPG: chaveTeste, Dropbox: adotada}
			// Outro backup íntegro de origem igual, sem participar da rodada.
			antigo, err := motor.Gerar(t.Context(), origem, "public", conjuntos, chaveTeste)
			exigeComposto(t, err)
			plano := planoCompostoTeste(t)
			id := migrador.Identidade{Cluster: origem.Cluster, Banco: origem.Nome, BancoOID: "16384", Schema: "public", SchemaOID: "2200", Usuario: origem.Usuario}
			pinRetrato := compostoHash("retrato conhecido antes da restauração")
			pedido := ciclomanutencao.PedidoPreparoComposto{Modo: rotina.Manual, Recuperacao: rotina.AdocaoRecuperacao{Origem: a, Banco: receptor, DiretorioEstagio: estagio, ChaveiroRecuperacao: motor.ChaveiroGPG}, Dropbox: d, Plano: plano, BancoSHA256: compostoHash("banco e schema do plano"), Origem: id, RetratoOrigemSHA256: pinRetrato, HistoricoAgenda: agenda.Historico{Completo: true}}
			if caso == "origem_divergente" {
				pedido.Origem.Cluster = receptor.Cluster
			}
			var recuperacaoAntiga execucao.Evidencia
			if caso == "outra_recuperacao" {
				b, err := rotina.ExecutarComDropbox(t.Context(), rotina.Manual, a, func(context.Context, rotina.Adocao) error { return nil }, d)
				exigeComposto(t, err)
				cat := *b.CatalogoDropbox
				recuperacaoAntiga, err = rotina.RestaurarDropbox(t.Context(), pedido.Recuperacao, cat, cat.SHA256(a), d,
					func(context.Context, rotina.AdocaoRecuperacao, string) error { return nil },
					func(context.Context, copia.Banco, string) (string, error) { return pinRetrato, nil })
				exigeComposto(t, err)
			}
			conferencias := 0
			emitido, revogada := false, false
			alvoAdotado := alvo
			ciclo := ciclomanutencao.AutoridadeElegivel{
				Conferir: func(_ context.Context, v ciclomanutencao.VinculoElegivel) error {
					for _, p := range []string{pSel, pOp} {
						f, err := os.Open(p)
						exigeComposto(t, err)
						err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
						exigeComposto(t, f.Close())
						if !errors.Is(err, syscall.EWOULDBLOCK) {
							t.Fatal("autoridade consultada sem as duas travas")
						}
					}
					if v.Geracao != g || v.Troca != plano.Dados() || v.OrigemComposta != id || v.BancoSHA256 != pedido.BancoSHA256 {
						t.Fatal("autoridade recebeu outro plano, geração ou origem")
					}
					if revogada {
						return rotina.ErrAutoridade
					}
					if v.Etapa == ciclomanutencao.VerificarEmissaoComposta {
						conferencias++
						if v.BaseCopia == antigo.Base || v.ReciboSHA256 == antigo.ReciboSHA256 || v.CatalogoSHA256 == "" || v.Recuperada.Desfecho != execucao.Aplicado || v.BackupConfirmado.Desfecho != execucao.Aplicado {
							t.Fatal("fronteira final não recebeu a cópia nova aplicada")
						}
						if caso == "alvo_trocado" {
							alvoAdotado = compostoHash("outro alvo adotado")
						}
						if caso == "autoridade_revogada" || v.Recuperacao.Origem.Alvo != alvoAdotado {
							return rotina.ErrAutoridade
						}
						if conferencias == 1 {
							switch caso {
							case "cifra_adulterada":
								exigeComposto(t, os.WriteFile(filepath.Join(conjuntos, v.BaseCopia, v.BaseCopia+".dump.gpg"), []byte("cifra adulterada"), 0600))
							case "copia_anterior":
								// Os bytes da cópia anterior são íntegros, mas o nome e o recibo não são os da rodada.
								novo := filepath.Join(conjuntos, v.BaseCopia)
								exigeComposto(t, os.Rename(novo, filepath.Join(raiz, "backup-novo-isolado")))
								exigeComposto(t, os.Mkdir(novo, 0700))
								for _, sufixo := range []string{".dump.gpg", ".dump.gpg.sha256", ".confirmado.json"} {
									b, err := os.ReadFile(filepath.Join(conjuntos, antigo.Base, antigo.Base+sufixo))
									exigeComposto(t, err)
									exigeComposto(t, os.WriteFile(filepath.Join(novo, v.BaseCopia+sufixo), b, 0600))
								}
							case "indice_catalogo_divergente":
								p, b := localizarDesfechoComposto(t, journal, v.BackupConfirmado)
								b = []byte(strings.Replace(string(b), v.CatalogoSHA256, compostoHash("outro catálogo"), 1))
								exigeComposto(t, os.WriteFile(p, b, 0600))
							case "outra_recuperacao":
								localizarDesfechoComposto(t, journal, recuperacaoAntiga) // Outro desfecho aplicado e válido tem a mesma observação.
								p, _ := localizarDesfechoComposto(t, journal, v.Recuperada)
								exigeComposto(t, os.Rename(filepath.Dir(p), filepath.Join(raiz, "restauracao-nova-isolada")))
							}
						}
					}
					return nil
				},
				ObservarRecuperacao: func(_ context.Context, b copia.Banco, schema string) (string, error) {
					bytes, err := os.ReadFile(marca)
					exigeComposto(t, err)
					if b != receptor || schema != "public" || string(bytes) != "restaurado" {
						t.Fatal("observação sem restauração no receptor exato")
					}
					if caso == "observacao_divergente" {
						return compostoHash("outro retrato"), nil
					}
					return pinRetrato, nil
				},
			}
			var r ciclomanutencao.ResultadoPreparoComposto
			var feito ciclomanutencao.ResultadoComposto
			if strings.HasPrefix(caso, "cadeia_") {
				entrada := pedidoCadeiaTeste(t, pedido, g, dir("autorizar"))
				feito, err = ciclomanutencao.ExecutarComposto(t.Context(), sup, entrada, ciclo, func(ctx context.Context, m migracaooperacional.Plano) (runtimecompose.Emissao, string, error) {
					if emitido {
						t.Fatal("emissão repetida")
					}
					emitido = true
					for _, caminho := range []string{pSel, pOp} {
						f, err := os.Open(caminho)
						exigeComposto(t, err)
						err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
						exigeComposto(t, f.Close())
						if !errors.Is(err, syscall.EWOULDBLOCK) {
							t.Fatal("emissão sem as duas travas")
						}
					}
					if m.Aprovacao.BackupSHA256 != compostoHash("CIFRADO:PGDMP-DADOS-SINTETICOS") || !observacaoPinosCadeia(m) {
						t.Fatal("emissão não recebeu o plano da nova cópia")
					}
					if caso == "cadeia_revogacao" {
						revogada = true
					}
					if caso == "cadeia_desfecho_trocado" {
						entradas, err := os.ReadDir(journal)
						exigeComposto(t, err)
						for _, e := range entradas {
							if e.IsDir() {
								exigeComposto(t, os.Rename(filepath.Join(journal, e.Name()), filepath.Join(raiz, "desfecho-removido")))
								break
							}
						}
					}
					recibo := []byte("recibo sintético sem assinatura")
					return runtimecompose.Emissao{Recibo: autoridade.Pacote{Manifesto: recibo}}, compostoHash(string(recibo)), nil
				})
				r = feito.Preparo
			} else {
				r, err = ciclomanutencao.PrepararComposto(t.Context(), sup, pedido, ciclo)
			}
			j, e := execucao.InspecionarRetrato(journal, alvo, ancoraHash)
			exigeComposto(t, e)
			switch caso {
			case "cadeia_prova_invalida", "cadeia_revogacao", "cadeia_desfecho_trocado":
				if !emitido || r.Material == nil || r.Recuperacao.Desfecho != execucao.Aplicado || j.Pendente != "" {
					t.Fatalf("cadeia incompleta: %v, %+v", err, j)
				}
				switch caso {
				case "cadeia_prova_invalida":
					if err != nil || j.Encerradas != 2 || feito.Atualizacao.Estado != implantacao.Deferido || feito.Atualizacao.Motivo != "prova_da_transicao_nao_confirmada" {
						t.Fatalf("prova inválida atravessou a cadeia: %v, %+v", err, feito.Atualizacao)
					}
				case "cadeia_revogacao":
					if !errors.Is(err, rotina.ErrAutoridade) || j.Encerradas != 2 || feito.Atualizacao != (implantacao.Resultado{}) {
						t.Fatalf("revogação não fechou o ciclo: %v", err)
					}
				case "cadeia_desfecho_trocado":
					if !errors.Is(err, execucao.ErrJournal) || j.Encerradas != 1 || feito.Atualizacao != (implantacao.Resultado{}) {
						t.Fatalf("troca de desfecho não fechou o ciclo: %v", err)
					}
				}
			case "novo":
				exigeComposto(t, err)
				if r.Material == nil || j.Encerradas != 2 || j.Pendente != "" || conferencias != 2 {
					t.Fatalf("material ou desfechos ausentes: %+v, %d", j, conferencias)
				}
				m := r.Material
				localizarDesfechoComposto(t, journal, m.BackupConfirmado)
				localizarDesfechoComposto(t, journal, m.Recuperacao)
				v, e := recuperacao.ConferirTestemunho(t.Context(), alvo, plano.Dados().Base, id, recuperacao.Insumos{Testemunho: m.Testemunho, TestemunhoSHA256: m.Backup.TestemunhoSHA256})
				exigeComposto(t, e)
				var testemunho recuperacao.Testemunho
				exigeComposto(t, json.Unmarshal(m.Testemunho, &testemunho))
				if v != m.Backup || v.Base != r.Backup.Base || v.ReciboSHA256 != r.Backup.ReciboSHA256 || v.DumpSHA256 != compostoHash("CIFRADO:PGDMP-DADOS-SINTETICOS") || testemunho.ClusterRestaurado != receptor.Cluster || testemunho.RetratoOrigemSHA256 != pinRetrato || testemunho.RetratoRestauradoSHA256 != pinRetrato {
					t.Fatal("testemunho não corresponde aos produtores")
				}
				catalogo, err := motor.ConferirManifesto(origem, "public", conjuntos, r.Backup, chaveTeste, adotada.Destino())
				exigeComposto(t, err)
				if m.BackupConfirmado.ProvaSHA256 != m.CatalogoSHA256 || m.CatalogoSHA256 != (rotina.CatalogoDropbox{Conjunto: r.Backup, Manifesto: catalogo}).SHA256(a) || m.Recuperacao != r.Recuperacao || m.Troca != plano.Dados() || m.AlvoOperacional != alvo {
					t.Fatal("material não corresponde ao catálogo, à tentativa ou ao plano")
				}
			case "origem_divergente":
				if !errors.Is(err, rotina.ErrAutoridade) || j != (execucao.Retrato{}) || r.Material != nil {
					t.Fatalf("origem trocada aceita: %v, %+v", err, j)
				}
			case "observacao_divergente":
				if !errors.Is(err, execucao.ErrIncerta) || j.Encerradas != 1 || j.Pendente == "" || r.Material != nil || conferencias != 0 {
					t.Fatalf("observação divergente não bloqueada: %v, %+v", err, j)
				}
			case "autoridade_revogada", "alvo_trocado":
				if !errors.Is(err, rotina.ErrAutoridade) || j.Encerradas != 2 || j.Pendente != "" || r.Material != nil || conferencias != 1 {
					t.Fatalf("revogação não bloqueada: %v, %+v", err, j)
				}
			case "cifra_adulterada", "copia_anterior", "indice_catalogo_divergente", "outra_recuperacao":
				esperado, fechadas := execucao.ErrJournal, 2
				if caso == "outra_recuperacao" {
					fechadas = 3
				}
				if caso == "cifra_adulterada" || caso == "copia_anterior" {
					esperado = recuperacao.ErrBackup
				}
				if !errors.Is(err, esperado) || j.Encerradas != fechadas || j.Pendente != "" || r.Material != nil || conferencias != 1 {
					t.Fatalf("troca indevida não bloqueada: %v, %+v", err, j)
				}
			}
		})
	}
}

func observacaoPinosCadeia(m migracaooperacional.Plano) bool {
	return len(m.TestemunhoSHA256) == 64 && len(m.AmbienteSHA256) == 64 && len(m.CustodiaSHA256) == 64
}

func pedidoCadeiaTeste(t *testing.T, p ciclomanutencao.PedidoPreparoComposto, g geracoes.Manifesto, autorizacao string) ciclomanutencao.PedidoComposto {
	t.Helper()
	v := p.Plano.Dados()
	baseImg, alvoImg := "sha256:"+compostoHash("app base"), "sha256:"+compostoHash("app alvo")
	imagem := autoridade.Imagem{Referencia: v.Referencia, ID: alvoImg, Config: alvoImg, Manifesto: "sha256:" + strings.Repeat("c", 64)}
	perfil := compostoHash("perfil do app")
	modelo := implantacao.Configuracao{Projeto: v.Projeto, Base: v.Base, Alvo: v.Alvo, BaseJSON: modeloCompostoTeste(v.Base, "qa.invalid/frequenciapp:base"), AlvoJSON: modeloCompostoTeste(v.Alvo, v.Referencia)}
	antiga, nova := migrador.Migracao{Nome: "20260101000000_base"}, migrador.Migracao{Nome: "20260102000000_add"}
	bSQL, nSQL := `CREATE TABLE "series" ("id" TEXT);`, `ALTER TABLE "series" ADD COLUMN "nota_qa" INTEGER;`
	antiga.SHA256, nova.SHA256 = compostoHash(bSQL), compostoHash(nSQL)
	const raiz = "prisma/migrations"
	entrada := func(m migrador.Migracao, sql string) []lote.Entrada {
		p := raiz + "/" + m.Nome
		return []lote.Entrada{{Caminho: p, Modo: "040000"}, {Caminho: p + "/migration.sql", Modo: "100644", Conteudo: sql}}
	}
	b := lote.Inventario{Revisao: v.Base, Entradas: append([]lote.Entrada{{Caminho: raiz, Modo: "040000"}}, entrada(antiga, bSQL)...)}
	a := lote.Inventario{Revisao: v.Alvo, PrimeiroPai: v.Base, Entradas: append(append([]lote.Entrada(nil), b.Entradas...), entrada(nova, nSQL)...)}
	h := []lote.Registro{{Nome: antiga.Nome, SHA256: antiga.SHA256, Completa: true}}
	origem := p.Recuperacao.Origem
	socket := filepath.Join(origem.Banco.Socket, ".s.PGSQL.5432")
	var st syscall.Stat_t
	exigeComposto(t, syscall.Lstat(socket, &st))
	pub, _, err := ed25519.GenerateKey(nil)
	exigeComposto(t, err)
	pubCfg, _, err := ed25519.GenerateKey(nil)
	exigeComposto(t, err)
	troca := implantacao.Pedido{AlvoOperacional: origem.Alvo, Identidade: implantacao.Identidade{Banco: p.BancoSHA256, Daemon: "engine-qa", Projeto: v.Projeto, Redes: map[string]string{"prova-fa_interna": compostoHash("rede interna")}, Preservados: map[string]implantacao.Instancia{"db": {ID: compostoHash("banco"), Inicio: "2026-11-29T02:00:00Z"}, "caddy": {ID: compostoHash("proxy"), Inicio: "2026-11-29T02:00:00Z"}}},
		AppBase:   implantacao.App{Instancia: implantacao.Instancia{ID: compostoHash("app"), Inicio: "2026-11-29T02:00:00Z"}, ImagemID: baseImg, Revisao: v.Base, RevisaoSaude: v.Base, SHA256Modelo: v.SHA256ModeloBase, Saudavel: true},
		Evidencia: implantacao.EvidenciaAtestada{Vinculo: v, ImagemBaseID: baseImg, ImagemAlvoID: alvoImg}, MigracoesBase: b, MigracoesAlvo: a,
		Qualificacao: implantacao.Qualificacao{Politica: autoridade.Politica{ChavePublica: pub, Epoca: 1, ValidadeMaxima: time.Minute}, ImagemAlvo: imagem, PerfilSHA256: perfil}}
	return ciclomanutencao.PedidoComposto{Preparo: p, Geracao: g, Sequencia: 1, Atualizacao: atualizacao.Pedido{Modelos: modelo, Troca: troca, HistoricoBanco: h},
		Plano: migracaooperacional.Plano{Vinculo: autoridade.Vinculo{AlvoOperacional: origem.Alvo, Base: v.Base, Alvo: v.Alvo, ImagemBaseID: baseImg, ImagemAlvo: imagem, ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo, PerfilSHA256: perfil},
			Aprovacao: migrador.Aprovacao{Base: v.Base, Alvo: v.Alvo, Identidade: p.Origem, ImpressaoBase: compostoHash("catálogo base"), ImpressaoAlvo: compostoHash("catálogo alvo"), Anteriores: []migrador.Migracao{antiga}, Novas: []migrador.Migracao{nova}}},
		Ensaio: migracaooperacional.Ensaio{RaizAutorizacao: autorizacao, RedeDoHost: os.Getenv("FA_PREPARO_REDE_HOST"), Destino: migrador.Destino{PSQL: "/usr/lib/postgresql/17/bin/psql", Banco: origem.Banco.Nome, Usuario: origem.Banco.Usuario, Socket: origem.Banco.Socket, Porta: 5432, SocketEsperado: observador.SocketEsperado{Caminho: socket, Dispositivo: uint64(st.Dev), Inode: st.Ino, UID: st.Uid}},
			Custodia: migracaooperacional.CustodiaComposta{Raiz: "/custodia", Solicitar: func(context.Context, custodiadigital.Vinculo) error {
				t.Fatal("custódia sem recibo válido")
				return nil
			}}},
		Compose: runtimecompose.Configuracao{Chave: pubCfg, Executor: transporteSemProva{t: t},
			ObservadorAditivo: func(context.Context, runtimecompose.FaseAditiva) (runtimecompose.RetratoAditivo, error) {
				t.Fatal("retrato sem recibo válido")
				return runtimecompose.RetratoAditivo{}, rotina.ErrAutoridade
			}}}
}

type transporteSemProva struct{ t *testing.T }

func (s transporteSemProva) ConferirSocket(context.Context, observador.SocketEsperado) error {
	s.t.Fatal("sonda sem recibo válido")
	return nil
}
func (s transporteSemProva) ExecutarCompose(context.Context, observador.SocketEsperado, implantacao.Partida) error {
	s.t.Fatal("partida sem recibo válido")
	return nil
}

func exigeComposto(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func compostoHash(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }

func planoCompostoTeste(t *testing.T) implantacao.Plano {
	t.Helper()
	base, alvo := strings.Repeat("a", 40), strings.Repeat("b", 40)
	p, err := implantacao.Preparar(implantacao.Configuracao{Projeto: "prova-fa", Base: base, Alvo: alvo, BaseJSON: modeloCompostoTeste(base, "qa.invalid/frequenciapp:base"), AlvoJSON: modeloCompostoTeste(alvo, "qa.invalid/frequenciapp@sha256:"+strings.Repeat("c", 64))})
	exigeComposto(t, err)
	return p
}

func localizarDesfechoComposto(t *testing.T, journal string, esperado execucao.Evidencia) (string, []byte) {
	t.Helper()
	entradas, err := os.ReadDir(journal)
	exigeComposto(t, err)
	for _, entrada := range entradas {
		if !entrada.IsDir() {
			continue
		}
		p := filepath.Join(journal, entrada.Name(), "desfecho.json")
		b, err := os.ReadFile(p)
		exigeComposto(t, err)
		var d struct {
			Evidencia execucao.Evidencia `json:"evidencia"`
		}
		exigeComposto(t, json.Unmarshal(b, &d))
		if d.Evidencia == esperado {
			return p, b
		}
	}
	t.Fatal("desfecho durável não encontrado na fronteira de emissão")
	return "", nil
}

func modeloCompostoTeste(revisao, imagem string) string {
	return `{"name":"prova-fa","services":{
		"db":{"image":"postgres:17"},"caddy":{"image":"caddy:2"},
		"app":{"image":"` + imagem + `","build":{"context":"/qa","args":{"COMMIT_SHA":"` + revisao + `"}},
		"command":["./docker/app/entrypoint.sh"],"environment":{"COMMIT_SHA":"` + revisao + `",
		"DATABASE_URL":"sintetica$VAR","MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false"},
		"depends_on":{"db":{"condition":"service_healthy"}},"networks":{"interna":null},
		"healthcheck":{"test":["CMD","node","sonda-sintetica"]},"restart":"unless-stopped",
		"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"]}},
		"networks":{"interna":{"name":"prova-fa_interna","internal":true}},
		"volumes":{"pgdata":{"name":"prova-fa_pgdata"}}}`
}

const chaveTeste = "0123456789ABCDEF0123456789ABCDEF01234567"

func prepararCopiaSintetica(t *testing.T) (copia.Motor, copia.Banco, copia.Banco, string, string) {
	t.Helper()
	raiz, err := os.MkdirTemp("", "fa-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(raiz) })
	dir := func(nome string) string {
		p := filepath.Join(raiz, nome)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	gravar := func(p, s string) {
		if err := os.WriteFile(p, []byte(s), 0700); err != nil {
			t.Fatal(err)
		}
	}
	banco := func(nome, cluster string) copia.Banco {
		d := dir(nome)
		l, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(d, ".s.PGSQL.5432"), Net: "unix"})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = l.Close() })
		return copia.Banco{Socket: d, Porta: 5432, Usuario: "ensaio", Nome: "qa_composto", Cluster: cluster}
	}
	origem, destino := banco("origem", "101"), banco("destino", "202")
	bin, chaves, conjuntos := dir("bin"), dir("chaves"), dir("conjuntos")
	marca := filepath.Join(raiz, "escrita")
	gravar(filepath.Join(bin, "psql"), `#!/bin/sh
case "$PGHOST" in
*/origem) cluster=101;;
*/destino) cluster=202;;
*) exit 70;;
esac
[ "$PGDATABASE:$PGUSER:$PGPORT:$PGSERVICEFILE:${PGOPTIONS-}" = qa_composto:ensaio:5432:/dev/null: ] || exit 71
printf '{"cluster":"%s","banco":"qa_composto","usuario":"ensaio","versao":170007,"inicio":"2026-11-29T02:00:00+00:00","socket":true,"primario":true,"schema":true,"vazio":true}\n' "$cluster"
`)
	gravar(filepath.Join(bin, "pg_dump"), `#!/bin/sh
[ "$*" = '--no-password --format=custom --no-publications --no-subscriptions --strict-names --lock-wait-timeout=30s --schema=public' ] || exit 71
printf 'PGDMP-DADOS-SINTETICOS'
`)
	gravar(filepath.Join(bin, "pg_restore"), `#!/bin/sh
if [ "$*" = --list ]; then
    [ "$(/usr/bin/head -c 5)" = PGDMP ]; exit
fi
[ "$*" = '--no-password --dbname=qa_composto --clean --if-exists --single-transaction --exit-on-error --no-owner --no-acl' ] || exit 71
case "$PGHOST" in */destino) ;; *) exit 72;; esac
[ "$(/usr/bin/cat)" = PGDMP-DADOS-SINTETICOS ] || exit 73
printf 'restaurado' >"`+marca+`"
`)
	gpg := filepath.Join(bin, "gpg")
	gravar(gpg, `#!/bin/sh
case "$*" in
*'--recipient `+chaveTeste+`! --encrypt') printf 'CIFRADO:'; /usr/bin/cat;;
*'--status-fd 2 --decrypt')
  /usr/bin/dd bs=1 skip=8 status=none
  printf '[GNUPG:] DECRYPTION_KEY %s %s -\n[GNUPG:] DECRYPTION_OKAY\n' '`+chaveTeste+`' '`+chaveTeste+`' >&2;;
*) exit 71;;
esac
`)
	return copia.Motor{DiretorioPostgres: bin, BinarioGPG: gpg, ChaveiroGPG: chaves}, origem, destino, conjuntos, marca
}

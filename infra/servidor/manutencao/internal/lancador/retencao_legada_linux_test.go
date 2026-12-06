// Verifica o expurgo plano pela entrada administrativa interna do supervisor.
package lancador

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestSupervisorRetencaoLegadaProtegida(t *testing.T) {
	t.Setenv("ZONEINFO", "")
	for _, caso := range []struct {
		nome, resultado                  string
		codigo, confirmacoes, encerradas int
		remove, pendente                 bool
	}{
		{"confirmado", "retencao_legada_confirmada", 0, 10, 1, true, false},
		{"sem candidato", "sem_candidato", 0, 0, 0, false, false},
		{"sem provedor", "autoridade_nao_comprovada", 3, 0, 0, false, false},
		{"pausada", "autoridade_nao_comprovada", 3, 0, 0, false, false},
		{"trava divergente", "autoridade_nao_comprovada", 3, 0, 0, false, false},
		{"sem confirmação conjunta", "autoridade_nao_comprovada", 3, 0, 0, false, false},
		{"escopo divergente", "autoridade_nao_comprovada", 3, 0, 0, false, false},
		{"origem sobre a cópia Go", "autoridade_nao_comprovada", 3, 0, 0, false, false},
		{"seleção ocupada", "selecao_ocupada", 3, 0, 0, false, false},
		{"operação ocupada", "trava_ocupada", 3, 0, 0, false, false},
		{"origem substituída na coleta", "operacao_recusada", 3, 0, 0, false, false},
		{"perfil substituído na confirmação", "autoridade_nao_comprovada", 3, 1, 0, false, false},
		{"revogada antes da intenção", "autoridade_nao_comprovada", 3, 1, 0, false, false},
		{"revogada depois da intenção", "operacao_incerta", 3, 2, 0, false, true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			q := prepararRetencaoLegadaQA(t, caso.nome == "pausada")
			provarTravas := func() {
				if !travaOcupadaQA(filepath.Join(q.selecao, "trava")) || !travaOcupadaQA(q.trava) {
					t.Fatal("Consulta administrativa sem a seleção e o flock adotado.")
				}
			}
			p := &q.pedido
			plano := p.politica
			origem := p.origem
			adocao, err := retencao.DigestAdocaoExpurgoLegado(origem, plano.Escopo)
			precisa(t, err)
			digest := sha256.Sum256(serializar(t, q.prova))
			observacoes, confirmacoes := 0, 0
			p.observar = func(_ context.Context, o retencao.OrigemLegada, e retencao.Escopo) (retencao.ProvaLegada, error) {
				provarTravas()
				if o != origem || e != plano.Escopo {
					t.Fatal("Origem ou escopo de coleta divergente.")
				}
				observacoes++
				if caso.nome == "origem substituída na coleta" {
					// Substitui a raiz por outra de mesmo dono e modo durante a consulta.
					precisa(t, os.Rename(o.Banco, o.Banco+".original"))
					precisa(t, os.Mkdir(o.Banco, 0700))
				}
				return q.prova, nil
			}
			p.confirmar = func(_ context.Context, m geracoes.Manifesto, a rotina.Adocao, c retencao.ConsultaExpurgoLegado) (retencao.ConfirmacaoExpurgoLegado, error) {
				provarTravas()
				if a != q.adocao || !bytes.Equal(serializar(t, m), q.manifesto) || c.Origem != origem || c.Escopo != plano.Escopo {
					t.Fatal("Confirmação sem vínculo com a geração e a adoção administrativas.")
				}
				confirmacoes++
				if caso.nome == "perfil substituído na confirmação" {
					substituirPerfilRetencaoQA(t, q.fonte)
				}
				if (caso.nome == "revogada antes da intenção" && c.Fronteira.Etapa == execucao.GravarIntencaoRetencao) ||
					(caso.nome == "revogada depois da intenção" && c.Fronteira.Etapa == execucao.CriarQuarentenaRetencao) {
					return retencao.ConfirmacaoExpurgoLegado{}, rotina.ErrAutoridade
				}
				var alvo, intencao [sha256.Size]byte
				_, err := hex.Decode(alvo[:], []byte(q.adocao.Alvo))
				precisa(t, err)
				if c.Fronteira.Etapa != execucao.GravarIntencaoRetencao {
					b, err := os.ReadFile(filepath.Join(origem.JournalGo, c.Tentativa.Operacao, "intencao.json"))
					precisa(t, err)
					if hashBytes(b) != c.Tentativa.IntencaoSHA256 || c.Tentativa.Pedido.Acao != execucao.Reter {
						t.Fatal("Intenção não conferida antes do efeito.")
					}
					intencao = sha256.Sum256(b)
				} else if c.Tentativa != (execucao.Tentativa{}) {
					t.Fatal("Intenção antecipada.")
				}
				// Fixture em processo: transmite o plano e a etapa sintéticos.
				return retencao.ConfirmacaoExpurgoLegado{Alvo: alvo, AdocaoSHA256: adocao, ProvaSHA256: digest,
					PlanoSHA256: c.PlanoSHA256, IntencaoSHA256: intencao, Fronteira: c.Fronteira, Manutencao: true, ExpurgoSemOutrosEscritores: true}, nil
			}
			op := operacao{reterLegado: true}
			s := abrirSelecaoQA(t, q.selecao)
			defer s.Fechar()
			a := &autoridade{selecao: s, expurgoLegado: p, conferir: func(_ context.Context, m geracoes.Manifesto, pedido operacao, atual rotina.Adocao) error {
				provarTravas()
				if pedido != op || atual != q.adocao || !bytes.Equal(serializar(t, m), q.manifesto) {
					t.Fatal("Admissão não recebeu o pedido administrativo exato.")
				}
				return nil
			}}
			switch caso.nome {
			case "sem candidato":
				*p.politica.Minimo = 3
			case "sem provedor":
				a.expurgoLegado = nil
			case "trava divergente":
				p.origem.Trava.Ino++
			case "sem confirmação conjunta":
				p.confirmar = nil
			case "escopo divergente":
				p.politica.Escopo.Schema = "outro"
			case "origem sobre a cópia Go":
				p.origem.Banco = q.adocao.DiretorioCopia
			case "seleção ocupada":
				prenderTravaRetencaoQA(t, filepath.Join(q.selecao, "trava"))
			case "operação ocupada":
				prenderTravaRetencaoQA(t, q.trava)
			}
			r, rc := decidirOperacao(t.Context(), q.fonte, a, false, op, nil)
			if rc != caso.codigo || r.Resultado != caso.resultado || confirmacoes != caso.confirmacoes {
				t.Fatalf("Recebido %d/%s com %d confirmações e %d observações.", rc, r.Resultado, confirmacoes, observacoes)
			}
			if caso.nome == "sem candidato" && observacoes != 2 {
				t.Fatal("O plano vazio não foi observado e relido.")
			}
			if caso.nome == "origem sobre a cópia Go" {
				p.origem = origem // O retrato abaixo é do armazenamento real da fixture.
			}
			if caso.nome == "origem substituída na coleta" {
				precisa(t, os.Rename(origem.Banco, origem.Banco+".substituto"))
				precisa(t, os.Rename(origem.Banco+".original", origem.Banco))
			}
			q.conferirArquivos(t, caso.remove)
			j, err := execucao.InspecionarRetrato(origem.JournalGo, plano.Escopo.Alvo, origem.AncoraGo)
			precisa(t, err)
			if j.Encerradas != caso.encerradas || (j.Pendente != "") != caso.pendente {
				t.Fatalf("Estado inesperado: %+v", j)
			}
			if caso.pendente {
				outro, rc := decidirOperacao(t.Context(), q.fonte, a, false, op, nil)
				if rc != 3 || outro.Resultado != "operacao_incerta" || confirmacoes != caso.confirmacoes {
					t.Fatal("Pendência não bloqueou a repetição.")
				}
				q.conferirArquivos(t, false)
			}
		})
	}
}

type retencaoLegadaQA struct {
	fonte          fonte
	adocao         rotina.Adocao
	pedido         retencaoLegadaProtegida
	prova          retencao.ProvaLegada
	selecao, trava string
	manifesto      []byte
	arquivos       map[string][]byte
}

const baseExpurgoQA = "frequenciapp-20000102T000000Z-bbbbbbbb"

func prepararRetencaoLegadaQA(t *testing.T, pausada bool) retencaoLegadaQA {
	t.Helper()
	admin := raizPrivada(t)
	raiz := filepath.Dir(admin)
	p := novoPerfil()
	p.RaizTrava, p.RaizJournal, p.DiretorioCopia = filepath.Join(raiz, "trava"), filepath.Join(raiz, "journal"), filepath.Join(raiz, "copia-go")
	p.Socket, p.ChaveiroGPG = filepath.Join(raiz, "socket-nao-aberto"), filepath.Join(raiz, "chaveiro-nao-aberto")
	p.Pausada = pausada
	dados := filepath.Join(raiz, "dados")
	o := retencao.OrigemLegada{Travas: p.RaizTrava, JournalGo: p.RaizJournal, AncoraGo: p.AncoraQualificacaoSHA256,
		Banco: filepath.Join(dados, "backups", "banco"), Estado: filepath.Join(dados, "estado"), Dados: dados}
	trava := p.recursos()["trava"].caminho
	for _, pasta := range []string{o.Travas, o.JournalGo, o.Banco, p.DiretorioCopia, filepath.Join(o.Estado, "recibos"), filepath.Join(o.Dados, "pins"), filepath.Join(o.Dados, "journal")} {
		precisa(t, os.MkdirAll(pasta, 0700))
	}
	gravar(t, trava, nil)
	f := fonte{admin, uint32(os.Geteuid())}
	pin := func(c string, tipo tipoRecurso) pino {
		i, err := observarRecurso(recurso{caminho: c, tipo: tipo}, f.uid)
		precisa(t, err)
		return i
	}
	b := serializar(t, p)
	pins := pinosSinteticos(p, hashBytes(b))
	for _, nome := range []string{"diretorioTrava", "trava", "journal", "copia"} {
		r := p.recursos()[nome]
		pins.Recursos[nome] = pin(r.caminho, r.tipo)
	}
	l := pins.Recursos["trava"]
	o.Trava = execucao.IdentidadeArquivo{Dev: l.Dispositivo, Ino: l.Inode}
	gravar(t, filepath.Join(admin, "perfil.json"), b)
	gravar(t, filepath.Join(admin, "pinos.json"), serializar(t, pins))
	c, err := f.carregar()
	precisa(t, err)
	selecao := filepath.Join(raiz, "geracoes")
	_, pacote := selecaoQA(t, selecao)
	e := retencao.Escopo{Alvo: p.Alvo, Banco: p.Banco, Schema: p.Schema}
	minimo, dias := 1, 1
	q := retencaoLegadaQA{fonte: f, adocao: c.adocao(), selecao: selecao, trava: trava, manifesto: pacote.Manifesto, arquivos: make(map[string][]byte),
		pedido: retencaoLegadaProtegida{origem: o, politica: retencao.Politica{Escopo: e, Copia: retencao.Local, Minimo: &minimo, Dias: &dias, ValidadeObservacao: time.Minute},
			banco: pin(o.Banco, diretorioPrivado), estado: pin(o.Estado, diretorioPrivado), dados: pin(o.Dados, diretorioPrivado)},
		prova: retencao.ProvaLegada{Escopo: e, SomenteLegado: true, SemPendencias: true, Recibos: map[string]string{}, Pins: map[string]string{}, Journal: map[string]map[string]string{}, JournalGo: map[string]map[string]string{}}}
	guardar := func(nome string, b []byte) string {
		gravar(t, nome, b)
		q.arquivos[nome] = b
		return hashBytes(b)
	}
	guardar(filepath.Join(p.DiretorioCopia, "testemunha-go-v1"), []byte("outra cópia"))
	for i, base := range []string{"frequenciapp-20000103T000000Z-aaaaaaaa", baseExpurgoQA, "frequenciapp-20000101T000000Z-cccccccc"} {
		em := time.Date(2000, 1, 3-i, 0, 0, 0, 0, time.UTC).Format("2006-01-02T15:04:05.000Z")
		dump, recibo := base+".dump.gpg", base+".confirmado.json"
		sha := guardar(filepath.Join(o.Banco, dump), []byte("cifra sintética "+base))
		side := guardar(filepath.Join(o.Banco, dump+".sha256"), []byte(sha+"  "+dump+"\n"))
		b := serializar(t, map[string]any{"versao": 1, "base": base, "em": em, "criptografia": "gpg", "destinatario": "sintetico", "remoto": "",
			"escopo":    map[string]string{"tipo": "schema", "alvo": e.Alvo, "banco": e.Banco, "schema": e.Schema},
			"etapas":    map[string]bool{"local": true, "remotoVerificado": false, "recuperacaoExercitada": false},
			"artefatos": []map[string]string{{"nome": dump, "sha256": sha}, {"nome": dump + ".sha256", "sha256": side}}})
		guardar(filepath.Join(o.Banco, recibo), b)
		q.prova.Recibos[recibo] = guardar(filepath.Join(o.Estado, "recibos", recibo), b)
		if i == 0 {
			ponteiro := serializar(t, map[string]any{"em": em, "modo": "full", "criptografia": "gpg", "arquivo": dump, "sha256": sha,
				"schema": e.Schema, "ambiente": "", "ambienteSha256": "", "remoto": "", "verificadoRemoto": false, "recibo": recibo})
			q.prova.PonteiroSHA256 = guardar(filepath.Join(o.Estado, "ultimo-backup.json"), ponteiro)
		}
	}
	return q
}

func (q retencaoLegadaQA) conferirArquivos(t *testing.T, remove bool) {
	t.Helper()
	for nome, esperado := range q.arquivos {
		b, err := os.ReadFile(nome)
		if remove && filepath.Dir(nome) == q.pedido.origem.Banco && strings.HasPrefix(filepath.Base(nome), baseExpurgoQA+".") {
			if !os.IsNotExist(err) {
				t.Fatal("O membro selecionado continua presente.")
			}
		} else if err != nil || !bytes.Equal(b, esperado) {
			t.Fatalf("Testemunha preservada mudou: %s, %v", filepath.Base(nome), err)
		}
	}
}

func substituirPerfilRetencaoQA(t *testing.T, f fonte) {
	t.Helper()
	nome := filepath.Join(f.raiz, "perfil.json")
	b, err := os.ReadFile(nome)
	precisa(t, err)
	gravar(t, nome+".novo", b)
	precisa(t, os.Rename(nome+".novo", nome))
}

func prenderTravaRetencaoQA(t *testing.T, caminho string) {
	t.Helper()
	f, err := os.Open(caminho)
	precisa(t, err)
	t.Cleanup(func() { precisa(t, f.Close()) })
	precisa(t, syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
}

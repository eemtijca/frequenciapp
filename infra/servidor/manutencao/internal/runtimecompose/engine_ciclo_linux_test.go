//go:build fa_qa_ciclo

// Consome as provas reais pela entrada protegida, um disparo por salto da adoção.
package runtimecompose_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/atualizacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lancador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

func TestTrocasSucessivasEngineDescartavel(t *testing.T) {
	var c *cicloHospedadoQA
	runtimecompose.EnsaiarTrocasSucessivasQA(t, func(ctx context.Context, s runtimecompose.SaltoQA) implantacao.Resultado {
		if c == nil {
			c = novoCicloHospedadoQA(t, ctx, s)
		}
		return c.disparar(t, ctx, s)
	})
}

type cicloHospedadoQA struct {
	geracoes               geracoesCicloQA
	sondas                 int
	adocao                 rotina.Adocao
	fonte                  *lancador.FonteCicloQA
	chaveiro, travaSelecao string
	travaOriginal          os.FileInfo
	dropbox                *espelho.Dropbox
	contarEnvios           func() (int, int)
	anterior               mapaJournalQA
	backupAnterior         copia.Conjunto
}

func novoCicloHospedadoQA(t *testing.T, ctx context.Context, s runtimecompose.SaltoQA) *cicloHospedadoQA {
	t.Helper()
	c := &cicloHospedadoQA{}
	copiaDir := diretorioCicloQA(t, s.Raiz, "copias")
	pubGPG, privGPG, destinatario := chavesGPGCicloQA(t, ctx, s.Raiz)
	c.chaveiro = privGPG
	var err error
	c.travaOriginal, err = os.Stat(filepath.Join(s.Trava, "operacoes-"+s.Alvo+".lock"))
	semErroCicloQA(t, err)
	pub, chave, err := ed25519.GenerateKey(nil)
	semErroCicloQA(t, err)
	c.geracoes = novaSelecaoCicloQA(t, s.Raiz, pub, func(ctx context.Context, a, m *geracoes.Manifesto, r io.Reader) error {
		c.sondas++
		return provarGeracaoCicloQA(ctx, a, m, r)
	})
	c.travaSelecao = filepath.Join(c.geracoes.selecao, "trava")
	// O publicador prepara o catálogo uma vez e não participa dos disparos.
	c.geracoes.catalogo = selarCatalogoGeracoesQA(t, s.Raiz, map[uint64]geracoes.Pacote{
		1: pacoteGeracaoCicloQA(t, chave, 1), 2: pacoteGeracaoCicloQA(t, chave, 2),
	})
	var externa espelho.AdocaoDropbox
	c.dropbox, externa, _, _, c.contarEnvios = espelho.CenarioTLS(t)
	c.adocao = rotina.Adocao{Alvo: s.Alvo,
		RaizTrava: s.Trava, RaizJournal: s.Journal, AncoraQualificacaoSHA256: s.Ancora,
		Janela: agenda.Politica{FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute}, Banco: s.Origem, Schema: "public",
		DiretorioCopia: copiaDir, DiretorioPostgres: "/usr/lib/postgresql/17/bin", BinarioGPG: "/usr/bin/gpg",
		ChaveiroGPG: pubGPG, DestinatarioGPG: destinatario, Dropbox: externa}
	c.fonte, err = lancador.PrepararFonteCicloQA(filepath.Join(s.Raiz, "admin"), c.adocao)
	semErroCicloQA(t, err)
	c.adocao.RevisaoSHA256 = c.fonte.RevisaoPerfil()
	c.anterior = lerJournalCicloQA(t, c.adocao)
	return c
}

func (c *cicloHospedadoQA) disparar(t *testing.T, ctx context.Context, s runtimecompose.SaltoQA) implantacao.Resultado {
	t.Helper()
	a := c.adocao
	if s.Alvo != a.Alvo || s.Origem != a.Banco || s.Journal != a.RaizJournal || s.Trava != a.RaizTrava || s.Ancora != a.AncoraQualificacaoSHA256 {
		t.Fatal("a adoção foi substituída entre saltos")
	}
	sondas := c.sondas
	m, err := c.geracoes.preparar(ctx)
	semErroCicloQA(t, err)
	sequencia := uint64(s.Indice + 1)
	if m.Versao != sequencia || c.sondas != sondas+1 {
		t.Fatal("a descoberta não selecionou e ensaiou a próxima geração")
	}
	supervisor, err := c.geracoes.abrirDisparo(m)
	semErroCicloQA(t, err)
	defer func() { semErroCicloQA(t, supervisor.Fechar()) }()
	modo := rotina.Agendado
	if s.Indice != 0 {
		// A prova é emitida em outro processo com relógio real. Mantém o
		// segundo disparo manual para não forjar data nem desativar antirreplay.
		modo = rotina.Manual
	}
	plano, err := implantacao.Preparar(s.Modelos)
	semErroCicloQA(t, err)
	p := ciclomanutencao.PedidoElegivel{Modo: modo, HistoricoAgenda: agenda.Historico{Completo: true}, Dropbox: c.dropbox,
		Recuperacao: rotina.AdocaoRecuperacao{Origem: a, Banco: s.Receptor, ChaveiroRecuperacao: c.chaveiro,
			DiretorioEstagio: diretorioCicloQA(t, s.Raiz, fmt.Sprintf("estagio-%d", sequencia))},
		Atualizacao: atualizacao.Pedido{Modelos: s.Modelos, Troca: s.Troca, HistoricoBanco: s.Historico}, Compose: s.Compose}
	travaOp := filepath.Join(s.Trava, "operacoes-"+s.Alvo+".lock")
	adotada := a
	adotada.Dropbox = espelho.AdocaoDropbox{}
	conferirInstalacao := func(ctx context.Context, ativa geracoes.Manifesto, disparo string, efetiva rotina.Adocao) error {
		info, err := os.Stat(travaOp)
		if err != nil || !os.SameFile(info, c.travaOriginal) || !flocksCicloQA(c.travaSelecao, travaOp) ||
			ativa != m || disparo != string(modo) || efetiva != adotada || s.ConferirBancos(ctx) != nil ||
			!lerJournalCicloQA(t, a).preserva(c.anterior) {
			return rotina.ErrAutoridade
		}
		return nil
	}
	copiador := copia.Motor{DiretorioPostgres: a.DiretorioPostgres, BinarioGPG: a.BinarioGPG, ChaveiroGPG: a.ChaveiroGPG}
	conferir := func(ctx context.Context, v ciclomanutencao.VinculoElegivel) error {
		if v.Geracao != m || v.Modo != modo || v.Recuperacao != p.Recuperacao || v.Troca != plano.Dados() || v.BancoSHA256 != s.Troca.Identidade.Banco {
			return rotina.ErrAutoridade
		}
		j := lerJournalCicloQA(t, a)
		if v.Etapa == ciclomanutencao.VerificarBackup {
			if v.BaseCopia != "" || v.ReciboSHA256 != "" || v.CatalogoSHA256 != "" || v.Recuperada != (execucao.Evidencia{}) {
				return rotina.ErrAutoridade
			}
			return nil
		}
		conjunto := copia.Conjunto{Base: v.BaseCopia, ReciboSHA256: v.ReciboSHA256}
		man, err := copiador.ConferirManifesto(a.Banco, a.Schema, a.DiretorioCopia, conjunto, a.DestinatarioGPG, a.Dropbox.Destino())
		cat := rotina.CatalogoDropbox{Conjunto: conjunto, Manifesto: man}
		if err != nil || cat.SHA256(a) != v.CatalogoSHA256 || j.confirmadoDepoisDe(c.anterior, execucao.BackupBanco, v.CatalogoSHA256) == (desfechoCicloQA{}) {
			return rotina.ErrAutoridade
		}
		switch v.Etapa {
		case ciclomanutencao.VerificarRecuperacao:
			if v.Recuperada == (execucao.Evidencia{}) {
				return nil
			}
		case ciclomanutencao.VerificarAtualizacao:
			rec := j.confirmadoDepoisDe(c.anterior, execucao.Restaurar, v.Recuperada.ProvaSHA256)
			if rec.Evidencia != (execucao.Evidencia{}) && rec.Evidencia == v.Recuperada {
				return nil
			}
		}
		return rotina.ErrAutoridade
	}
	var retratoRecuperado string
	autoridade := ciclomanutencao.AutoridadeElegivel{Conferir: conferir, ObservarRecuperacao: func(ctx context.Context, b copia.Banco, schema string) (string, error) {
		retrato, err := s.ObservarRecuperacao(ctx, b, schema)
		if err == nil {
			retratoRecuperado = retrato
		}
		return retrato, err
	}}
	args := []string{"atualizar", string(modo)}
	disparar := func(selecao *geracoes.Supervisor) (int, respostaCicloQA) {
		var out bytes.Buffer
		codigo := c.fonte.Executar(ctx, args, &out, selecao, p, autoridade, conferirInstalacao)
		var r respostaCicloQA
		semErroCicloQA(t, json.Unmarshal(out.Bytes(), &r))
		if r.Versao != 1 || strings.Contains(out.String(), s.Raiz) {
			t.Fatal("resposta do supervisor fora do contrato")
		}
		return codigo, r
	}
	pedidos, envios := c.contarEnvios()
	if s.Indice == 0 {
		if codigo, r := disparar(nil); codigo != 3 || r.Resultado != "autoridade_nao_comprovada" || r.Conjunto != nil {
			t.Fatal("o perfil sozinho autorizou atualizar")
		}
		bloquear := func(caminho, esperado string) {
			t.Helper()
			f, err := os.Open(caminho)
			semErroCicloQA(t, err)
			defer f.Close()
			semErroCicloQA(t, syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
			if codigo, r := disparar(supervisor); codigo != 3 || r.Resultado != esperado || r.Conjunto != nil {
				t.Fatalf("o supervisor não recusou a trava ocupada: %s", r.Resultado)
			}
		}
		bloquear(c.travaSelecao, "selecao_ocupada")
		bloquear(travaOp, "trava_ocupada")
		if j := lerJournalCicloQA(t, a); len(j) != len(c.anterior) || !j.preserva(c.anterior) {
			t.Fatal("recusa deixou efeito no journal")
		}
		if pedidosAtuais, enviosAtuais := c.contarEnvios(); pedidosAtuais != pedidos || enviosAtuais != envios {
			t.Fatal("recusa chegou ao transporte externo")
		}
	}
	sondasAntes := c.sondas
	codigo, r := disparar(supervisor)
	if codigo != 0 || r.Resultado != "atualizacao_confirmada" || r.Atualizacao == nil || !r.Atualizacao.RecuperacaoConfirmada ||
		r.Atualizacao.Estado != implantacao.Confirmado || r.Conjunto == nil {
		t.Fatalf("despacho %s não confirmou atualização e recuperação: código %d, resultado %s", modo, codigo, r.Resultado)
	}
	man, err := copiador.ConferirManifesto(a.Banco, a.Schema, a.DiretorioCopia, *r.Conjunto, a.DestinatarioGPG, a.Dropbox.Destino())
	semErroCicloQA(t, err)
	cat := rotina.CatalogoDropbox{Conjunto: *r.Conjunto, Manifesto: man}
	_, totalEnvios := c.contarEnvios()
	if c.sondas != sondasAntes+1 || r.Conjunto.Base == "" || r.Conjunto.Base == c.backupAnterior.Base ||
		r.Conjunto.ReciboSHA256 == c.backupAnterior.ReciboSHA256 || totalEnvios-envios != len(man.Membros) {
		t.Fatal("o salto não confirmou uma nova geração, agenda e cópia externa")
	}
	j := lerJournalCicloQA(t, a)
	bkp := j.confirmadoDepoisDe(c.anterior, execucao.BackupBanco, cat.SHA256(a))
	rec := j.confirmadoDepoisDe(c.anterior, execucao.Restaurar, "")
	troca := j.confirmadoDepoisDe(c.anterior, execucao.Atualizar, "")
	provaRecuperacao, err := json.Marshal(struct{ Catalogo, Observacao string }{cat.SHA256(a), retratoRecuperado})
	semErroCicloQA(t, err)
	if !j.preserva(c.anterior) || bkp.Em.IsZero() || !bkp.Em.Before(rec.Em) || !rec.Em.Before(troca.Em) || retratoRecuperado == "" ||
		rec.Evidencia.ProvaSHA256 != digestCicloQA(provaRecuperacao) {
		t.Fatal("journal não confirma backup, recuperação e troca do mesmo salto, nessa ordem")
	}
	if !troca.consumiuQualificacao(sequencia, s.ManifestoQualificacaoSHA256) {
		t.Fatalf("journal não confirma o consumo do manifesto de qualificação do salto %d", sequencia)
	}
	c.anterior, c.backupAnterior = j, *r.Conjunto
	return implantacao.Resultado{Estado: r.Atualizacao.Estado, Motivo: r.Atualizacao.Motivo}
}

type respostaCicloQA struct {
	Versao      int
	Resultado   string
	Conjunto    *copia.Conjunto
	Atualizacao *struct {
		Estado                implantacao.Estado
		Motivo                string
		RecuperacaoConfirmada bool
	}
}

func flocksCicloQA(caminhos ...string) bool {
	for _, caminho := range caminhos {
		f, err := os.Open(caminho)
		if err != nil {
			return false
		}
		err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if f.Close() != nil || !errors.Is(err, syscall.EWOULDBLOCK) {
			return false
		}
	}
	return true
}

type mapaJournalQA map[string]string

type desfechoCicloQA struct {
	Evidencia    execucao.Evidencia
	Em           time.Time
	Qualificacao execucao.ConsumoQualificacao
}

func (d desfechoCicloQA) consumiuQualificacao(sequencia uint64, manifestoSHA256 string) bool {
	return d.Qualificacao.Epoca == 1 && d.Qualificacao.Sequencia == sequencia &&
		manifestoSHA256 != "" && d.Qualificacao.ManifestoSHA256 == manifestoSHA256
}

func TestVinculoDoManifestoDeQualificacaoNoJournal(t *testing.T) {
	const primeiro = "31f4425ba74b1a94994bbe8006a1fa633a64b69b3222edf6778aaf655b762718"
	const segundo = "a58f8dad9f34f001059a125091571c26ff7387bc824ddf33557d7d903d27060a"
	for _, caso := range []struct {
		sequencia       uint64
		correto, alheio string
	}{
		{1, primeiro, segundo},
		{2, segundo, primeiro},
	} {
		t.Run(fmt.Sprintf("salto_%d", caso.sequencia), func(t *testing.T) {
			d := desfechoCicloQA{Qualificacao: execucao.ConsumoQualificacao{
				Epoca: 1, Sequencia: caso.sequencia, ManifestoSHA256: caso.correto,
			}}
			if !d.consumiuQualificacao(caso.sequencia, caso.correto) {
				t.Fatal("o manifesto do próprio salto foi recusado")
			}
			d.Qualificacao.ManifestoSHA256 = caso.alheio
			if d.consumiuQualificacao(caso.sequencia, caso.correto) {
				t.Fatal("o manifesto de outro salto foi aceito com época e sequência corretas")
			}
		})
	}
}

func lerJournalCicloQA(t *testing.T, a rotina.Adocao) mapaJournalQA {
	t.Helper()
	_, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, a.AncoraQualificacaoSHA256)
	semErroCicloQA(t, err)
	m := mapaJournalQA{}
	semErroCicloQA(t, filepath.WalkDir(a.RaizJournal, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := os.ReadFile(p)
		if err == nil {
			m[p] = string(b)
		}
		return err
	}))
	return m
}

func (m mapaJournalQA) preserva(anterior mapaJournalQA) bool {
	for p, b := range anterior {
		if m[p] != b {
			return false
		}
	}
	return true
}

func (m mapaJournalQA) confirmadoDepoisDe(anterior mapaJournalQA, acao execucao.Acao, prova string) desfechoCicloQA {
	var achado desfechoCicloQA
	for p, b := range m {
		if filepath.Base(p) != "desfecho.json" || anterior[p] != "" {
			continue
		}
		i := m[filepath.Join(filepath.Dir(p), "intencao.json")]
		var intencao struct {
			Pedido       execucao.Pedido
			Qualificacao execucao.ConsumoQualificacao
		}
		var d desfechoCicloQA
		if json.Unmarshal([]byte(i), &intencao) != nil || intencao.Pedido.Acao != acao || json.Unmarshal([]byte(b), &d) != nil ||
			d.Evidencia.IntencaoSHA256 != digestCicloQA([]byte(i)) || d.Evidencia.Desfecho != execucao.Aplicado || (prova != "" && d.Evidencia.ProvaSHA256 != prova) {
			continue
		}
		if achado != (desfechoCicloQA{}) {
			return desfechoCicloQA{}
		}
		d.Qualificacao = intencao.Qualificacao
		achado = d
	}
	return achado
}

func diretorioCicloQA(t *testing.T, raiz, nome string) string {
	t.Helper()
	p := filepath.Join(raiz, nome)
	semErroCicloQA(t, os.Mkdir(p, 0700))
	return p
}

func chavesGPGCicloQA(t *testing.T, ctx context.Context, raiz string) (string, string, string) {
	t.Helper()
	pub, priv := diretorioCicloQA(t, raiz, "gpg-pub"), diretorioCicloQA(t, raiz, "gpg-priv")
	gpg := func(home string, stdin []byte, args ...string) []byte {
		cmd := exec.CommandContext(ctx, "/usr/bin/gpg", append([]string{"--no-options", "--batch", "--no-tty", "--homedir", home,
			"--disable-dirmngr", "--pinentry-mode", "loopback", "--passphrase", ""}, args...)...)
		cmd.Env = []string{"HOME=/nonexistent", "PATH=/usr/bin:/bin", "LC_ALL=C"}
		cmd.Stdin = bytes.NewReader(stdin)
		b, err := cmd.Output()
		semErroCicloQA(t, err)
		return b
	}
	t.Cleanup(func() {
		ctx, cancelar := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancelar()
		for _, home := range []string{priv, pub} {
			cmd := exec.CommandContext(ctx, "/usr/bin/gpgconf", "--homedir", home, "--kill", "gpg-agent")
			cmd.Env = []string{"HOME=/nonexistent", "PATH=/usr/bin:/bin", "LC_ALL=C"}
			if cmd.Run() != nil {
				t.Error("agente GPG descartável não encerrou")
			}
		}
	})
	fingerprint := func(tipo string) string {
		var anterior string
		for _, l := range strings.Split(string(gpg(priv, nil, "--with-colons", "--list-keys")), "\n") {
			campos := strings.Split(l, ":")
			if len(campos) > 9 && campos[0] == "fpr" && anterior == tipo {
				return campos[9]
			}
			anterior = campos[0]
		}
		t.Fatal("fingerprint GPG da fixture não encontrado")
		return ""
	}
	gpg(priv, nil, "--quick-generate-key", "Ciclo hospedado QA <ciclo@example.invalid>", "ed25519", "cert", "0")
	id := fingerprint("pub")
	gpg(priv, nil, "--quick-add-key", id, "cv25519", "encr", "0")
	gpg(pub, gpg(priv, nil, "--export", id), "--import")
	return pub, priv, fingerprint("sub")
}

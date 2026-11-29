// Exercita a troca com a trava legada e o journal físico, sem daemon.
package implantacao_test

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
)

type arquivosMotor struct {
	execucao.Configuracao
	lock string
}

func prepararMotor(t *testing.T) arquivosMotor {
	t.Helper()
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	c := execucao.Configuracao{Alvo: id("6"), RaizTrava: filepath.Join(raiz, "locks"), RaizJournal: filepath.Join(raiz, "journal")}
	c.ConferirLegado = func(context.Context) (string, error) { return c.Alvo, nil }
	for _, dir := range []string{c.RaizTrava, c.RaizJournal} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	lock := filepath.Join(c.RaizTrava, "operacoes-"+c.Alvo+".lock")
	if err := os.WriteFile(lock, []byte("trava provisionada\n"), 0600); err != nil {
		t.Fatal(err)
	}
	ancora := sha256.Sum256([]byte("âncora da fixture de implantação"))
	if err := os.WriteFile(filepath.Join(c.RaizJournal, "ancora-qualificacao"), ancora[:], 0600); err != nil {
		t.Fatal(err)
	}
	c.AncoraQualificacaoSHA256 = fmt.Sprintf("%x", sha256.Sum256(ancora[:]))
	return arquivosMotor{c, lock}
}

func (a arquivosMotor) abrir(t *testing.T) *execucao.Motor {
	t.Helper()
	m, err := execucao.Abrir(a.Configuracao)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func (a arquivosMotor) exigirTentativas(t *testing.T, n int) []os.DirEntry {
	t.Helper()
	itens, err := os.ReadDir(a.RaizJournal)
	var entradas []os.DirEntry
	for _, item := range itens {
		if item.Name() != "ancora-qualificacao" {
			entradas = append(entradas, item)
		}
	}
	if err != nil || len(entradas) != n {
		t.Fatalf("esperava %d tentativas no journal: %v, %v", n, entradas, err)
	}
	return entradas
}

func TestAtualizacaoRecusaTravaFisicaOcupadaAntesDeObservar(t *testing.T) {
	a := prepararMotor(t)
	f, err := os.Open(a.lock)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	p, d := pedido(t)
	r := implantacao.Implantar(t.Context(), p, d, a.abrir(t))
	if r.Estado != implantacao.Deferido || r.Motivo != "trava_ocupada" || d.eventos != "" {
		t.Fatalf("operação concorrente alcançou o runtime: %+v, %s", r, d.eventos)
	}
	a.exigirTentativas(t, 0)
}

var sha256Valido = regexp.MustCompile(`^[0-9a-f]{64}$`)

func lerIntencaoAtualizacao(t *testing.T, dir, alvo string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "intencao.json"))
	var i struct {
		Operacao string
		Alvo     string
		Pedido   execucao.Pedido
	}
	if err != nil || json.Unmarshal(b, &i) != nil || i.Operacao != filepath.Base(dir) || i.Alvo != alvo ||
		i.Pedido.Acao != execucao.Atualizar || !sha256Valido.MatchString(i.Pedido.PlanoSHA256) || strings.Contains(string(b), "sintetica$VAR") {
		t.Fatalf("intenção de atualização ausente ou inválida: %v", err)
	}
	return b
}

func conferirDesfechoAtualizacao(t *testing.T, dir string, intencao []byte) {
	t.Helper()
	var fim struct{ Evidencia execucao.Evidencia }
	b, err := os.ReadFile(filepath.Join(dir, "desfecho.json"))
	if err != nil || json.Unmarshal(b, &fim) != nil || fim.Evidencia.IntencaoSHA256 != fmt.Sprintf("%x", sha256.Sum256(intencao)) ||
		fim.Evidencia.Desfecho != execucao.Aplicado || !sha256Valido.MatchString(fim.Evidencia.ProvaSHA256) {
		t.Fatalf("desfecho não vinculado à intenção: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "intencao.json")); err != nil || string(b) != string(intencao) {
		t.Fatalf("intenção não preservada: %v", err)
	}
}

func TestIntencaoVinculaImagemAtestadaEIdentidadeMesmoComModeloIgual(t *testing.T) {
	hashDoPlano := func(daemon, imagem string) string {
		t.Helper()
		a := prepararMotor(t)
		p, d := pedido(t)
		p.Identidade.Daemon, d.anterior.Daemon, d.posterior.Daemon = daemon, daemon, daemon
		p.Evidencia.ImagemAlvoID, d.anterior.ImagemCandidataID, d.posterior.ImagemCandidataID = imagem, imagem, imagem
		d.posterior.App.ImagemID = imagem
		qualificarPedido(t, &p, d.anterior.Historico)
		if resultado := implantacao.Implantar(t.Context(), p, d, a.abrir(t)); resultado.Estado != implantacao.Confirmado {
			t.Fatalf("controle não confirmou: %+v", resultado)
		}
		dir := filepath.Join(a.RaizJournal, a.exigirTentativas(t, 1)[0].Name())
		var intencao struct{ Pedido execucao.Pedido }
		if err := json.Unmarshal(lerIntencaoAtualizacao(t, dir, a.Alvo), &intencao); err != nil {
			t.Fatal(err)
		}
		if intencao.Pedido.PlanoSHA256 == p.Plano.Dados().SHA256ModeloAlvo {
			t.Fatal("a intenção vinculou apenas o modelo alvo")
		}
		return intencao.Pedido.PlanoSHA256
	}
	imagem := "sha256:" + id("3")
	base := hashDoPlano("daemon-da-prova", imagem)
	if hashDoPlano("daemon-da-prova", imagem) != base || hashDoPlano("outro-daemon", imagem) == base ||
		hashDoPlano("daemon-da-prova", "sha256:"+id("5")) == base {
		t.Fatal("hash do plano não distingue a identidade e a imagem, ou varia com a tentativa")
	}
}

func TestAtualizacaoIncertaBloqueiaNovaPartidaEBackupAposReabrirJournal(t *testing.T) {
	a := prepararMotor(t)
	p, runtime := pedido(t)
	// Simula perda da resposta: o efeito observado pode ter acontecido.
	runtime.partida = func(context.Context, implantacao.Partida) error { return errors.New("resposta perdida") }
	if r := implantacao.Implantar(t.Context(), p, runtime, a.abrir(t)); r.Estado != implantacao.Inconclusivo || r.Motivo != "partida_nao_confirmada" || runtime.eventos != "observar,subir," {
		t.Fatalf("partida incerta mal classificada: %+v, %s", r, runtime.eventos)
	}
	dir := filepath.Join(a.RaizJournal, a.exigirTentativas(t, 1)[0].Name())
	original := lerIntencaoAtualizacao(t, dir, a.Alvo)
	m := a.abrir(t)
	if r := implantacao.Implantar(t.Context(), p, runtime, m); r.Estado != implantacao.Inconclusivo || r.Motivo != "intencao_pendente" || runtime.eventos != "observar,subir," {
		t.Fatalf("repetição alcançou a observação ou a partida: %+v, %s", r, runtime.eventos)
	}
	naoAplicar := func(context.Context, execucao.Tentativa) error { t.Fatal("backup alcançado"); return nil }
	observar := func(context.Context, execucao.Tentativa) (execucao.Evidencia, error) {
		return execucao.Evidencia{}, errors.New("sem prova independente")
	}
	if _, err := m.Executar(t.Context(), execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: id("9")}, naoAplicar, observar); !errors.Is(err, execucao.ErrIncerta) {
		t.Fatalf("backup não foi bloqueado pelo mesmo journal: %v", err)
	}
	if _, err := m.Retomar(t.Context(), observar); !errors.Is(err, execucao.ErrIncerta) {
		t.Fatalf("retomada sem prova desbloqueou as operações: %v", err)
	}
	if atual := lerIntencaoAtualizacao(t, dir, a.Alvo); string(atual) != string(original) {
		t.Fatal("intenção reescrita após a recusa")
	}
	if _, err := os.Lstat(filepath.Join(dir, "desfecho.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("desfecho persistido sem prova: %v", err)
	}
	a.exigirTentativas(t, 1)
}

func TestAtualizacaoRecusaAlvoLegadoOuJournalDivergente(t *testing.T) {
	for _, caso := range []struct {
		nome, motivo string
		estado       implantacao.Estado
	}{
		{"alvo da operação", "entrada_indisponivel", implantacao.Deferido},
		{"autoridade legada", "legado_nao_confirmado", implantacao.Deferido},
		{"registro inválido", "journal_indisponivel", implantacao.Inconclusivo},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			a := prepararMotor(t)
			p, d := pedido(t)
			n := 0
			switch caso.nome {
			case "alvo da operação":
				p.AlvoOperacional = id("7")
			case "autoridade legada":
				a.ConferirLegado = func(context.Context) (string, error) { return id("7"), nil }
			case "registro inválido":
				if err := os.WriteFile(filepath.Join(a.RaizJournal, "residuo"), []byte("{"), 0600); err != nil {
					t.Fatal(err)
				}
				n++
			}
			if r := implantacao.Implantar(t.Context(), p, d, a.abrir(t)); r.Estado != caso.estado || r.Motivo != caso.motivo || d.eventos != "" {
				t.Fatalf("recusa não interrompeu o fluxo: %+v, %s", r, d.eventos)
			}
			a.exigirTentativas(t, n)
		})
	}
}

func TestBackupPendenteImpedeAtualizacaoSemSondarOPedido(t *testing.T) {
	a := prepararMotor(t)
	p, d := pedido(t)
	copia := execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: id("9")}
	var tentativa execucao.Tentativa
	if _, err := a.abrir(t).Executar(t.Context(), copia, func(_ context.Context, operacao execucao.Tentativa) error {
		tentativa = operacao
		return errors.New("resposta do backup perdida")
	}, func(context.Context, execucao.Tentativa) (execucao.Evidencia, error) {
		t.Fatal("observação inesperada após falha do backup")
		return execucao.Evidencia{}, nil
	}); !errors.Is(err, execucao.ErrIncerta) || tentativa.Operacao == "" {
		t.Fatalf("controle não deixou backup pendente: %+v, %v", tentativa, err)
	}
	if r := implantacao.Implantar(t.Context(), p, d, a.abrir(t)); r.Estado != implantacao.Inconclusivo || r.Motivo != "intencao_pendente" || d.eventos != "" {
		t.Fatalf("backup pendente não bloqueou atualização: %+v, %s", r, d.eventos)
	}
	if entrada := a.exigirTentativas(t, 1)[0]; entrada.Name() != tentativa.Operacao {
		t.Fatal("somente o backup original deveria constar no journal")
	}
}

func TestAtualizacaoNaoConfirmaSeRaizDoJournalMudarDuranteObservacaoFinal(t *testing.T) {
	a := prepararMotor(t)
	p, d := pedido(t)
	d.observando = func(context.Context) {
		if d.fezPartida {
			if err := os.Rename(a.RaizJournal, a.RaizJournal+".original"); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(a.RaizJournal, 0700); err != nil {
				t.Fatal(err)
			}
		}
	}
	if r := implantacao.Implantar(t.Context(), p, d, a.abrir(t)); r.Estado != implantacao.Inconclusivo || r.Motivo != "confirmacao_incerta" || d.eventos != "observar,subir,observar," {
		t.Fatalf("troca de raiz não impediu confirmação: %+v, %s", r, d.eventos)
	}
	a.exigirTentativas(t, 0)
	if err := os.Remove(a.RaizJournal); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(a.RaizJournal+".original", a.RaizJournal); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(a.RaizJournal, a.exigirTentativas(t, 1)[0].Name())
	lerIntencaoAtualizacao(t, dir, a.Alvo)
	if _, err := os.Lstat(filepath.Join(dir, "desfecho.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("desfecho gravado após perda de continuidade: %v", err)
	}
}

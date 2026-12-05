// Observa dois disparos de gerações assinadas sob a mesma trava operacional de ensaio.
package geracoes_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

func TestDoisDisparosComSelecaoIndependenteQA(t *testing.T) {
	builds := os.Getenv("FREQUENCIAPP_PROVA_GERACOES_QA")
	if builds == "" {
		t.Skip("Ensaio opt-in com binários compilados e isolamento Linux.")
	}
	if os.Geteuid() == 0 {
		t.Fatal("Ensaio não deve ser executado como root.")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancelar()
	publica, privada, err := ed25519.GenerateKey(nil)
	precisaRetomada(t, err)
	politica := geracoes.Politica{Alvo: "frequenciapp/qa", Contrato: 1, Chave: publica}
	pacote := func(nome string, versao uint64) geracoes.Pacote {
		b := lerDisparo(t, filepath.Join(builds, nome))
		m, err := json.Marshal(geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: politica.Alvo, Contrato: 1,
			Versao: versao, SHA256: fmt.Sprintf("%x", sha256.Sum256(b))})
		precisaRetomada(t, err)
		return geracoes.Pacote{Manifesto: m, Assinatura: ed25519.Sign(privada, m), Binario: b}
	}
	v1, v2 := pacote("retomada-v1", 1), pacote("retomada-v2", 2)
	if bytes.Equal(v1.Binario, v2.Binario) {
		t.Fatal("Os dois disparos precisam de executáveis distintos.")
	}
	defeituoso := pacote("motor-defeituoso", 3)
	selecao := raizFixture(t)
	abrir := func() *geracoes.Supervisor {
		s, err := geracoes.Abrir(selecao, politica, geracoes.ProvaDiagnosticoLinux(builds))
		precisaRetomada(t, err)
		return s
	}

	q := ambienteRetomada{trava: t.TempDir(), journal: t.TempDir(), efeito: t.TempDir(), prova: t.TempDir()}
	for _, p := range []string{q.trava, q.journal, q.efeito, q.prova} {
		precisaRetomada(t, os.Chmod(p, 0700))
	}
	precisaRetomada(t, os.WriteFile(filepath.Join(q.prova, "autoridade"), []byte(alvoRetomadaQA+"\n"), 0600))
	lock := filepath.Join(q.trava, "operacoes-"+alvoRetomadaQA+".lock")
	f, err := os.OpenFile(lock, os.O_CREATE|os.O_EXCL|os.O_RDONLY, 0600)
	precisaRetomada(t, err)
	defer f.Close()
	inode, err := f.Stat()
	precisaRetomada(t, err)
	s := abrir()
	precisaRetomada(t, s.Inicializar(ctx, v1))
	precisaRetomada(t, s.Fechar())

	// O diagnóstico de referência não é uma das releases selecionadas. A
	// montagem RO leva o journal à raiz isolada esperada pelo leitor protegido.
	status := func(codigo int, esperado string) {
		q.conferir(t, ctx, filepath.Join(builds, "motor-v1"), codigo, esperado+"\n",
			"status-go", "--diretorio", "/journal", "--alvo", alvoRetomadaQA)
	}
	registros := make(map[string][]byte)
	var efeitos []byte
	for i, p := range []geracoes.Pacote{v1, v2} {
		versao := uint64(i + 1)
		s := abrir()
		if i == 1 {
			precisaRetomada(t, s.Promover(ctx, v2))
			if err := s.Promover(ctx, defeituoso); !errors.Is(err, geracoes.ErrProva) || errors.Is(err, geracoes.ErrPublicacao) || ctx.Err() != nil {
				t.Fatalf("Geração 3 assinada não foi recusada exclusivamente na prova: %v", err)
			}
			e, err := s.Estado()
			precisaRetomada(t, err)
			if e.Ativa == nil || e.Ativa.Versao != 2 || e.Anterior == nil || e.Anterior.Versao != 1 || e.Pendente != nil || e.Piso != 3 {
				t.Fatalf("Seleção após recusa: %+v", e)
			}
			t.Log("Geração 3 assinada recusada na prova independente; geração 2 preservada.")
			precisaRetomada(t, s.Fechar())
			s = abrir()
		}
		// O disparo materializa apenas a seleção autenticada. A versão
		// esperada verifica a escolha; não é um argumento do executável.
		motor := materializarSelecionada(t, s, versao, p)
		precisaRetomada(t, s.Fechar())
		var operacao, pasta, hashIntencao, hashProva string
		executarDisparoQA(t, ctx, q, motor, versao, func() {
			itens, err := os.ReadDir(q.journal)
			precisaRetomada(t, err)
			if len(itens) != i+1 {
				t.Fatalf("Número inesperado de tentativas no disparo %d: %d", versao, len(itens))
			}
			for _, item := range itens {
				candidata := filepath.Join(q.journal, item.Name())
				if _, conhecido := registros[filepath.Join(candidata, "intencao.json")]; !conhecido && item.IsDir() {
					operacao, pasta = item.Name(), candidata
				}
			}
			if pasta == "" {
				t.Fatalf("Intenção %d não persistiu antes do efeito.", versao)
			}
			status(3, fmt.Sprintf(`{"versao":1,"resultado":"incerto","autoriza_mutacao":false,"encerradas_no_recorte":%d,"pendencias":[{"operacao":%q,"motivo":"conclusao_ausente"}]}`, i, operacao))
			intencao := filepath.Join(pasta, "intencao.json")
			registros[intencao] = lerDisparo(t, intencao)
			hashIntencao = fmt.Sprintf("%x", sha256.Sum256(registros[intencao]))
			linha := fmt.Appendf(nil, "%d %s %s\n", versao, operacao, hashIntencao)
			efeitos = append(efeitos, linha...)
			efeito := filepath.Join(q.efeito, "efeitos")
			if !bytes.Equal(lerDisparo(t, efeito), efeitos) {
				t.Fatal("Efeitos observados não correspondem às intenções persistidas.")
			}
			if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
				t.Fatalf("A geração %d não detém o flock original: %v", versao, err)
			}
			q.conferir(t, ctx, motor, 3, fmt.Sprintf("%d trava_ocupada\n", versao), "ensaio-disparo")
			if !bytes.Equal(lerDisparo(t, efeito), efeitos) {
				t.Fatal("O disparo concorrente escreveu um efeito.")
			}
			precisaRetomada(t, os.WriteFile(filepath.Join(q.prova, "testemunho"), linha, 0600))
			hashProva = fmt.Sprintf("%x", sha256.Sum256(linha))
		})
		fim := filepath.Join(pasta, "desfecho.json")
		registros[fim] = lerDisparo(t, fim)
		var r struct{ Evidencia execucao.Evidencia }
		precisaRetomada(t, json.Unmarshal(registros[fim], &r))
		if r.Evidencia != (execucao.Evidencia{IntencaoSHA256: hashIntencao, Desfecho: execucao.Aplicado, ProvaSHA256: hashProva}) {
			t.Fatalf("Desfecho %d não vinculado à observação independente: %+v", versao, r)
		}
		status(0, fmt.Sprintf(`{"versao":1,"resultado":"sem_pendencia_no_recorte","autoriza_mutacao":false,"encerradas_no_recorte":%d,"pendencias":[]}`, i+1))
		atual, err := os.Stat(lock)
		precisaRetomada(t, err)
		if !os.SameFile(inode, atual) || !bytes.Equal(lerDisparo(t, filepath.Join(q.efeito, "efeitos")), efeitos) {
			t.Fatalf("Disparo %d não encerrou com a trava e os efeitos esperados.", versao)
		}
		precisaRetomada(t, syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB))
		precisaRetomada(t, syscall.Flock(int(f.Fd()), syscall.LOCK_UN))
		t.Logf("Disparo %d aplicado; ELF=%x operação=%s intenção=%s prova=%s dev=%d inode=%d; concorrente recusado.",
			versao, sha256.Sum256(p.Binario), operacao, hashIntencao, hashProva, atual.Sys().(*syscall.Stat_t).Dev, atual.Sys().(*syscall.Stat_t).Ino)
	}
	if len(registros) != 4 {
		t.Fatal("Os disparos não geraram dois pares distintos de intenção e desfecho.")
	}
	for caminho, anterior := range registros {
		if !bytes.Equal(lerDisparo(t, caminho), anterior) {
			t.Fatal("O ciclo seguinte reescreveu o journal anterior.")
		}
	}
}

func executarDisparoQA(t *testing.T, ctx context.Context, q ambienteRetomada, motor string, versao uint64, observar func()) {
	t.Helper()
	cmd := q.comando(ctx, motor, "ensaio-disparo")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.StdoutPipe()
	precisaRetomada(t, err)
	stdin, err := cmd.StdinPipe()
	precisaRetomada(t, err)
	defer stdin.Close()
	precisaRetomada(t, cmd.Start())
	esperou := false
	defer func() {
		if !esperou {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	}()
	saida := bufio.NewReader(stdout)
	linha, err := saida.ReadSlice('\n')
	if err != nil || string(linha) != "aplicador em curso\n" {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		esperou = true
		t.Fatalf("Geração %d não executou o disparo: %q / %v (%s)", versao, linha, err, stderr.String())
	}
	observar()
	_, err = io.WriteString(stdin, "+")
	precisaRetomada(t, err)
	resto, err := io.ReadAll(io.LimitReader(saida, 256))
	precisaRetomada(t, err)
	err = cmd.Wait()
	esperou = true
	if err != nil || ctx.Err() != nil || stderr.Len() != 0 || string(resto) != fmt.Sprintf("%d aplicado\n", versao) {
		t.Fatalf("Geração %d não concluiu: %v / %q (%s)", versao, err, resto, stderr.String())
	}
}

func lerDisparo(t *testing.T, caminho string) []byte {
	t.Helper()
	b, err := os.ReadFile(caminho)
	precisaRetomada(t, err)
	return b
}

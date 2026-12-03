//go:build integration

// Publica somente marcos conhecidos da saída do ator da rodada de DDL.
package compose

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"slices"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

var etapasAtorRodadaQA = []string{
	"pedido-emissao-iniciado", "pedido-emissao-enviado", "pedido-emissao-recusado", "resposta-emissao-lida", "resposta-emissao-recusada",
	"envelope-emissao-decodificado", "envelope-emissao-recusado", "vinculo-atualizacao-conferido", "vinculo-atualizacao-recusado",
	"atualizacao-entrada-indisponivel", "atualizacao-qualificacao-nao-confirmada", "atualizacao-intencao-pendente",
	"atualizacao-prova-da-transicao-nao-confirmada", "atualizacao-destino-da-migracao-divergente", "atualizacao-legado-nao-confirmado",
	"atualizacao-nao-confirmada", "atualizacao-confirmada", "coordenador-retornou-erro", "fixacao-confirmada",
}

// RegistrarMarcoAtorRodadaQA não escreve dados da rodada nem decide efeitos.
func RegistrarMarcoAtorRodadaQA(m string) {
	if slices.Contains(etapasAtorRodadaQA, m) {
		registrarCadeiaQA("ator."+m, true)
	}
}

func canalSaidaAtorRodadaQA(prova *bytes.Buffer, log io.Writer) (io.Writer, io.Writer) {
	etapas := []string{"recuperacao.vinculo_receptor", "recuperacao.reler_massa", "recuperacao.testemunha_confere"}
	for _, m := range etapasAtorRodadaQA {
		etapas = append(etapas, "ator."+m)
	}
	return limiteComMaxQA{prova, 4096}, novaTrilhaFilhoCadeiaQA(log, etapas)
}

func TestTrilhaAtorRodadaPrimeiroPai(t *testing.T) {
	var prova, publica bytes.Buffer
	aceite, trilha := canalSaidaAtorRodadaQA(&prova, &publica)
	marco := linhaTrilhaCadeiaQA("ator.resposta-emissao-lida", true)
	ruido := append(bytes.Repeat([]byte{'x'}, 8192), []byte(marco)...)
	if n, err := trilha.Write(ruido); err != nil || n != len(ruido) || publica.Len() != 0 {
		t.Fatal("linha longa contaminou a trilha")
	}
	_, _ = trilha.Write([]byte(marco[:15]))
	_, _ = trilha.Write([]byte(marco[15:] + marco + linhaTrilhaCadeiaQA("referencia.publicacao", true)))
	pass := []byte("--- PASS: " + testeAtorRodadaPrimeiroPaiQA + " (0.01s)\n")
	stdout := append(bytes.Repeat([]byte{' '}, 4096-len(pass)), pass...)
	if n, err := aceite.Write(stdout); err != nil || n != 4096 || !bytes.Equal(stdout, prova.Bytes()) || publica.String() != marco {
		t.Fatal("a trilha deve preservar o orçamento e os bytes do aceite, sem publicar ruído")
	}
}

func TestTrilhaCgroupDistingueQuadroVazioDeEOF(t *testing.T) {
	pai, filho, err := parAtorPrimeiroPaiQA()
	if err != nil {
		t.Fatal("canal de teste indisponível")
	}
	defer pai.Close()
	defer filho.Close()
	if err := pai.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal("prazo da sonda indisponível")
	}
	if n, err := syscall.SendmsgN(int(filho.Fd()), nil, nil, nil, 0); err != nil || n != 0 {
		t.Fatal("quadro vazio não enviado")
	}
	_, _, _, err = lerQuadroRetencaoCgroupQA(pai)
	if !errors.Is(err, errCgroupQA) || motivoCanalCgroupQA(err) != "quadro_invalido" {
		t.Fatal("quadro vazio autenticado classificado como fim do canal")
	}
	if err := filho.Close(); err != nil {
		t.Fatal("fechamento do par indisponível")
	}
	_, _, _, err = lerQuadroRetencaoCgroupQA(pai)
	if !errors.Is(err, io.EOF) || motivoCanalCgroupQA(err) != "fim_do_canal" {
		t.Fatal("fechamento limpo não identificado")
	}
}

func TestTrilhaEmissaoRodadaPrimeiroPai(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Skip("canal de teste exige UID e GID do sandbox")
	}
	for _, c := range []struct {
		nome, finalBroker, finalAtor string
		grande, invalido             bool
	}{
		{"resposta_nominal", "resposta-emissao-enviada", "envelope-emissao-decodificado", false, false},
		{"limite_do_supervisor", "resposta-emissao-nao-admitida", "resposta-emissao-recusada", true, false},
		{"envelope_invalido_no_ator", "resposta-inerte-enviada", "envelope-emissao-recusado", false, true},
	} {
		t.Run(c.nome, func(t *testing.T) {
			ctx, cancelar := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancelar()
			pai, fd, err := parAtorPrimeiroPaiQA()
			if err != nil {
				t.Fatal("par privado indisponível")
			}
			defer pai.Close()
			filho, err := abrirCanalAtorQA(fd)
			_ = fd.Close()
			if err != nil {
				t.Fatal("lado do ator indisponível")
			}
			defer filho.Close()
			var ator, broker []string
			a := executorAtorPrimeiroPaiQA{canal: filho, marcar: func(m string) { ator = append(ator, m) }}
			var s supervisorPartidaPrimeiroPaiQA
			s.marcar = func(m string) { broker = append(broker, m) }
			s.conferirSocket = func(context.Context, observacao.SocketEsperado) error { return nil }
			s.emitir = func(context.Context, int32, MaterialCanalPrimeiroPaiQA) (Emissao, error) {
				b := []byte("envelope inerte")
				if c.grande {
					b = make([]byte, limiteRetratoAtorQA)
				}
				sig := make([]byte, 64)
				return Emissao{Prova: b, Assinatura: sig, Recibo: autoridade.Pacote{Manifesto: []byte("recibo inerte"), Assinatura: sig}}, nil
			}
			fim := make(chan error, 1)
			go func() {
				defer pai.Close()
				prazo, _ := ctx.Deadline()
				_ = pai.SetDeadline(prazo)
				q, pid, err := receberAtorQA(pai, uidAtorSocketQA)
				if err == nil && c.invalido {
					_, err = pai.Write([]byte(`{"sintetico":true}`))
					s.marco("resposta-inerte-enviada")
				} else if err == nil {
					err = s.responderPreparo(ctx, pai, pid, q)
				}
				fim <- err
			}()
			_, _, errAtor := a.pedirEmissao(ctx, MaterialCanalPrimeiroPaiQA{})
			errBroker := <-fim
			if (c.grande || c.invalido) != errors.Is(errAtor, errAtorPrimeiroPaiQA) || (errBroker != nil) != c.grande ||
				len(ator) == 0 || len(broker) == 0 || ator[len(ator)-1] != c.finalAtor || broker[len(broker)-1] != c.finalBroker {
				t.Fatalf("trilhas divergentes: ator=%v supervisor=%v", ator, broker)
			}
			t.Logf("ator: %v; supervisor: %v", ator, broker)
		})
	}
}

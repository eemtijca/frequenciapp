// Exercita a qualificação, o consumo e a recusa de replay no adaptador Compose.
package compose

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

func (e *ensaio) qualificar(t *testing.T, epoca, seq uint64, mudar func(*autoridade.Manifesto)) {
	t.Helper()
	p, v := e.p, e.p.Plano.Dados()
	_, digest, _ := strings.Cut(v.Referencia, "@")
	imagem := autoridade.Imagem{Referencia: v.Referencia, Indice: digest, Manifesto: "sha256:" + id("b"), Config: "sha256:" + id("c"), ID: e.prova.Evidencia.ImagemAlvoID}
	semente := sha256.Sum256([]byte("qualificador independente sintético"))
	chave := ed25519.NewKeyFromSeed(semente[:])
	agora := time.Now().Unix()
	m := autoridade.Manifesto{Formato: 1, Papel: "qualificacao-app", Aplicativo: "eemtijca/frequenciapp", Epoca: epoca, Sequencia: seq,
		EmitidaEm: agora - 1, ExpiraEm: agora + 120,
		Vinculo: autoridade.Vinculo{AlvoOperacional: p.AlvoOperacional, Base: v.Base, Alvo: v.Alvo, ImagemBaseID: p.AppBase.ImagemID,
			ImagemAlvo: imagem, ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo,
			PerfilSHA256: id("f"), PlanoSHA256: id("e"), BackupSHA256: id("d")},
		Lote: autoridade.Lote{Anteriores: []autoridade.Migracao{{Nome: migracaoSintetica, SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(sqlSintetico)))}},
			Novas: []autoridade.Migracao{}}, Ensaios: autoridade.Ensaios{App: true}}
	if mudar != nil {
		mudar(&m)
	}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	s, err := chave.Sign(nil, b, &ed25519.Options{Context: "frequenciapp/qualificacao-app/v1"})
	if err != nil {
		t.Fatal(err)
	}
	e.p.Qualificacao = implantacao.Qualificacao{
		Politica: autoridade.Politica{ChavePublica: chave.Public().(ed25519.PublicKey), Epoca: epoca, ValidadeMaxima: 5 * time.Minute},
		Pacote:   autoridade.Pacote{Manifesto: b, Assinatura: s}, ImagemAlvo: imagem, PerfilSHA256: id("f"), PlanoSHA256: id("e"), BackupSHA256: id("d"),
	}
}

func TestQualificacaoDivergenteNaoCriaIntencao(t *testing.T) {
	for nome, mudar := range map[string]func(*autoridade.Manifesto){
		"alvo operacional":  func(m *autoridade.Manifesto) { m.Vinculo.AlvoOperacional = id("4") },
		"revisão candidata": func(m *autoridade.Manifesto) { m.Vinculo.Alvo = strings.Repeat("c", 40) },
		"época":             func(m *autoridade.Manifesto) { m.Epoca++ },
		"imagem OCI":        func(m *autoridade.Manifesto) { m.Vinculo.ImagemAlvo.Config = "sha256:" + id("1") },
		"imagem no daemon":  func(m *autoridade.Manifesto) { m.Vinculo.ImagemAlvo.ID = "sha256:" + id("1") },
		"modelo":            func(m *autoridade.Manifesto) { m.Vinculo.ModeloAlvoSHA256 = id("2") },
		"perfil":            func(m *autoridade.Manifesto) { m.Vinculo.PerfilSHA256 = id("2") },
		"plano omitido":     func(m *autoridade.Manifesto) { m.Vinculo.PlanoSHA256 = "" },
		"backup omitido":    func(m *autoridade.Manifesto) { m.Vinculo.BackupSHA256 = "" },
		"histórico":         func(m *autoridade.Manifesto) { m.Lote.Anteriores[0].SHA256 = id("0") },
		"novas nulo":        func(m *autoridade.Manifesto) { m.Lote.Novas = nil },
		"novas de fato": func(m *autoridade.Manifesto) {
			m.Lote.Novas = []autoridade.Migracao{{Nome: "20260913000000_sintetica", SHA256: id("e")}}
			m.Ensaios.Migracoes = true
		},
		"ensaio ausente": func(m *autoridade.Manifesto) { m.Ensaios.App = false },
		"expiração":      func(m *autoridade.Manifesto) { m.ExpiraEm = time.Now().Unix() },
		"emissão futura": func(m *autoridade.Manifesto) { m.EmitidaEm = time.Now().Unix() + 60 },
	} {
		t.Run(nome, func(t *testing.T) {
			e := prepararEnsaio(t)
			e.qualificar(t, 2, 7, mudar)
			r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil))
			if r != (implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "qualificacao_nao_confirmada"}) || e.partidas != 0 {
				t.Fatalf("recibo divergente alcançou a partida: %+v", r)
			}
			e.exigirJournal(t, 0, false)
		})
	}
}

func TestQualificacaoRevalidadaDepoisDoRetratoSobATrava(t *testing.T) {
	e := prepararEnsaio(t)
	fim := time.Now().Truncate(time.Second).Add(2 * time.Second)
	e.qualificar(t, 2, 7, func(m *autoridade.Manifesto) { m.ExpiraEm = fim.Unix() })
	r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, func(retratoapp.Esperado) error {
		// O recibo, vigente ao entrar, expira enquanto o retrato está em curso.
		time.Sleep(time.Until(fim))
		return nil
	}))
	if r.Motivo != "qualificacao_nao_confirmada" || e.observacoes != 1 || e.partidas != 0 {
		t.Fatalf("a vigência não foi conferida após o retrato: %+v", r)
	}
	e.exigirJournal(t, 0, false)
}

func (e *ensaio) reabrir(t *testing.T) {
	t.Helper()
	m, err := execucao.Abrir(e.cfgMotor)
	if err != nil {
		t.Fatal(err)
	}
	e.motor = m
}

func (e *ensaio) exigirConsumoAntesDoCompose(t *testing.T, epoca, seq uint64) {
	t.Helper()
	arq, err := os.Open(e.trava)
	if err != nil {
		t.Fatal(err)
	}
	defer arq.Close()
	if err := syscall.Flock(int(arq.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
		t.Fatal("partida fora da trava que protege o consumo")
	}
	e.exigirJournal(t, 1, false)
	itens, err := os.ReadDir(e.journal)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range itens {
		if !item.IsDir() {
			continue
		}
		b, err := os.ReadFile(filepath.Join(e.journal, item.Name(), "intencao.json"))
		var i struct {
			Qualificacao struct {
				Epoca, Sequencia                uint64
				ManifestoSHA256, AnteriorSHA256 string
			}
		}
		if err != nil || json.Unmarshal(b, &i) != nil || i.Qualificacao.Epoca != epoca || i.Qualificacao.Sequencia != seq ||
			i.Qualificacao.ManifestoSHA256 != fmt.Sprintf("%x", sha256.Sum256(e.p.Qualificacao.Pacote.Manifesto)) ||
			i.Qualificacao.AnteriorSHA256 != e.cfgMotor.AncoraQualificacaoSHA256 || strings.Contains(string(b), "registry.example.net") {
			t.Fatal("consumo não consta na intenção antes da partida, ou expõe os dados do recibo")
		}
		return
	}
	t.Fatal("intenção não encontrada")
}

func TestConsumoPersisteAposComposeERetomadaSemEfeito(t *testing.T) {
	for _, incerta := range []bool{false, true} {
		t.Run(fmt.Sprintf("incerta=%t", incerta), func(t *testing.T) {
			e := prepararEnsaio(t)
			executor := e.c.Executor.(*executorPrivado)
			partir := executor.executar
			executor.executar = func(ctx context.Context, cmd *exec.Cmd) error {
				e.exigirConsumoAntesDoCompose(t, 2, 7)
				if err := partir(ctx, cmd); err != nil {
					return err
				}
				if incerta {
					return errors.New("resposta perdida no cliente sintético")
				}
				return nil
			}
			r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil))
			e.reabrir(t)
			if incerta {
				if r.Estado != implantacao.Inconclusivo || e.partidas != 1 {
					t.Fatalf("a falha perdeu a tentativa: %+v", r)
				}
				if r = implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil)); r.Motivo != "intencao_pendente" || e.partidas != 1 || e.observacoes != 1 {
					t.Fatalf("houve repetição antes da conciliação: %+v", r)
				}
				_, err := e.motor.Retomar(t.Context(), func(_ context.Context, op execucao.Tentativa) (execucao.Evidencia, error) {
					if op.Qualificacao.Sequencia != 7 || op.Qualificacao.Epoca != 2 {
						t.Fatal("retomada perdeu o consumo")
					}
					// O executor da fixture não abriu o Compose real nem deixou um filho vivo.
					return execucao.Evidencia{IntencaoSHA256: op.IntencaoSHA256, ProvaSHA256: id("1"), Desfecho: execucao.SemEfeito}, nil
				})
				if err != nil {
					t.Fatal(err)
				}
			} else if r.Estado != implantacao.Confirmado || e.partidas != 1 {
				t.Fatalf("controle não confirmou: %+v", r)
			}
			e.exigirJournal(t, 1, true)
			e.reabrir(t)
			// A mesma base torna-se observável de novo. É o piso, não uma base
			// divergente, que deve bloquear esta segunda solicitação.
			e.partidas = 0
			for indice, tentativa := range []struct {
				epoca, sequencia uint64
				motivo           string
			}{
				{2, 7, "qualificacao_ja_consumida"}, {2, 6, "qualificacao_ja_consumida"}, {1, 8, "qualificacao_nao_confirmada"},
			} {
				if indice != 0 {
					e.qualificar(t, tentativa.epoca, tentativa.sequencia, nil)
				}
				r = implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil))
				if r.Estado != implantacao.Deferido || e.partidas != 0 || r.Motivo != tentativa.motivo {
					t.Fatalf("piso não sobreviveu à reabertura: %+v, partidas %d", r, e.partidas)
				}
			}
			e.exigirJournal(t, 1, true)
		})
	}
}

func TestRotacaoPreservaCadeiaENaoReiniciaEpocaAnterior(t *testing.T) {
	e := prepararEnsaio(t)
	partidas := 0
	e.c.Executor.(*executorPrivado).executar = func(context.Context, *exec.Cmd) error {
		partidas++
		e.partidas++
		return nil
	}
	for _, recibo := range []struct{ epoca, sequencia uint64 }{{2, 7}, {2, 10}, {3, 1}} {
		e.reabrir(t)
		e.partidas = 0
		e.qualificar(t, recibo.epoca, recibo.sequencia, nil)
		if r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil)); r.Estado != implantacao.Confirmado {
			t.Fatalf("sequência crescente recusada: %+v", r)
		}
	}
	e.reabrir(t)
	e.partidas = 0
	e.qualificar(t, 2, 11, nil)
	if r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil)); r.Estado != implantacao.Deferido || partidas != 3 {
		t.Fatalf("época anterior voltou a autorizar Compose: %+v", r)
	}
	// Oculta o primeiro elo. O restante não pode ser tratado como um journal novo.
	itens, err := os.ReadDir(e.journal)
	if err != nil || len(itens) != 4 {
		t.Fatalf("estado da prova incompleto: %v, %v", itens, err)
	}
	oculto := false
	for _, item := range itens {
		if !item.IsDir() {
			continue
		}
		dir := filepath.Join(e.journal, item.Name())
		b, err := os.ReadFile(filepath.Join(dir, "intencao.json"))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), `"epoca":2,"sequencia":7`) {
			if err := os.Rename(dir, filepath.Join(filepath.Dir(e.journal), "elo-oculto")); err != nil {
				t.Fatal(err)
			}
			oculto = true
		}
	}
	if !oculto {
		t.Fatal("primeiro elo não encontrado")
	}
	e.reabrir(t)
	e.qualificar(t, 3, 2, nil)
	if r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil)); r.Motivo != "journal_indisponivel" || partidas != 3 {
		t.Fatalf("cadeia incompleta não bloqueou Compose: %+v", r)
	}
}

func TestAncoraAusenteNaoReinicializaEstado(t *testing.T) {
	e := prepararEnsaio(t)
	if err := os.Remove(filepath.Join(e.journal, "ancora-qualificacao")); err != nil {
		t.Fatal(err)
	}
	e.reabrir(t)
	r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil))
	if r.Motivo != "journal_indisponivel" || e.partidas != 0 || e.observacoes != 0 {
		t.Fatalf("ausência da âncora aceitou um piso vazio: %+v", r)
	}
	e.exigirJournal(t, 0, false)
}

func TestAtualizacaoGenericaNaoContornaQualificacaoAdotada(t *testing.T) {
	e := prepararEnsaio(t)
	aplicar := func(context.Context, execucao.Tentativa) error {
		t.Fatal("atualização genérica contornou a qualificação")
		return nil
	}
	observar := func(context.Context, execucao.Tentativa) (execucao.Evidencia, error) {
		t.Fatal("desfecho sem qualificação")
		return execucao.Evidencia{}, nil
	}
	p := execucao.Pedido{Acao: execucao.Atualizar, PlanoSHA256: id("f")}
	if _, err := e.motor.Executar(t.Context(), p, aplicar, observar); !errors.Is(err, execucao.ErrQualificacao) {
		t.Fatalf("recusa ausente ou divergente: %v", err)
	}
	e.exigirJournal(t, 0, false)
}

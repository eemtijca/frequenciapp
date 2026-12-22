// Regressões da quinta revisão: recibo durável da subida, reuso no rollback e revalidação após SIM.
package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func cenarioRollbackReutilizadoInterrompido(t *testing.T) (*cenarioAtualizacao, *registroAtualizacao) {
	t.Helper()
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.appStartedAt = "2026-01-01T00:00:00Z"
	var exec *executorSubidaControlada
	exec = &executorSubidaControlada{
		executorAtualizacaoFalso: c.ex,
		aoSubir: func(servico string, _ Comando) (bool, error) {
			if servico != "app" {
				return false, nil
			}
			if len(exec.subidas) == 1 {
				return true, &erroExecucao{nome: "docker", err: io.ErrUnexpectedEOF, semInicio: true}
			}
			return true, &erroExecucao{nome: "docker", err: io.ErrUnexpectedEOF}
		},
	}
	_, err := comandoAtualizarAplicar(t.Context(), exec, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil {
		t.Fatal(err)
	}
	if reg.Estado != estadoTransacaoBloqueada || reg.Fase != faseRollbackAppIniciada || reg.Subida == nil {
		t.Fatalf("a fixture não deixou o rollback em voo: %+v", reg)
	}
	if reg.Subida.Tentativa == "" || reg.Subida.Servico != "app" {
		t.Fatalf("a tentativa de rollback não ficou vinculada: %+v", reg.Subida)
	}
	return c, reg
}

func escreverReciboSubidaTeste(t *testing.T, cfg *config, reg *registroAtualizacao, alterar func(*reciboSubidaArquivo), modo os.FileMode) string {
	t.Helper()
	statusZero := 0
	recibo := reciboSubidaArquivo{
		Esquema:   1,
		Transacao: reg.Id,
		Fase:      reg.Fase,
		Tentativa: reg.Subida.Tentativa,
		Servico:   reg.Subida.Servico,
		Status:    &statusZero,
	}
	if alterar != nil {
		alterar(&recibo)
	}
	dados, err := json.Marshal(recibo)
	if err != nil {
		t.Fatal(err)
	}
	caminho := caminhoReciboSubida(cfg, reg.Id, reg.Subida.Tentativa)
	escreverTeste(t, caminho, string(dados)+"\n", modo)
	return caminho
}

func TestReciboConclusivoAutorizaRollbackComMesmoID(t *testing.T) {
	c, reg := cenarioRollbackReutilizadoInterrompido(t)
	caminhoRegistro := caminhoEstadoAtualizacao(c.a.CFG)
	antes, err := os.ReadFile(caminhoRegistro)
	if err != nil {
		t.Fatal(err)
	}
	// Sem recibo, a instância anterior, ainda que saudável, mantém o bloqueio.
	_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "estado_incerto" {
		t.Fatalf("a instância sem recibo liberou o rollback: %s", f.motivo)
	}
	depois, err := os.ReadFile(caminhoRegistro)
	if err != nil || !bytes.Equal(antes, depois) {
		t.Fatal("a recusa sem recibo alterou o registro")
	}

	escreverReciboSubidaTeste(t, c.a.CFG, reg, nil, 0o600)
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil {
		t.Fatalf("o recibo conclusivo não liberou o rollback reutilizado: %v", err)
	}
	if !resp.Ok || resp.Dados["classificacao"] != "abortada_sem_efeito" {
		t.Fatalf("classificação inesperada após recibo: %+v", resp.Dados)
	}
	final, _, err := lerRegistroAtualizacao(caminhoRegistro)
	if err != nil || final.Estado != estadoTransacaoConciliada ||
		final.Decisao != "abortada_sem_efeito" || final.Fase != faseSubidaEncerrada {
		t.Fatalf("desfecho do rollback reutilizado inesperado: %+v, %v", final, err)
	}
}

func valorStatusTeste(valor int) *int {
	return &valor
}

func TestReciboAusenteInvalidoOuFalhoNaoAutorizaRollback(t *testing.T) {
	casos := []struct {
		nome    string
		alterar func(*reciboSubidaArquivo)
		modo    os.FileMode
		bruto   string
	}{
		{nome: "status_nao_zero", alterar: func(r *reciboSubidaArquivo) { r.Status = valorStatusTeste(1) }, modo: 0o600},
		{nome: "status_ausente", alterar: func(r *reciboSubidaArquivo) { r.Status = nil }, modo: 0o600},
		{nome: "fase_divergente", alterar: func(r *reciboSubidaArquivo) { r.Fase = faseRollbackWorkerIniciada }, modo: 0o600},
		{nome: "servico_divergente", alterar: func(r *reciboSubidaArquivo) { r.Servico = "worker" }, modo: 0o600},
		{nome: "transacao_divergente", alterar: func(r *reciboSubidaArquivo) { r.Transacao = strings.Repeat("c", 32) }, modo: 0o600},
		{nome: "tentativa_divergente", alterar: func(r *reciboSubidaArquivo) { r.Tentativa = strings.Repeat("d", 32) }, modo: 0o600},
		{nome: "permissao_coletiva", modo: 0o644},
		{nome: "json_invalido", modo: 0o600, bruto: "{\"esquema\":1}\n"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			c, reg := cenarioRollbackReutilizadoInterrompido(t)
			caminho := caminhoReciboParaTeste(c.a.CFG, reg)
			if caso.bruto != "" {
				escreverTeste(t, caminho, caso.bruto, caso.modo)
			} else {
				escreverReciboSubidaTeste(t, c.a.CFG, reg, caso.alterar, caso.modo)
			}
			caminhoRegistro := caminhoEstadoAtualizacao(c.a.CFG)
			antes, err := os.ReadFile(caminhoRegistro)
			if err != nil {
				t.Fatal(err)
			}
			_, err = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
			f := exigirFalhaTeste(t, err, codigoRecusa)
			if f.motivo != "estado_incerto" {
				t.Fatalf("recibo inválido liberou o rollback: %s", f.motivo)
			}
			depois, err := os.ReadFile(caminhoRegistro)
			if err != nil || !bytes.Equal(antes, depois) {
				t.Fatal("a recusa do recibo inválido alterou o registro")
			}
		})
	}
}

func caminhoReciboParaTeste(cfg *config, reg *registroAtualizacao) string {
	return caminhoReciboSubida(cfg, reg.Id, reg.Subida.Tentativa)
}

func TestProvaDeSubidaExigePrecisaoNoMesmoSegundo(t *testing.T) {
	reg := &registroAtualizacao{
		Id:   strings.Repeat("a", 32),
		Fase: faseSubidaAppIniciada,
		Subida: &evidenciaSubida{
			Servico:    "app",
			IniciadaEm: "2026-01-01T00:00:00Z",
			Instancias: []instanciaSubida{{ID: strings.Repeat("b", 64), StartedAt: "2026-01-01T00:00:00Z"}},
		},
	}
	cfg := &config{}
	novo := &infoContainerDetalhado{infoContainer: infoContainer{ID: strings.Repeat("c", 64)}, StartedAt: "2026-01-01T00:00:00.500Z"}
	if _, ok := cfg.inicioComprovadoDaSubida(reg, "app", novo); ok {
		t.Fatal("início sem fração no mesmo segundo não pode comprovar a ordem")
	}
	novo.StartedAt = "2026-01-01T00:00:01Z"
	if _, ok := cfg.inicioComprovadoDaSubida(reg, "app", novo); !ok {
		t.Fatal("início em segundo posterior deveria comprovar a ordem")
	}
	reg.Subida.IniciadaEm = "2026-01-01T00:00:00.500Z"
	novo.StartedAt = "2026-01-01T00:00:00.500Z"
	if _, ok := cfg.inicioComprovadoDaSubida(reg, "app", novo); ok {
		t.Fatal("início igual à intenção não pode comprovar a ordem")
	}
}

func TestConciliarAceitaStartedAtAdiantadoSemRelogioDeParede(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico, c.ex.upIniciaCandidato = "app", true
	if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard); err == nil {
		t.Fatal("aplicar deveria bloquear")
	}
	c.ex.appStartedAt = time.Now().Add(24 * time.Hour).UTC().Format(time.RFC3339Nano)
	c.ex.appHealth = "healthy"
	resp, err := comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho, confirmar: true}, strings.NewReader(""), io.Discard)
	if err != nil || !resp.Ok || resp.Dados["classificacao"] != "aplicada_confirmada" {
		t.Fatalf("StartedAt adiantado estável não liberou a conciliação: %+v, %v", resp, err)
	}
}

type escritorComSinal struct {
	mu     sync.Mutex
	buf    bytes.Buffer
	alvo   string
	pronto chan struct{}
	once   sync.Once
}

func (w *escritorComSinal) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	n, err := w.buf.Write(p)
	if strings.Contains(w.buf.String(), w.alvo) {
		w.once.Do(func() { close(w.pronto) })
	}
	return n, err
}

func (w *escritorComSinal) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.buf.String()
}

func TestConciliarRevalidaEstadoDepoisDeSIM(t *testing.T) {
	for _, caso := range []string{"ledger", "partida", "oid_estavel", "oid_divergente", "oid_inconclusivo", "oid_saude_muda_na_consulta"} {
		t.Run(caso, func(t *testing.T) {
			c := cenarioReleaseAtualizacao(t, false)
			c.ex.falharUpServico, c.ex.upIniciaCandidato = "app", true
			if _, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
				config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
			}, strings.NewReader(""), io.Discard); err == nil {
				t.Fatal("aplicar deveria bloquear")
			}
			caminhoRegistro := caminhoEstadoAtualizacao(c.a.CFG)
			recuperada := strings.HasPrefix(caso, "oid_")
			if recuperada {
				reg, _, err := lerRegistroAtualizacao(caminhoRegistro)
				if err != nil {
					t.Fatal(err)
				}
				c.ex.appParado = true
				if resp, err := comandoBackup(t.Context(), c.ex, &opcoes{
					config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true,
				}, strings.NewReader(""), io.Discard); err != nil || !resp.Ok {
					t.Fatalf("backup da recuperação: %v", err)
				}
				registrarRestauracaoPreAtualizacaoTeste(t, c, reg, 100)
				if err := c.a.CFG.restaurarReferenciaImagemPersistente(reg); err != nil {
					t.Fatal(err)
				}
				if err := c.a.CFG.restaurarEstadoLauncher(reg.EstadoLauncherAnterior, reg.EstadoLauncherExistia); err != nil {
					t.Fatal(err)
				}
				c.ex.appParado = false
				c.ex.revisaoAtual = reg.Atual.Revisao
				c.ex.imagemIDAtual = reg.Atual.ImagemID
				c.ex.imagemRefAtual = reg.Atual.Imagem
				c.ex.ledgerVivo = append([]ledgerEntrada(nil), reg.LedgerAnterior...)
				c.ex.bancoVivoOID = "100"
			}
			antes, err := os.ReadFile(caminhoRegistro)
			if err != nil {
				t.Fatal(err)
			}
			master, slave := abrirTerminalTeste(t)
			escritor := &escritorComSinal{alvo: "Digite SIM", pronto: make(chan struct{})}
			fim := make(chan struct{})
			var resp resposta
			var errConciliar error
			go func() {
				resp, errConciliar = comandoAtualizarConciliar(t.Context(), c.ex, &opcoes{config: c.a.Caminho}, slave, escritor)
				close(fim)
			}()
			select {
			case <-escritor.pronto:
			case <-fim:
				t.Fatalf("a conciliação terminou sem mostrar a prévia: %v", errConciliar)
			case <-time.After(5 * time.Second):
				_ = master.Close()
				_ = slave.Close()
				t.Fatalf("o prompt de conciliação não apareceu: %s", escritor.String())
			}
			if recuperada && !strings.Contains(escritor.String(), "Classificação: recuperada") {
				t.Fatal("a prévia não reconheceu o banco restaurado")
			}
			c.ex.mu.Lock()
			switch caso {
			case "ledger":
				c.ex.ledgerVivo = append(c.ex.ledgerVivo, ledgerEntrada{
					Nome: "20261217000000_nova", Checksum: hashBytes([]byte("SELECT 2;\n")), Concluida: false,
				})
			case "partida":
				c.ex.appStartedAt = time.Now().UTC().Format(time.RFC3339Nano)
			case "oid_divergente":
				c.ex.bancoVivoOID = "101"
			case "oid_inconclusivo":
				c.ex.bancoVivoOID = "oid-invalido"
			case "oid_saude_muda_na_consulta":
				c.ex.appPerdeSaudeAoLerOID = true
			}
			c.ex.mu.Unlock()
			if _, err := master.Write([]byte("SIM\n")); err != nil {
				t.Fatal(err)
			}
			select {
			case <-fim:
			case <-time.After(5 * time.Second):
				t.Fatal("a conciliação não terminou depois do SIM")
			}
			if caso == "oid_estavel" {
				if errConciliar != nil || !resp.Ok || resp.Dados["classificacao"] != "recuperada" {
					t.Fatalf("o banco restaurado ainda em uso não foi conciliado: %+v, %v", resp, errConciliar)
				}
				return
			}
			if caso == "ledger" {
				f := exigirFalhaTeste(t, errConciliar, codigoRecusa)
				if f.motivo != "migracao_em_andamento" {
					t.Fatalf("motivo esperado migracao_em_andamento: %s", f.motivo)
				}
			} else {
				f := exigirFalhaTeste(t, errConciliar, codigoRecusa)
				if f.motivo != "estado_incerto" {
					t.Fatalf("motivo esperado estado_incerto: %s", f.motivo)
				}
				if caso == "oid_saude_muda_na_consulta" && !strings.Contains(f.mensagem, "a saúde do serviço da aplicação mudou") {
					t.Fatalf("a perda de saúde durante a leitura do OID não foi observada: %s", f.mensagem)
				}
			}
			if resp.Ok {
				t.Fatal("a conciliação não deveria responder sucesso depois da mudança")
			}
			depois, err := os.ReadFile(caminhoRegistro)
			if err != nil || !bytes.Equal(antes, depois) {
				t.Fatal("a recusa depois do SIM alterou o registro")
			}
		})
	}
}

func TestExecutorRealGravaReciboSubidaDuravel(t *testing.T) {
	dir := t.TempDir()
	novoComando := func(nome string, args []string, caminho string) Comando {
		return Comando{
			Nome: nome,
			Args: args,
			Dir:  dir,
			Recibo: &reciboSubida{
				Caminho:   caminho,
				Transacao: strings.Repeat("a", 32),
				Fase:      faseSubidaAppIniciada,
				Tentativa: strings.Repeat("b", 32),
				Servico:   "app",
			},
		}
	}
	caminho := dir + "/recibo-ok.json"
	var saida bytes.Buffer
	cmd := novoComando("/bin/sh", []string{"-c", "printf saida"}, caminho)
	cmd.Stdout = &saida
	if err := (executorReal{}).Executar(t.Context(), cmd); err != nil {
		t.Fatalf("execução com recibo: %v", err)
	}
	if saida.String() != "saida" {
		t.Fatalf("a saída do comando não foi preservada: %q", saida.String())
	}
	info, err := os.Lstat(caminho)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("modo do recibo: %v", info.Mode().Perm())
	}
	dados, err := os.ReadFile(caminho)
	if err != nil {
		t.Fatal(err)
	}
	var recibo reciboSubidaArquivo
	if err := json.Unmarshal(dados, &recibo); err != nil {
		t.Fatal(err)
	}
	if recibo.Esquema != 1 || recibo.Transacao != strings.Repeat("a", 32) ||
		recibo.Fase != faseSubidaAppIniciada || recibo.Tentativa != strings.Repeat("b", 32) ||
		recibo.Servico != "app" || recibo.Status == nil || *recibo.Status != 0 {
		t.Fatalf("recibo gravado inesperado: %+v", recibo)
	}

	caminhoFalha := dir + "/recibo-falha.json"
	err = (executorReal{}).Executar(t.Context(), novoComando("/bin/sh", []string{"-c", "exit 7"}, caminhoFalha))
	if err == nil {
		t.Fatal("o comando com falha deveria retornar erro")
	}
	dadosFalha, err := os.ReadFile(caminhoFalha)
	if err != nil {
		t.Fatal(err)
	}
	var reciboFalha reciboSubidaArquivo
	if err := json.Unmarshal(dadosFalha, &reciboFalha); err != nil {
		t.Fatal(err)
	}
	if reciboFalha.Status == nil || *reciboFalha.Status != 7 {
		t.Fatalf("status de falha não preservado: %+v", reciboFalha)
	}
}

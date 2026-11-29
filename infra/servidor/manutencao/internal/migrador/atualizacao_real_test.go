// Exercita a intenção composta com PostgreSQL real e partida Compose sintética.

//go:build migrador_pg17

package migrador_test

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

type runtimeComprometido struct {
	destino    migrador.Destino
	identidade migrador.Identidade
	observar   func() implantacao.Observacao
	partida    func(context.Context, implantacao.Partida) error
}

func (r runtimeComprometido) ConferirDestinoMigracao(_ context.Context, d migrador.Destino, i migrador.Identidade) error {
	if d != r.destino || i != r.identidade {
		return errors.New("destino fora da fixture")
	}
	return nil
}

func (r runtimeComprometido) Observar(context.Context, implantacao.Plano) (implantacao.Observacao, error) {
	return r.observar(), nil
}

func (r runtimeComprometido) ObservarAlvo(ctx context.Context, p implantacao.Plano) (implantacao.Observacao, error) {
	return r.Observar(ctx, p)
}

func (r runtimeComprometido) AplicarApp(ctx context.Context, p implantacao.Partida) error {
	return r.partida(ctx, p)
}

func ensaiarTrocaComMigracao(t *testing.T, fase string, mp migrador.Pedido, e migracaooperacional.Ensaio, plano migracaooperacional.Plano,
	motor *execucao.Motor, journal, travas, ancora string, politica autoridade.Politica, assinante ed25519.PrivateKey,
	sql func(string) string, dados, historico, efeitosAusentes string, restaurarCustodiado func(string)) {
	t.Helper()
	if fase == "confirmada" {
		for _, falha := range []string{"backup_indisponivel", "backup_alterado", "backup_encerrado", "backup_pin_errado", "autoridade_revogada"} {
			t.Run(falha, func(t *testing.T) {
				d, p := e.Destino, mp
				d.Banco = "qa_" + falha
				consultar := func(banco, q string) string {
					return comando(t, "psql", "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", d.Socket, "-p", strconv.Itoa(d.Porta), "-U", d.Usuario, "-d", banco, "-c", q)
				}
				consultar("postgres", "CREATE DATABASE "+d.Banco+" TEMPLATE "+e.Destino.Banco)
				defer consultar("postgres", "DROP DATABASE "+d.Banco)
				q := func(s string) string { return consultar(d.Banco, s) }
				p.Aprovacao.Identidade.Banco = d.Banco
				p.Aprovacao.Identidade.BancoOID = q("SELECT oid::text FROM pg_database WHERE datname=current_database()")
				executarTransicaoOperacional(t, d, p, q, dados, historico, efeitosAusentes, falha)
			})
		}
	}
	const projeto = "qa-composta"
	v := plano.Vinculo
	modelo := func(rev, imagem string) string {
		return `{"name":"qa-composta","services":{"db":{"image":"postgres:17"},"app":{"image":"` + imagem +
			`","command":["./docker/app/entrypoint.sh"],"environment":{"COMMIT_SHA":"` + rev +
			`","DATABASE_URL":"sintetico","MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false"},"networks":{"interna":null},` +
			`"healthcheck":{"test":["CMD","node","saude-qa"]},"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"]}},` +
			`"networks":{"interna":{"name":"qa-composta_interna","internal":true}}}`
	}
	p, err := implantacao.Preparar(implantacao.Configuracao{Projeto: projeto, Base: v.Base, Alvo: v.Alvo,
		BaseJSON: modelo(v.Base, "example.test/frequenciapp:base"), AlvoJSON: modelo(v.Alvo, v.ImagemAlvo.Referencia)})
	if err != nil {
		t.Fatal(err)
	}
	v.ModeloBaseSHA256, v.ModeloAlvoSHA256 = p.Dados().SHA256ModeloBase, p.Dados().SHA256ModeloAlvo
	plano.Vinculo = v
	const raiz = "prisma/migrations"
	base := lote.Inventario{Revisao: v.Base, Entradas: []lote.Entrada{{Caminho: raiz, Modo: "040000"}}}
	alvo := lote.Inventario{Revisao: v.Alvo, PrimeiroPai: "adfb05982a8074829203d30cfe9e3057454551e5", Entradas: []lote.Entrada{{Caminho: raiz, Modo: "040000"}}}
	for i, a := range mp.Arquivos {
		c := raiz + "/" + a.Nome
		itens := []lote.Entrada{{Caminho: c, Modo: "040000"}, {Caminho: c + "/migration.sql", Modo: "100644", Conteudo: a.SQL}}
		alvo.Entradas = append(alvo.Entradas, itens...)
		if i < len(mp.Aprovacao.Anteriores) {
			base.Entradas = append(base.Entradas, itens...)
		}
	}
	instancia := func(s string) implantacao.Instancia {
		return implantacao.Instancia{ID: hash(s), Inicio: "2026-11-27T00:00:00Z"}
	}
	i := implantacao.Identidade{Daemon: "engine-qa", Projeto: projeto, Banco: hash(mp.Aprovacao.Identidade.Banco),
		Redes: map[string]string{projeto + "_interna": hash("rede")}, Preservados: map[string]implantacao.Instancia{"db": instancia("db")}}
	app := implantacao.App{Instancia: instancia("base"), ImagemID: v.ImagemBaseID, Revisao: v.Base, RevisaoSaude: v.Base, SHA256Modelo: v.ModeloBaseSHA256, Saudavel: true}
	pedido := implantacao.Pedido{AlvoOperacional: v.AlvoOperacional, Plano: p, Identidade: i, AppBase: app, MigracoesBase: base, MigracoesAlvo: alvo,
		Evidencia:    implantacao.EvidenciaAtestada{Vinculo: p.Dados(), ImagemBaseID: v.ImagemBaseID, ImagemAlvoID: v.ImagemAlvo.ID},
		Qualificacao: implantacao.Qualificacao{Politica: politica, PerfilSHA256: v.PerfilSHA256, ImagemAlvo: v.ImagemAlvo}}
	provaConfig := hash("pins administrativos sinteticos do app")
	vinculo, err := implantacao.VinculoTransicao(pedido, plano, provaConfig)
	if err != nil {
		t.Fatal(err)
	}
	var expiraEm int64
	assinar := func(v autoridade.Vinculo) autoridade.Pacote {
		t.Helper()
		agora := time.Now()
		validade := 40 * time.Second
		if fase == "partida" && v == vinculo {
			validade = 12 * time.Second
		}
		expiraEm = agora.Add(validade).Unix()
		m := autoridade.Manifesto{Formato: autoridade.Formato, Papel: autoridade.Papel, Aplicativo: autoridade.Aplicativo, Epoca: 1, Sequencia: 1,
			EmitidaEm: agora.Add(-time.Second).Unix(), ExpiraEm: expiraEm, Vinculo: v, Ensaios: autoridade.Ensaios{App: true, Migracoes: true}}
		for _, a := range mp.Aprovacao.Anteriores {
			m.Lote.Anteriores = append(m.Lote.Anteriores, autoridade.Migracao(a))
		}
		for _, a := range mp.Aprovacao.Novas {
			m.Lote.Novas = append(m.Lote.Novas, autoridade.Migracao(a))
		}
		b, _ := json.Marshal(m)
		s, err := assinante.Sign(nil, b, &ed25519.Options{Context: autoridade.ContextoAssinatura})
		if err != nil {
			t.Fatal(err)
		}
		return autoridade.Pacote{Manifesto: b, Assinatura: s}
	}
	lerJournal := func() execucao.Retrato {
		t.Helper()
		r, err := execucao.InspecionarRetrato(journal, v.AlvoOperacional, ancora)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	lerHistorico := func() []lote.Registro {
		r := []lote.Registro{}
		for _, linha := range strings.Split(sql(historico), "\n") {
			partes := strings.Split(linha, "|")
			if len(partes) != 5 {
				t.Fatal("Histórico inválido na fixture.")
			}
			r = append(r, lote.Registro{Nome: partes[0], SHA256: partes[1], Completa: partes[2] == "t" && partes[3] == "t" && partes[4] == "1"})
		}
		return r
	}
	primeiros := lerHistorico()
	canario := sql(dados)
	var partidas int
	var operacao string
	var falhaInjetada, autoridadeRevogada, revogacaoObservada bool
	var observouAppFinal, conferiuPublicacao bool
	var pin, trocaCustodia string
	conferirPublicacao := func() {
		t.Helper()
		f, err := os.Open(filepath.Join(e.Custodia.Raiz, pin))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
			t.Fatalf("A trava do pin foi liberada antes da publicação: %v", err)
		}
		if lerJournal().Pendente != operacao {
			t.Fatal("A autoridade não foi conferida antes da escrita.")
		}
		conferiuPublicacao = true
	}
	if fase == "autoridade_revogada" || fase == "confirmada" || fase == "backup_alterado" {
		motor, err = execucao.Abrir(execucao.Configuracao{Alvo: v.AlvoOperacional, RaizTrava: travas, RaizJournal: journal, AncoraQualificacaoSHA256: ancora,
			ConferirLegado: func(context.Context) (string, error) {
				if fase == "confirmada" && observouAppFinal {
					conferirPublicacao()
				}
				if fase == "backup_alterado" && trocaCustodia != "" {
					if _, err := os.Stat(filepath.Join(trocaCustodia, "adulterado")); err == nil {
						t.Error("A autoridade final foi consultada antes da releitura da cópia adulterada.")
					}
				}
				if autoridadeRevogada {
					revogacaoObservada = true
					return "", errors.New("autoridade revogada na fixture")
				}
				return v.AlvoOperacional, nil
			}})
		if err != nil {
			t.Fatal(err)
		}
	}
	retrato := func() implantacao.Observacao {
		f, err := os.Open(filepath.Join(travas, "operacoes-"+v.AlvoOperacional+".lock"))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
			t.Fatalf("Observou fora da trava: %v", err)
		}
		if pendente := lerJournal().Pendente; pendente != "" {
			if operacao != "" && pendente != operacao {
				t.Fatal("A operação mudou entre as fases.")
			}
			if operacao == "" {
				if !reflect.DeepEqual(lerHistorico(), primeiros) {
					t.Fatal("DDL ocorreu antes da intenção.")
				}
			}
			operacao = pendente
		}
		a, h := app, lerHistorico()
		if a.Revisao == v.Alvo {
			observouAppFinal = true
		}
		if !falhaInjetada && operacao != "" {
			switch {
			case fase == "backup_indisponivel" && reflect.DeepEqual(h, primeiros):
				falhaInjetada = true
			case fase == "autoridade_revogada" && len(h) == len(primeiros)+len(mp.Aprovacao.Novas):
				falhaInjetada, autoridadeRevogada = true, true
			}
		}
		if fase == "antes_da_partida" && len(h) > len(primeiros) {
			a.Inicio = "2026-11-27T00:01:00Z"
		}
		return implantacao.Observacao{Identidade: i, App: a, ImagemCandidataID: v.ImagemAlvo.ID, Historico: h}
	}
	runtime := runtimeComprometido{destino: e.Destino, identidade: mp.Aprovacao.Identidade, observar: retrato}
	runtime.partida = func(ctx context.Context, partida implantacao.Partida) error {
		partidas++
		pendente := lerJournal().Pendente
		h := lerHistorico()
		if pendente == "" || pendente != operacao || len(h) != len(primeiros)+len(mp.Aprovacao.Novas) || sql(dados) != canario || sql(efeitosAusentes) == "t" {
			t.Fatal("Partida não foi precedida pelo commit e pela mesma intenção.")
		}
		for pos, nova := range mp.Aprovacao.Novas {
			if h[len(primeiros)+pos] != (lote.Registro{Nome: nova.Nome, SHA256: nova.SHA256, Completa: true}) {
				t.Fatal("Sufixo SQL divergente.")
			}
		}
		if _, err := os.Lstat(filepath.Join(e.RaizAutorizacao, pendente, "autorizar")); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("Autorização do SQL ainda presente na partida.")
		}
		cmd, err := partida.ComandoCompose(ctx)
		if err != nil {
			t.Fatal(err)
		}
		stdin, err := io.ReadAll(cmd.Stdin)
		_, selado := p.Modelos()
		if err != nil || string(stdin) != selado || cmd.Args[len(cmd.Args)-1] != "app" || !strings.Contains(selado, `"MIGRAR_NA_PARTIDA":"false"`) {
			t.Fatal("Partida não recebeu só o app selado e sem migração na partida.")
		}
		app = implantacao.App{Instancia: instancia("alvo"), ImagemID: v.ImagemAlvo.ID, Revisao: v.Alvo, RevisaoSaude: v.Alvo, SHA256Modelo: v.ModeloAlvoSHA256, Saudavel: fase != "saude"}
		if fase == "partida" {
			return errors.New("interrupção após o commit do SQL")
		}
		return nil
	}
	e.Custodia.Solicitar = func(_ context.Context, vinculo custodiadigital.Vinculo) error {
		if operacao == "" || lerJournal().Pendente != operacao || !reflect.DeepEqual(lerHistorico(), primeiros) {
			t.Fatal("Custódia solicitada fora da fronteira durável antes do DDL.")
		}
		intencao := ler(t, filepath.Join(journal, operacao, "intencao.json"))
		var registro struct {
			Alvo   string
			Backup recuperacao.Vinculo
		}
		if json.Unmarshal([]byte(intencao), &registro) != nil || vinculo.Alvo != registro.Alvo || vinculo.ReciboSHA256 != registro.Backup.ReciboSHA256 || vinculo.IntencaoSHA256 != hash(intencao) {
			t.Fatal("Pedido ao custodiante não corresponde à intenção gravada.")
		}
		pin = vinculo.IntencaoSHA256
		if fase != "backup_indisponivel" {
			trocaCustodia = fixarCopiaDoEnsaio(t, e, vinculo, fase)
		}
		if fase == "confirmada" || fase == "partida" {
			if fase == "confirmada" {
				restaurarCustodiado(filepath.Join(e.Custodia.Raiz, pin))
			}
			if err := os.Rename(e.Backup.Diretorio, e.Backup.Diretorio+".retirada"); err != nil {
				t.Fatal(err)
			}
		}
		return nil
	}
	tr := implantacao.Transicao{Ensaio: e, Plano: plano}
	executar := func() implantacao.Resultado {
		return implantacao.ImplantarComMigracao(t.Context(), pedido, runtime, motor, tr, provaConfig)
	}
	pedido.Qualificacao.Pacote = assinar(plano.VinculoQualificacao())
	if r := executar(); r.Estado != implantacao.Deferido || lerJournal() != (execucao.Retrato{}) || sql(efeitosAusentes) != "t" {
		t.Fatalf("Assinatura da migração isolada utilizada na transição: %+v", r)
	}
	pedido.Qualificacao.Pacote = assinar(vinculo)
	if fase == "ddl" {
		sql(`CREATE INDEX trabalhos_mensal_aberto_uk ON series (nome);`)
	}
	r := executar()
	if fase == "backup_alterado" {
		if ler(t, filepath.Join(trocaCustodia, "adulterado")) != "alterado\n" {
			t.Fatal("Alteração da cópia não ocorreu durante o SQL.")
		}
		if !reflect.DeepEqual(lerHistorico(), primeiros) || sql(efeitosAusentes) != "t" {
			t.Fatal("Backup alterado antes do COMMIT não impediu a confirmação do DDL e do histórico.")
		}
		if _, err := os.Lstat(filepath.Join(e.RaizAutorizacao, operacao, "autorizar")); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("Autorização não revogada após a recusa do COMMIT.")
		}
	}
	var registro struct {
		Pedido       execucao.Pedido
		Backup       recuperacao.Vinculo
		Qualificacao execucao.ConsumoQualificacao
	}
	b := ler(t, filepath.Join(journal, operacao, "intencao.json"))
	if json.Unmarshal([]byte(b), &registro) != nil || registro.Pedido != (execucao.Pedido{Acao: execucao.AtualizarComMigracao, PlanoSHA256: vinculo.PlanoSHA256}) ||
		registro.Backup.DumpSHA256 != plano.Aprovacao.BackupSHA256 || registro.Backup.TestemunhoSHA256 != plano.TestemunhoSHA256 ||
		registro.Qualificacao.Sequencia != 1 || registro.Qualificacao.ManifestoSHA256 != hash(string(pedido.Qualificacao.Pacote.Manifesto)) {
		t.Fatal("O registro não vincula qualificação, plano e recuperação.")
	}
	if fase == "confirmada" {
		if !conferiuPublicacao {
			t.Fatal("Não houve conferência de autoridade sob custódia antes da publicação.")
		}
		var fim struct{ Evidencia execucao.Evidencia }
		if r.Estado != implantacao.Confirmado || partidas != 1 || lerJournal() != (execucao.Retrato{Encerradas: 1}) ||
			json.Unmarshal([]byte(ler(t, filepath.Join(journal, operacao, "desfecho.json"))), &fim) != nil ||
			fim.Evidencia.IntencaoSHA256 != hash(b) || fim.Evidencia.Desfecho != execucao.Aplicado {
			t.Fatalf("Transição não confirmada em uma tentativa: %+v", r)
		}
		return
	}
	motivos := map[string]string{"ddl": "migracao_nao_confirmada", "backup_indisponivel": "migracao_nao_confirmada", "backup_alterado": "migracao_nao_confirmada",
		"backup_encerrado": "migracao_nao_confirmada", "backup_pin_errado": "migracao_nao_confirmada",
		"antes_da_partida": "migracao_confirmada_troca_nao_confirmada", "autoridade_revogada": "migracao_confirmada_troca_nao_confirmada",
		"partida": "migracao_confirmada_troca_nao_confirmada", "saude": "estado_final_da_transicao_nao_confirmado"}
	partidasEsperadas := 0
	if fase == "partida" || fase == "saude" {
		partidasEsperadas = 1
	}
	semCommit := fase == "ddl" || fase == "backup_indisponivel" || fase == "backup_alterado" || fase == "backup_encerrado" || fase == "backup_pin_errado"
	if r.Estado != implantacao.Inconclusivo || r.Motivo != motivos[fase] || lerJournal() != (execucao.Retrato{Pendente: operacao}) ||
		partidas != partidasEsperadas || (sql(efeitosAusentes) == "t") != semCommit || sql(dados) != canario {
		t.Fatalf("Falha não preservou exatamente a fronteira atingida: %+v (%d partidas)", r, partidas)
	}
	if fase == "backup_indisponivel" || fase == "backup_encerrado" || fase == "backup_pin_errado" {
		entradas, err := os.ReadDir(e.RaizAutorizacao)
		if err != nil || len(entradas) != 0 || (fase == "backup_indisponivel" && !falhaInjetada) || !reflect.DeepEqual(lerHistorico(), primeiros) {
			t.Fatal("Perda do backup não impediu a autorização e a escrita SQL.")
		}
	}
	if fase == "autoridade_revogada" {
		h := lerHistorico()
		if !falhaInjetada || !revogacaoObservada || len(h) != len(primeiros)+len(mp.Aprovacao.Novas) {
			t.Fatal("A revogação não foi observada depois do commit e antes da partida.")
		}
		for pos, nova := range mp.Aprovacao.Novas {
			if h[len(primeiros)+pos] != (lote.Registro{Nome: nova.Nome, SHA256: nova.SHA256, Completa: true}) {
				t.Fatal("O lote confirmado não foi preservado.")
			}
		}
	}
	chave, custodiante, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	var conferirConciliacao bool
	cfg := execucao.Configuracao{Alvo: v.AlvoOperacional, RaizTrava: travas, RaizJournal: journal, AncoraQualificacaoSHA256: ancora,
		ChaveEncerramentoCompostoSHA256: hash(string(chave)), ConferirLegado: func(context.Context) (string, error) {
			if conferirConciliacao && observouAppFinal {
				conferirPublicacao()
			}
			return v.AlvoOperacional, nil
		}}
	reaberto, err := execucao.Abrir(cfg)
	if err != nil {
		t.Fatal(err)
	}
	motor = reaberto
	if r := executar(); r.Motivo != "intencao_pendente" || lerJournal() != (execucao.Retrato{Pendente: operacao}) {
		t.Fatalf("Pendência não bloqueou nova execução: %+v", r)
	}
	if _, err := motor.Retomar(t.Context(), func(context.Context, execucao.Tentativa) (execucao.Evidencia, error) {
		t.Fatal("Conclusão genérica recebeu uma intenção composta.")
		return execucao.Evidencia{}, nil
	}); !errors.Is(err, execucao.ErrIncerta) {
		t.Fatalf("Retomada genérica não recusada: %v", err)
	}
	if _, err := motor.RetomarMigracao(t.Context(), v.AlvoOperacional, v.Base, vinculo.PlanoSHA256,
		func(context.Context) (recuperacao.Comprovada, execucao.Observar, error) {
			t.Fatal("Só o banco não pode reconciliar a transição.")
			return recuperacao.Comprovada{}, nil, nil
		}); !errors.Is(err, execucao.ErrIncerta) {
		t.Fatalf("Retomada do SQL isolado não recusada: %v", err)
	}
	assinarFim := func(intencao string) []byte {
		t.Helper()
		s, err := custodiante.Sign(nil, []byte(intencao), &ed25519.Options{Context: execucao.ContextoEncerramentoComposto})
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	prosseguir := func(assinatura []byte) implantacao.Resultado {
		return implantacao.ConciliarComMigracao(t.Context(), pedido, runtime, motor, tr, provaConfig,
			execucao.EncerramentoComposto{Chave: chave, Assinatura: assinatura})
	}
	// O caminho não recebe uma qualificação renovada, mesmo após o vencimento.
	if fase != "partida" {
		pedido.Qualificacao.Pacote = autoridade.Pacote{}
	}
	hAntes, dadosAntes, efeitosAntes := sql(historico), sql(dados), sql(efeitosAusentes)
	fimCaminho := filepath.Join(journal, operacao, "desfecho.json")
	negada := func(assinatura []byte, motivo string) {
		t.Helper()
		r := prosseguir(assinatura)
		if _, err := os.Lstat(fimCaminho); !errors.Is(err, os.ErrNotExist) || r.Estado != implantacao.Inconclusivo || r.Motivo != motivo ||
			lerJournal() != (execucao.Retrato{Pendente: operacao}) {
			t.Fatalf("Evidência insuficiente não pode concluir: %+v, %v", r, err)
		}
	}
	negada(nil, "encerramento_dos_executores_nao_comprovado")
	negada(assinarFim(hash("outra intenção")), "encerramento_dos_executores_nao_comprovado")
	assinatura := assinarFim(hash(b))
	if fase == "partida" {
		pin := provaConfig
		provaConfig = hash("outra prova administrativa")
		negada(assinatura, "estado_composto_nao_comprovado")
		provaConfig = pin
		chaveOriginal := chave
		chave, _, err = ed25519.GenerateKey(nil)
		if err != nil {
			t.Fatal(err)
		}
		negada(assinatura, "encerramento_dos_executores_nao_comprovado")
		chave = chaveOriginal
		// Mesmo após a partida, não basta uma revisão saudável com revogação incerta.
		marcador := filepath.Join(e.RaizAutorizacao, operacao, "autorizar")
		if err := os.WriteFile(marcador, []byte("resíduo sintético"), 0600); err != nil {
			t.Fatal(err)
		}
		negada(assinatura, "estado_composto_nao_comprovado")
		if ler(t, marcador) != "resíduo sintético" {
			t.Fatal("A conciliação alterou o marcador residual.")
		}
		if err := os.Remove(marcador); err != nil {
			t.Fatal(err)
		}
		// Depois do vencimento, observa a partida ocorrida sem confiar no retorno.
		time.Sleep(time.Until(time.Unix(expiraEm, 0)))
		motor, err = execucao.Abrir(cfg)
		if err != nil {
			t.Fatal(err)
		}
		observouAppFinal, conferirConciliacao = false, true
		if r := prosseguir(assinatura); r.Estado != implantacao.Confirmado || !conferiuPublicacao || lerJournal() != (execucao.Retrato{Encerradas: 1}) {
			t.Fatalf("Não conciliou banco e app confirmados: %+v", r)
		}
		conferirConciliacao = false
		fimBytes := ler(t, fimCaminho)
		var fim struct{ Evidencia execucao.Evidencia }
		if json.Unmarshal([]byte(fimBytes), &fim) != nil || fim.Evidencia.IntencaoSHA256 != hash(b) || fim.Evidencia.Desfecho != execucao.Aplicado {
			t.Fatal("Desfecho não corresponde à intenção original.")
		}
		motor, err = execucao.Abrir(cfg)
		if err != nil {
			t.Fatal(err)
		}
		if r := prosseguir(assinatura); r.Motivo != "nenhuma_intencao_pendente" || ler(t, fimCaminho) != fimBytes ||
			lerJournal() != (execucao.Retrato{Encerradas: 1}) {
			t.Fatalf("Segunda conciliação alterou o desfecho: %+v", r)
		}
	} else {
		negada(assinatura, "estado_composto_nao_comprovado")
	}
	if partidas != partidasEsperadas || sql(historico) != hAntes || sql(dados) != dadosAntes || sql(efeitosAusentes) != efeitosAntes ||
		ler(t, filepath.Join(journal, operacao, "intencao.json")) != b {
		t.Fatal("A conciliação alterou banco, partidas ou a intenção consumida.")
	}
}

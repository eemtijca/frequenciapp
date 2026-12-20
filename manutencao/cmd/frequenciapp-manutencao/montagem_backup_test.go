// Contratos da guarda opt-in no backup e na atualização, sem serviços reais.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const uuidMontagemTeste = "4A9B-D1EC"

func configurarMontagemTeste(t *testing.T, a *ambienteTeste) (montagem, backup string) {
	t.Helper()
	montagem = filepath.Join(a.Dir, "volume de backup")
	backup = filepath.Join(montagem, "conjuntos")
	criarDiretorioTeste(t, backup, 0o700)
	a.Mapa["diretorioBackup"] = backup
	a.Mapa["montagemBackup"] = map[string]any{"diretorio": montagem, "uuid": uuidMontagemTeste}
	a.Mapa["remoto"] = ""
	a.Mapa["arquivoRclone"] = ""
	gravarMapaConfig(t, a.Caminho, a.Mapa)
	return montagem, backup
}

type executorMontagemTeste struct {
	Executor
	consultar   func(context.Context, Comando) error
	aposComando func(Comando) error
	rclone      func(context.Context, Comando) error
}

func (e executorMontagemTeste) Executar(ctx context.Context, c Comando) error {
	if c.Nome == "/usr/bin/findmnt" {
		return e.consultar(ctx, c)
	}
	if c.Nome == "rclone" && e.rclone != nil {
		return e.rclone(ctx, c)
	}
	if err := e.Executor.Executar(ctx, c); err != nil {
		return err
	}
	if e.aposComando != nil {
		return e.aposComando(c)
	}
	return nil
}

type linhaMontagemTeste struct {
	Alvo string `json:"target"`
	UUID any    `json:"uuid"`
	ID   int    `json:"id"`
}

func responderMontagemTeste(c Comando, registros ...linhaMontagemTeste) error {
	if len(registros) == 0 {
		_, err := io.WriteString(c.Stdout, `{"filesystems":[]}`)
		return err
	}
	return json.NewEncoder(c.Stdout).Encode(map[string]any{"filesystems": registros})
}

func idMontagemFixtureTeste(t *testing.T, caminho string) int {
	t.Helper()
	diretorio, err := os.Open(caminho)
	if err != nil {
		t.Fatal(err)
	}
	defer diretorio.Close()
	info, err := os.ReadFile(fmt.Sprintf("/proc/self/fdinfo/%d", diretorio.Fd()))
	if err != nil {
		t.Fatal(err)
	}
	for _, linha := range strings.Split(string(info), "\n") {
		var id int
		if _, err := fmt.Sscanf(linha, "mnt_id: %d", &id); err == nil && id > 0 {
			return id
		}
	}
	t.Fatal("o kernel não informou o ID da montagem da fixture")
	return 0
}

func exigirCaminhoAusenteMontagemTeste(t *testing.T, caminho string) {
	t.Helper()
	if _, err := os.Lstat(caminho); !os.IsNotExist(err) {
		t.Fatalf("caminho deveria continuar ausente: %s, erro: %v", caminho, err)
	}
}

func TestBackupMontagemAusenteRecusaSemEscrever(t *testing.T) {
	for _, modo := range []struct {
		nome    string
		simular bool
	}{{"backup", false}, {"simulação", true}} {
		t.Run(modo.nome, func(t *testing.T) {
			a := criarAmbienteTeste(t)
			_, backup := configurarMontagemTeste(t, a)
			// Sem montagem, nem o diretório que existia nela precisa aparecer.
			if modo.simular {
				if err := os.Remove(backup); err != nil {
					t.Fatal(err)
				}
			}
			ex := executorMontagemTeste{consultar: func(_ context.Context, c Comando) error {
				return responderMontagemTeste(c)
			}}
			_, err := comandoBackup(t.Context(), ex, &opcoes{config: a.Caminho, simular: modo.simular}, nil, io.Discard)
			if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "montagem_backup_ausente" {
				t.Fatalf("motivo: %s", f.motivo)
			}
			exigirCaminhoAusenteMontagemTeste(t, a.CFG.CaminhoTrava)
			exigirCaminhoAusenteMontagemTeste(t, a.CFG.DiretorioEstado)
			if modo.simular {
				exigirCaminhoAusenteMontagemTeste(t, backup)
			} else if entradas, err := os.ReadDir(backup); err != nil || len(entradas) != 0 {
				t.Fatalf("o diretório sem montagem deve ficar vazio: %v, %v", entradas, err)
			}
		})
	}
}

func TestBackupMontagemSomenteAceitaPontoUUIDEDestinoCorrespondentes(t *testing.T) {
	for _, caso := range []struct {
		nome, motivo string
		registros    func(linhaMontagemTeste) []linhaMontagemTeste
	}{
		{"UUID errado", "montagem_backup_uuid_divergente", func(l linhaMontagemTeste) []linhaMontagemTeste {
			l.UUID = "B102-ED0D"
			return []linhaMontagemTeste{l}
		}},
		{"UUID sem caixa equivalente", "montagem_backup_uuid_divergente", func(l linhaMontagemTeste) []linhaMontagemTeste {
			l.UUID = "4a9b-d1ec"
			return []linhaMontagemTeste{l}
		}},
		{"sem UUID", "montagem_backup_uuid_divergente", func(l linhaMontagemTeste) []linhaMontagemTeste {
			l.UUID = nil
			return []linhaMontagemTeste{l}
		}},
		{"UUID de outro ponto", "montagem_backup_ausente", func(l linhaMontagemTeste) []linhaMontagemTeste {
			l.Alvo = l.Alvo + "-outro"
			return []linhaMontagemTeste{l}
		}},
		{"backup em outra montagem", "montagem_backup_destino_divergente", func(l linhaMontagemTeste) []linhaMontagemTeste {
			l.ID++
			return []linhaMontagemTeste{l}
		}},
		{"dois montes sobrepostos", "montagem_backup_ambigua", func(l linhaMontagemTeste) []linhaMontagemTeste {
			outra := l
			outra.ID++
			return []linhaMontagemTeste{outra, l}
		}},
		{"montagem correta", "", func(l linhaMontagemTeste) []linhaMontagemTeste { return []linhaMontagemTeste{l} }},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			a := criarAmbienteTeste(t)
			montagem, backup := configurarMontagemTeste(t, a)
			linha := linhaMontagemTeste{Alvo: montagem, UUID: uuidMontagemTeste, ID: idMontagemFixtureTeste(t, backup)}
			ex := executorMontagemTeste{Executor: novoExecutorAtualizacaoFalso(), consultar: func(_ context.Context, c Comando) error {
				return responderMontagemTeste(c, caso.registros(linha)...)
			}}
			resp, err := comandoBackup(t.Context(), ex, &opcoes{config: a.Caminho}, nil, io.Discard)
			if caso.motivo != "" {
				if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != caso.motivo {
					t.Fatalf("motivo: %s, esperado %s", f.motivo, caso.motivo)
				}
				exigirCaminhoAusenteMontagemTeste(t, a.CFG.CaminhoTrava)
				exigirCaminhoAusenteMontagemTeste(t, a.CFG.DiretorioEstado)
				if entradas, err := os.ReadDir(backup); err != nil || len(entradas) != 0 {
					t.Fatalf("backup recusado deixou artefato em %s: %v, %v", backup, entradas, err)
				}
				return
			}
			nome, _ := resp.Dados["conjunto"].(string)
			if err != nil || !resp.Ok || nome == "" {
				t.Fatalf("backup na montagem correta: %+v, %v", resp, err)
			}
			verificado, err := comandoVerificar(t.Context(), executorVazio{}, &opcoes{config: a.Caminho, conjunto: nome}, io.Discard)
			if err != nil || !verificado.Ok {
				t.Fatalf("o backup na montagem correta não é verificável: %+v, %v", verificado, err)
			}
		})
	}
}

func TestBackupMontagemFalhaDaConsultaNaoRevelaDiagnostico(t *testing.T) {
	a := criarAmbienteTeste(t)
	configurarMontagemTeste(t, a)
	const marcador = "marcador_sintetico_privado"
	ex := executorMontagemTeste{consultar: func(ctx context.Context, c Comando) error {
		if _, temPrazo := ctx.Deadline(); !temPrazo {
			t.Fatal("a consulta à montagem não tem limite de tempo")
		}
		_, _ = io.WriteString(c.Stderr, marcador)
		return errors.New(marcador)
	}}
	var saida, stderr bytes.Buffer
	op := &opcoes{config: a.Caminho, comando: "backup", json: true, simular: true}
	resp, err := comandoBackup(t.Context(), ex, op, nil, &stderr)
	if status := finalizar(op, resp, err, &saida, &stderr); status != codigoOperacional || !strings.Contains(saida.String(), "falha_consulta_montagem_backup") {
		t.Fatalf("consulta inconclusiva deveria retornar erro operacional: %d, %s", status, &saida)
	}
	if strings.Contains(saida.String(), marcador) || stderr.Len() != 0 {
		t.Fatal("a consulta expôs diagnóstico interno")
	}
	exigirCaminhoAusenteMontagemTeste(t, a.CFG.CaminhoTrava)
	exigirCaminhoAusenteMontagemTeste(t, a.CFG.DiretorioEstado)
}

func TestBackupMontagemRevalidaAntesDePublicarNoDestinoTrocado(t *testing.T) {
	for _, fase := range []string{"durante a consulta do produtor", "após a cifra"} {
		t.Run(fase, func(t *testing.T) {
			a := criarAmbienteTeste(t)
			montagem, backup := configurarMontagemTeste(t, a)
			linha := linhaMontagemTeste{Alvo: montagem, UUID: uuidMontagemTeste, ID: idMontagemFixtureTeste(t, backup)}
			anterior := backup + "-anterior"
			trocou := false
			trocar := func() error {
				trocou = true
				if err := os.Rename(backup, anterior); err != nil {
					return err
				}
				return os.Mkdir(backup, 0o700)
			}
			ex := executorMontagemTeste{
				Executor: novoExecutorAtualizacaoFalso(),
				consultar: func(_ context.Context, c Comando) error {
					if fase == "durante a consulta do produtor" && !trocou {
						if _, err := os.Stat(caminhoPendencia(a.CFG)); err == nil {
							if err := trocar(); err != nil {
								return err
							}
						}
					}
					return responderMontagemTeste(c, linha)
				},
			}
			if fase == "após a cifra" {
				ex.aposComando = func(c Comando) error {
					if c.Nome == "age" {
						return trocar()
					}
					return nil
				}
			}
			_, err := comandoBackup(t.Context(), ex, &opcoes{config: a.Caminho}, nil, io.Discard)
			if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "montagem_backup_alterada" {
				t.Fatalf("motivo: %s", f.motivo)
			}
			for _, pasta := range []string{backup, anterior} {
				if entradas, err := os.ReadDir(pasta); err != nil || len(entradas) != 0 {
					t.Fatalf("a troca do destino deixou artefatos em %s: %v, %v", pasta, entradas, err)
				}
			}
			exigirCaminhoAusenteMontagemTeste(t, caminhoPendencia(a.CFG))
		})
	}
}

func TestAtualizarRecusaMontagemBackupAntesDosEfeitos(t *testing.T) {
	for _, modo := range []string{"aplicar", "automatico"} {
		t.Run(modo, func(t *testing.T) {
			c := cenarioReleaseAtualizacao(t, false)
			_, backup := configurarMontagemTeste(t, c.a)
			c.a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
			gravarMapaConfig(t, c.a.Caminho, c.a.Mapa)
			if err := os.Remove(c.a.CFG.CaminhoTrava); err != nil {
				t.Fatal(err)
			}
			if modo == "automatico" {
				// Sem imagem preparada, a automação tentaria prepará-la antes de aplicar.
				if err := os.Remove(caminhoPreparado(c.a.CFG)); err != nil {
					t.Fatal(err)
				}
			}
			pulls := c.ex.contarVerbo("pull")
			ex := executorMontagemTeste{Executor: c.ex, consultar: func(_ context.Context, cmd Comando) error {
				return responderMontagemTeste(cmd)
			}}
			op := &opcoes{config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash}
			var err error
			if modo == "automatico" {
				_, err = comandoAtualizarAutomatico(t.Context(), ex, op, io.Discard)
			} else {
				_, err = comandoAtualizarAplicar(t.Context(), ex, op, strings.NewReader(""), io.Discard)
			}
			if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "montagem_backup_ausente" {
				t.Fatalf("motivo: %s", f.motivo)
			}
			for _, caminho := range []string{c.a.CFG.CaminhoTrava, caminhoPendencia(c.a.CFG), caminhoTransacaoAtualizacao(c.a.CFG), caminhoEstadoAtualizacao(c.a.CFG)} {
				exigirCaminhoAusenteMontagemTeste(t, caminho)
			}
			if c.ex.revisaoAtual != c.base || c.ex.contarVerbo("pull") != pulls || c.ex.contemChamada("pg_dump") {
				t.Fatal("atualização produziu backup, preparou imagem ou aplicou sem montagem")
			}
			if entradas, err := os.ReadDir(backup); err != nil || len(entradas) != 0 {
				t.Fatalf("atualização recusada deixou artefato: %v, %v", entradas, err)
			}
		})
	}
}

func TestPrepararManualRespeitaMontagemBackup(t *testing.T) {
	for _, caso := range []struct {
		nome, reserva, motivo string
		optIn, montada, some  bool
	}{
		{nome: "montagem ausente", reserva: "0", optIn: true, motivo: "montagem_backup_ausente"},
		{nome: "reserva insuficiente", reserva: "18446744073709551615", optIn: true, montada: true, motivo: "espaco_backup_insuficiente"},
		{nome: "montagem some após fetch", reserva: "0", optIn: true, montada: true, some: true, motivo: "montagem_backup_ausente"},
		{nome: "montagem válida", reserva: "0", optIn: true, montada: true},
		{nome: "sem opt-in ignora reserva", reserva: "18446744073709551615"},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			a := criarAmbienteTeste(t)
			base, remoto := prepararRepoAtualizacao(t, a, "20261216000000_base")
			fixarRevisaoTeste(t, base)
			candidato := criarCommitCandidato(t, a.Dir, "app.txt", "candidata\n", "")
			gitTeste(t, remoto, "fetch", a.Dir, "refs/heads/main:refs/heads/main")
			montagem, backup := configurarMontagemTeste(t, a)
			if !caso.optIn {
				delete(a.Mapa, "montagemBackup")
			}
			a.Mapa["atualizacao"].(map[string]any)["canal"] = "main"
			recarregarConfigTeste(t, a)
			escreverTeste(t, a.CFG.ArquivoEnvOperacao, "BACKUP_ESPACO_MINIMO_MB='"+caso.reserva+"'\n", 0o600)
			fake := novoExecutorAtualizacaoFalso()
			fake.revisaoAtual = base
			fake.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
			fake.revisaoBuild = candidato
			fake.buildIDs["exemplo/frequenciapp:main-"+candidato[:12]] = "sha256:" + strings.Repeat("5", 64)
			fake.buildIDs["exemplo/frequenciapp-backup:main-"+candidato[:12]] = "sha256:" + strings.Repeat("6", 64)

			fetchAnterior := fotografiaFetchHead(t, a.Dir)
			linha := linhaMontagemTeste{Alvo: montagem, UUID: uuidMontagemTeste, ID: idMontagemFixtureTeste(t, backup)}
			consultas := 0
			ex := executorMontagemTeste{Executor: fake, consultar: func(_ context.Context, cmd Comando) error {
				consultas++
				if !caso.montada || (caso.some && fotografiaFetchHead(t, a.Dir) != fetchAnterior) {
					return responderMontagemTeste(cmd)
				}
				return responderMontagemTeste(cmd, linha)
			}}
			op := &opcoes{config: a.Caminho}
			if _, err := comandoAtualizarPlano(t.Context(), ex, op); err != nil || consultas != 0 {
				t.Fatalf("plano não deve exigir a montagem: erro %v, consultas %d", err, consultas)
			}
			exigirCaminhoAusenteMontagemTeste(t, a.CFG.CaminhoTrava)
			if gitTeste(t, a.Dir, "rev-parse", "origin/main") != base || fotografiaFetchHead(t, a.Dir) != fetchAnterior {
				t.Fatal("plano alterou refs ou FETCH_HEAD")
			}

			resp, err := comandoAtualizarPreparar(t.Context(), ex, op)
			if entradas, err := os.ReadDir(backup); err != nil || len(entradas) != 0 || fake.contemChamada("pg_dump") {
				t.Fatalf("preparar não deve produzir backup: %v, %v", entradas, err)
			}
			if caso.motivo != "" {
				if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != caso.motivo {
					t.Fatalf("motivo: %q, esperado: %q", f.motivo, caso.motivo)
				}
				if mudou := fotografiaFetchHead(t, a.Dir) != fetchAnterior; mudou != caso.some {
					t.Fatalf("fetch durante a recusa: %t, esperado: %t", mudou, caso.some)
				}
				if !caso.some && gitTeste(t, a.Dir, "rev-parse", "origin/main") != base {
					t.Fatal("a recusa inicial não deve alterar a ref")
				}
				if fake.contemVerbo("build") || fake.contemVerbo("pull") {
					t.Fatal("preparar recusado fez build ou pull")
				}
				exigirCaminhoAusenteMontagemTeste(t, a.CFG.DiretorioEstado)
				if dados, err := os.ReadFile(a.CFG.CaminhoTrava); err != nil || len(dados) != 0 {
					t.Fatalf("apenas o arquivo vazio da trava pode permanecer: %v", err)
				}
				return
			}
			if err != nil || !resp.Ok || resp.Dados["preparado"] != true {
				t.Fatalf("preparar autorizado: %+v, %v", resp, err)
			}
			if !caso.optIn && consultas != 0 {
				t.Fatal("preparar sem opt-in consultou a montagem")
			}
			if local := gitTeste(t, a.Dir, "rev-parse", "origin/main"); local != candidato || fake.contarVerbo("build") != 2 {
				t.Fatal("a fixture autorizada deve buscar a candidata e construir as duas imagens")
			}
			if preparado := lerCandidatoPreparado(a.CFG); preparado == nil || preparado.Revisao != candidato {
				t.Fatalf("preparar autorizado não gravou a revisão: %+v", preparado)
			}
		})
	}
}

func TestBackupRecuperacaoExigeMontagemComEscritoresDrenados(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, false)
	c.ex.falharUpServico = "app"
	c.ex.upIniciaCandidato = true
	_, err := comandoAtualizarAplicar(t.Context(), c.ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash,
	}, strings.NewReader(""), io.Discard)
	exigirFalhaTeste(t, err, codigoRecusa)
	registro := caminhoEstadoAtualizacao(c.a.CFG)
	reg, antes, err := lerRegistroAtualizacao(registro)
	if err != nil || reg.Estado != estadoTransacaoBloqueada {
		t.Fatalf("a fixture não produziu uma transação bloqueada: %+v, %v", reg, err)
	}
	c.ex.appParado = true
	montagem, backup := configurarMontagemTeste(t, c.a)
	if err := os.Remove(c.a.CFG.CaminhoTrava); err != nil {
		t.Fatal(err)
	}
	var linhas []linhaMontagemTeste
	ex := executorMontagemTeste{Executor: c.ex, consultar: func(_ context.Context, cmd Comando) error {
		return responderMontagemTeste(cmd, linhas...)
	}}
	op := &opcoes{config: c.a.Caminho, recuperar: true, transacao: reg.Id, confirmar: true}
	_, err = comandoBackup(t.Context(), ex, op, nil, io.Discard)
	if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "montagem_backup_ausente" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	exigirCaminhoAusenteMontagemTeste(t, c.a.CFG.CaminhoTrava)
	if _, depois, err := lerRegistroAtualizacao(registro); err != nil || !bytes.Equal(antes, depois) {
		t.Fatal("recuperação sem montagem mudou o registro bloqueado")
	}
	if entradas, err := os.ReadDir(backup); err != nil || len(entradas) != 0 {
		t.Fatalf("recuperação recusada deixou artefato: %v, %v", entradas, err)
	}
	linhas = []linhaMontagemTeste{{Alvo: montagem, UUID: uuidMontagemTeste, ID: idMontagemFixtureTeste(t, backup)}}
	ops, err := os.ReadFile(c.a.CFG.ArquivoEnvOperacao)
	if err != nil {
		t.Fatal(err)
	}
	escreverTeste(t, c.a.CFG.ArquivoEnvOperacao, string(ops)+"\nBACKUP_ESPACO_MINIMO_MB='18446744073709551615'\n", 0o600)
	dumps := len(c.ex.comandosCom("pg_dump"))
	_, err = comandoBackup(t.Context(), ex, op, nil, io.Discard)
	if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "espaco_backup_insuficiente" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	exigirCaminhoAusenteMontagemTeste(t, c.a.CFG.CaminhoTrava)
	exigirCaminhoAusenteMontagemTeste(t, caminhoPendencia(c.a.CFG))
	if len(c.ex.comandosCom("pg_dump")) != dumps {
		t.Fatal("recuperação sem espaço iniciou dump")
	}
	if _, depois, err := lerRegistroAtualizacao(registro); err != nil || !bytes.Equal(antes, depois) {
		t.Fatal("recuperação sem espaço mudou o registro bloqueado")
	}
	escreverTeste(t, c.a.CFG.ArquivoEnvOperacao, string(ops), 0o600)
	resp, err := comandoBackup(t.Context(), ex, op, nil, io.Discard)
	if err != nil || !resp.Ok || resp.Dados["recuperacao"] != true {
		t.Fatalf("controle de recuperação com montagem correta: %+v, %v", resp, err)
	}
}

func TestAplicarRevalidaMontagemBackupAntesDePararAplicacao(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	montagem, backup := configurarMontagemTeste(t, c.a)
	linha := linhaMontagemTeste{Alvo: montagem, UUID: uuidMontagemTeste, ID: idMontagemFixtureTeste(t, backup)}
	perdeuMontagem := false
	ex := executorMontagemTeste{
		Executor: c.ex,
		consultar: func(_ context.Context, cmd Comando) error {
			if perdeuMontagem {
				return responderMontagemTeste(cmd)
			}
			return responderMontagemTeste(cmd, linha)
		},
		aposComando: func(cmd Comando) error {
			if contemSequencia(cmd.Args, "config", "--format", "json") {
				// Exercita a perda após o backup íntegro, durante a última conferência do Compose.
				if _, err := os.Stat(caminhoTransacaoAtualizacao(c.a.CFG)); err == nil {
					perdeuMontagem = true
				}
			}
			return nil
		},
	}
	paradas, subidas := c.ex.contarVerbo("stop"), c.ex.contarVerbo("up")
	_, err := comandoAtualizarAplicar(t.Context(), ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "montagem_backup_ausente" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if c.ex.contarVerbo("stop") != paradas || c.ex.contarVerbo("up") != subidas || c.ex.migracoesIniciadas != 0 || c.ex.revisaoAtual != c.base {
		t.Fatal("a atualização fez alterações depois de perder a montagem")
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || reg.Estado != estadoTransacaoRevertida {
		t.Fatalf("tentativa sem efeito: %+v, %v", reg, err)
	}
	verificado, err := comandoVerificar(t.Context(), executorVazio{}, &opcoes{config: c.a.Caminho, conjunto: reg.Backup.Conjunto}, io.Discard)
	if err != nil || !verificado.Ok {
		t.Fatalf("o backup prévio deveria estar preservado: %+v, %v", verificado, err)
	}
}

func TestBackupMontagemAncoraOrigemDoRclone(t *testing.T) {
	if _, err := exec.LookPath("rclone"); err != nil {
		t.Skip("rclone necessário para conferir o upload local")
	}
	for _, trocar := range []bool{false, true} {
		t.Run(fmt.Sprintf("troca=%t", trocar), func(t *testing.T) {
			a := criarAmbienteTeste(t)
			montagem, backup := configurarMontagemTeste(t, a)
			remoto := filepath.Join(a.Dir, "remoto")
			a.Mapa["remoto"] = "destino:" + remoto
			a.Mapa["arquivoRclone"] = a.CFG.ArquivoRclone
			gravarMapaConfig(t, a.Caminho, a.Mapa)
			linha := linhaMontagemTeste{Alvo: montagem, UUID: uuidMontagemTeste, ID: idMontagemFixtureTeste(t, backup)}
			var enviados []string
			ex := executorMontagemTeste{
				Executor:  novoExecutorAtualizacaoFalso(),
				consultar: func(_ context.Context, c Comando) error { return responderMontagemTeste(c, linha) },
				rclone: func(ctx context.Context, c Comando) error {
					if contemSequencia(c.Args, "copy", "--immutable", "--checksum") {
						nome := filepath.Base(c.Args[len(c.Args)-2])
						enviados = append(enviados, nome)
						if trocar && len(enviados) == 1 {
							if err := os.Rename(backup, backup+"-original"); err != nil {
								t.Fatal(err)
							}
							criarDiretorioTeste(t, backup, 0o700)
							escreverTeste(t, filepath.Join(backup, nome), "incorreto", 0o600)
						}
					}
					return executorReal{}.Executar(ctx, c)
				},
			}
			resp, err := comandoBackup(t.Context(), ex, &opcoes{config: a.Caminho}, nil, io.Discard)
			if len(enviados) == 0 {
				t.Fatal("fixture não chegou ao transporte")
			}
			membro, erroLeitura := os.ReadFile(filepath.Join(remoto, enviados[0]))
			if erroLeitura != nil || string(membro) != "DUMP-CIFRADO" {
				t.Fatalf("o transporte não recebeu o membro do diretório conferido: %v", erroLeitura)
			}
			if trocar {
				if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "montagem_backup_alterada" || f.dados["faseRemota"] != "antes_do_manifesto" {
					t.Fatalf("resultado da troca: %s, fase %v", f.motivo, f.dados["faseRemota"])
				}
				if len(enviados) != 1 {
					t.Fatal("o transporte continuou depois da troca")
				}
				conjunto, _ := comoFalha(err).dados["conjunto"].(string)
				exigirCaminhoAusenteMontagemTeste(t, caminhoConfirmacao(a.CFG, conjunto))
				return
			}
			if err != nil || !resp.Ok || len(enviados) != 3 || resp.Dados["remotoConfirmado"] != true {
				t.Fatalf("upload na montagem estável não confirmou o conjunto: %v", err)
			}
		})
	}
}

func TestAplicarRecusaDiretorioTrocadoNaMesmaMontagem(t *testing.T) {
	c := cenarioReleaseAtualizacao(t, true)
	montagem, backup := configurarMontagemTeste(t, c.a)
	linha := linhaMontagemTeste{Alvo: montagem, UUID: uuidMontagemTeste, ID: idMontagemFixtureTeste(t, backup)}
	trocou := false
	ex := executorMontagemTeste{
		Executor:  c.ex,
		consultar: func(_ context.Context, cmd Comando) error { return responderMontagemTeste(cmd, linha) },
		aposComando: func(cmd Comando) error {
			if !trocou && contemSequencia(cmd.Args, "config", "--format", "json") {
				if _, err := os.Stat(caminhoTransacaoAtualizacao(c.a.CFG)); err == nil {
					if err := os.Rename(backup, backup+"-original"); err != nil {
						return err
					}
					trocou = true
					return os.Mkdir(backup, 0o700)
				}
			}
			return nil
		},
	}
	paradas, subidas := c.ex.contarVerbo("stop"), c.ex.contarVerbo("up")
	_, err := comandoAtualizarAplicar(t.Context(), ex, &opcoes{
		config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash, permitirMigracoes: true,
	}, strings.NewReader(""), io.Discard)
	if !trocou {
		t.Fatal("a fixture não trocou o diretório depois do journal")
	}
	if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "montagem_backup_alterada" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if c.ex.contarVerbo("stop") != paradas || c.ex.contarVerbo("up") != subidas || c.ex.migracoesIniciadas != 0 || c.ex.revisaoAtual != c.base {
		t.Fatal("a atualização fez alterações após a substituição do diretório")
	}
	reg, _, err := lerRegistroAtualizacao(caminhoEstadoAtualizacao(c.a.CFG))
	if err != nil || reg.Estado != estadoTransacaoRevertida {
		t.Fatalf("a tentativa sem efeito não foi registrada: %v", err)
	}
	if _, dados, err := lerManifesto(caminhoManifesto(backup+"-original", reg.Backup.Conjunto)); err != nil || hashBytes(dados) != reg.Backup.ManifestoSha256 {
		t.Fatalf("o manifesto ligado ao journal não foi preservado na origem: %v", err)
	}
}

func TestMontagemValidaSemCapacidadeRecusaAntesDosEfeitos(t *testing.T) {
	for _, modo := range []string{"backup", "aplicar", "automatico"} {
		t.Run(modo, func(t *testing.T) {
			c := cenarioReleaseAtualizacao(t, false)
			montagem, backup := configurarMontagemTeste(t, c.a)
			// Usa o contrato de reserva já existente, sem ocupar o disco da fixture.
			escreverTeste(t, c.a.CFG.ArquivoEnvOperacao, "BACKUP_ESPACO_MINIMO_MB='18446744073709551615'\n", 0o600)
			c.a.Mapa["atualizacao"].(map[string]any)["habilitada"] = true
			gravarMapaConfig(t, c.a.Caminho, c.a.Mapa)
			if err := os.Remove(c.a.CFG.CaminhoTrava); err != nil {
				t.Fatal(err)
			}
			if modo == "automatico" {
				if err := os.Remove(caminhoPreparado(c.a.CFG)); err != nil {
					t.Fatal(err)
				}
			}
			linha := linhaMontagemTeste{Alvo: montagem, UUID: uuidMontagemTeste, ID: idMontagemFixtureTeste(t, backup)}
			ex := executorMontagemTeste{Executor: c.ex, consultar: func(_ context.Context, cmd Comando) error {
				return responderMontagemTeste(cmd, linha)
			}}
			pulls, paradas, subidas := c.ex.contarVerbo("pull"), c.ex.contarVerbo("stop"), c.ex.contarVerbo("up")
			op := &opcoes{config: c.a.Caminho, confirmar: true, planoHash: *c.plano.PlanoHash}
			var err error
			switch modo {
			case "backup":
				_, err = comandoBackup(t.Context(), ex, op, nil, io.Discard)
			case "aplicar":
				_, err = comandoAtualizarAplicar(t.Context(), ex, op, strings.NewReader(""), io.Discard)
			case "automatico":
				_, err = comandoAtualizarAutomatico(t.Context(), ex, op, io.Discard)
			}
			if f := exigirFalhaTeste(t, err, codigoRecusa); f.motivo != "espaco_backup_insuficiente" {
				t.Fatalf("motivo: %s", f.motivo)
			}
			for _, caminho := range []string{c.a.CFG.CaminhoTrava, caminhoPendencia(c.a.CFG), caminhoTransacaoAtualizacao(c.a.CFG), caminhoEstadoAtualizacao(c.a.CFG)} {
				exigirCaminhoAusenteMontagemTeste(t, caminho)
			}
			if c.ex.contemChamada("pg_dump") || c.ex.contarVerbo("pull") != pulls || c.ex.contarVerbo("stop") != paradas || c.ex.contarVerbo("up") != subidas {
				t.Fatal("a falta de capacidade não barrou os efeitos")
			}
			if entradas, err := os.ReadDir(backup); err != nil || len(entradas) != 0 {
				t.Fatalf("o backup recusado deixou artefatos: %v, %v", entradas, err)
			}
		})
	}
}

func TestConfigMontagemBackupNaoAceitaOptInMalformado(t *testing.T) {
	for _, caso := range []string{"nulo", "UUID vazio", "chave desconhecida", "ponto relativo", "ponto não canônico", "destino fora"} {
		t.Run(caso, func(t *testing.T) {
			a := criarAmbienteTeste(t)
			montagem, _ := configurarMontagemTeste(t, a)
			campos := a.Mapa["montagemBackup"].(map[string]any)
			switch caso {
			case "nulo":
				a.Mapa["montagemBackup"] = nil
			case "UUID vazio":
				campos["uuid"] = ""
			case "chave desconhecida":
				campos["outra"] = true
			case "ponto relativo":
				campos["diretorio"] = filepath.Base(montagem)
			case "ponto não canônico":
				campos["diretorio"] = montagem + "/"
			case "destino fora":
				a.Mapa["diretorioBackup"] = montagem + "-vizinha"
			}
			gravarMapaConfig(t, a.Caminho, a.Mapa)
			_, err := comandoBackup(t.Context(), nil, &opcoes{config: a.Caminho, simular: true}, nil, io.Discard)
			if f := exigirFalhaTeste(t, err, codigoUso); f.motivo != "configuracao_invalida" {
				t.Fatalf("motivo: %s", f.motivo)
			}
		})
	}
}

// Recupera o recibo plano do produtor legado em PostgreSQL 17 com age real.
package rotina_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestRestauracaoLegadaPostgres17(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_RESTAURACAO_LEGADA_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	exigirSandbox(t)
	ctx, cancelar := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancelar()
	raiz := t.TempDir()
	o := instalacao(t, raiz)
	dir := func(nome string) string {
		t.Helper()
		p := filepath.Join(raiz, nome)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	gravar := func(nome string, b []byte) {
		t.Helper()
		if err := os.WriteFile(nome, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	ler := func(nome string) []byte {
		t.Helper()
		b, err := os.ReadFile(nome)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	rodar := func(ctx context.Context, bin string, env []string, entrada []byte, args ...string) []byte {
		t.Helper()
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Env = append([]string{"PATH=/usr/bin:/bin", "TZ=UTC", "LC_ALL=C", "HOME=/tmp"}, env...)
		cmd.Stdin = bytes.NewReader(entrada)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		b, err := cmd.Output()
		if err != nil {
			t.Fatalf("Primitiva sintética %s: %v (%s)", filepath.Base(bin), err, stderr.Bytes())
		}
		return b
	}
	pg := func(nome string) string { return filepath.Join(o.DiretorioPostgres, nome) }
	argsBanco := func(b copia.Banco) []string {
		return []string{"-h", b.Socket, "-p", fmt.Sprint(b.Porta), "-U", b.Usuario, "-d", b.Nome}
	}
	consulta := func(b copia.Banco, sql string) string {
		t.Helper()
		return strings.TrimSpace(string(rodar(ctx, pg("psql"), nil, nil,
			append(argsBanco(b), "-XwqAt", "-v", "ON_ERROR_STOP=1", "-c", sql)...)))
	}
	iniciar := func(b copia.Banco, nome string) (copia.Banco, func()) {
		t.Helper()
		dados := filepath.Join(raiz, nome)
		rodar(ctx, pg("initdb"), nil, nil, "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username="+b.Usuario)
		opcoes := fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB -c max_connections=6", b.Socket, b.Porta)
		rodar(ctx, pg("pg_ctl"), nil, nil, "-D", dados, "-w", "-t", "10", "-l", filepath.Join(raiz, nome+".log"), "-o", opcoes, "start")
		parar := sync.OnceFunc(func() {
			fim, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			rodar(fim, pg("pg_ctl"), nil, nil, "-D", dados, "-w", "-t", "5", "stop", "-m", "fast")
			for _, caminho := range []string{filepath.Join(dados, "postmaster.pid"), filepath.Join(b.Socket, fmt.Sprintf(".s.PGSQL.%d", b.Porta))} {
				if _, err := os.Lstat(caminho); !os.IsNotExist(err) {
					t.Fatal("O postmaster sintético não foi encerrado.")
				}
			}
		})
		t.Cleanup(parar)
		adm := b
		adm.Nome = "postgres"
		if consulta(adm, "SHOW data_directory") != dados || consulta(adm, `SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses') = '' AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999`) != "t" {
			t.Fatal("Conexão fora do PostgreSQL 17 sintético.")
		}
		b.Cluster = consulta(adm, "SELECT system_identifier::text FROM pg_control_system()")
		consulta(adm, "CREATE DATABASE qa TEMPLATE template0")
		return b, parar
	}
	destino := o.Banco
	destino.Socket, destino.Porta = dir("destino-socket"), 55432
	origem, pararOrigem := iniciar(o.Banco, "origem")
	destino, _ = iniciar(destino, "destino")
	o.Banco = origem
	consulta(origem, `CREATE TABLE public.medidas (id serial PRIMARY KEY, valor text UNIQUE NOT NULL);
INSERT INTO public.medidas(valor) VALUES ('legado QA');
CREATE TABLE public._prisma_migrations (id text PRIMARY KEY);
INSERT INTO public._prisma_migrations VALUES ('sintetica');
SELECT setval('public.medidas_id_seq', 17, true);`)
	const retrato = `BEGIN READ ONLY;
SELECT row_to_json(m) FROM public.medidas m ORDER BY id;
SELECT row_to_json(m) FROM public._prisma_migrations m ORDER BY id;
SELECT last_value, is_called FROM public.medidas_id_seq;
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.medidas'::regclass ORDER BY conname;
COMMIT;`
	referencia := filepath.Join(dir("testemunha"), "origem")
	gravar(referencia, []byte(consulta(origem, retrato)))
	chaves := dir("age")
	cfg := copia.ConfiguracaoAge{Binario: "/usr/bin/age", BinarioKeygen: "/usr/bin/age-keygen", Identidade: filepath.Join(chaves, "identidade"), Destinatarios: filepath.Join(chaves, "destinatarios")}
	rodar(ctx, cfg.BinarioKeygen, nil, nil, "-o", cfg.Identidade)
	pub := rodar(ctx, cfg.BinarioKeygen, nil, nil, "-y", cfg.Identidade)
	gravar(cfg.Destinatarios, pub)
	o.BinarioGPG, o.ChaveiroGPG, o.DestinatarioGPG = "", "", ""
	a := rotina.AdocaoRecuperacao{Origem: o, Banco: destino, Age: rotina.CifraRecuperacaoAge{Configuracao: cfg, DestinatarioSHA256: hash(string(pub))}}
	p := copia.PinosLegado{
		Conjunto: copia.Conjunto{Base: "frequenciapp-20261129T030000Z-0123abcd"},
		Alvo:     o.Alvo, Banco: origem.Nome, Schema: o.Schema, Cluster: origem.Cluster, Criptografia: "age", Destinatario: a.Age.DestinatarioSHA256,
		Origem: copia.OrigemLegado{Container: hash("container sintético"), Cluster: origem.Cluster, Banco: origem.Nome, Schema: o.Schema,
			BancoOID: consulta(origem, "SELECT oid FROM pg_database WHERE datname = current_database()"), SchemaOID: consulta(origem, "SELECT 'public'::regnamespace::oid"),
			Operacao: "74336b51-ddcd-4d30-8559-bc5c9653b18b"},
	}
	dump := p.Base + ".dump.age"
	cifra := rodar(ctx, cfg.Binario, nil, rodar(ctx, pg("pg_dump"), nil, nil,
		append(argsBanco(origem), "-w", "-Fc", "--strict-names", "--schema=public", "--no-publications", "--no-subscriptions")...),
		"--recipients-file", cfg.Destinatarios)
	caminhoDump := filepath.Join(o.DiretorioCopia, dump)
	gravar(caminhoDump, cifra)
	gravar(caminhoDump+".sha256", fmt.Appendf(nil, "%s  %s\n", hash(string(cifra)), dump))
	pararOrigem() // A recuperação não pode depender da conexão ao produtor.
	produzir := func(origem ...string) []byte {
		return rodar(ctx, "/runtime/node", []string{"SERVIDOR_ALVO_CHAVE=" + p.Alvo, "BACKUP_BANCO_VERIFICADO=" + p.Banco,
			"DATABASE_SCHEMA=" + p.Schema, "BACKUP_CRIPTOGRAFIA=age", "BACKUP_DESTINATARIO_VERIFICADO=" + p.Destinatario}, nil,
			append([]string{"/runtime/recibos.mjs", "criar", o.DiretorioCopia, p.Base}, origem...)...)
	}
	origemJSON, err := json.Marshal(p.Origem)
	if err != nil {
		t.Fatal(err)
	}
	recibo := produzir(string(origemJSON), hash(string(cifra)))
	p.ReciboSHA256 = hash(string(recibo)) // Digest do produtor, não do arquivo recuperado.
	caminhoRecibo := filepath.Join(o.DiretorioCopia, p.Base+".confirmado.json")
	f, err := os.Open(caminhoTrava(o))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	trancado := func() {
		t.Helper()
		if !errors.Is(syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB), syscall.EWOULDBLOCK) {
			t.Fatal("A operação não mantém a trava física adotada.")
		}
	}
	journal := func(adocao rotina.AdocaoRecuperacao) execucao.Retrato {
		t.Helper()
		r, err := execucao.InspecionarRetrato(adocao.Origem.RaizJournal, o.Alvo, "")
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	adocaoCatalogo, pinCatalogo := a, p
	validar := func(_ context.Context, atual rotina.AdocaoRecuperacao, pin copia.PinosLegado) error {
		trancado()
		if atual != adocaoCatalogo || pin != pinCatalogo || consulta(atual.Banco, "SELECT system_identifier::text FROM pg_control_system()") != a.Banco.Cluster {
			return errors.New("autoridade independente diverge")
		}
		return nil
	}
	var operacao string
	observar := func(_ context.Context, b copia.Banco, schema string) (string, error) {
		trancado()
		operacao = journal(a).Pendente
		antes := string(ler(referencia))
		if operacao == "" || b != destino || schema != "public" || consulta(b, retrato) != antes {
			return "", errors.New("destino diverge do retrato independente ou não há intenção pendente")
		}
		return hash(antes), nil
	}
	vazioSQL := func() bool { return consulta(destino, "SELECT to_regclass('public.medidas') IS NULL") == "t" }
	recusar := func(candidato copia.PinosLegado) {
		t.Helper()
		if e, err := rotina.RestaurarLocalLegado(ctx, a, candidato, validar, observar); err == nil || e != (execucao.Evidencia{}) || journal(a) != (execucao.Retrato{}) || !vazioSQL() {
			t.Fatalf("O conjunto deveria falhar antes da intenção e de qualquer escrita: %v", err)
		}
	}
	semOrigem := produzir()
	gravar(caminhoRecibo, semOrigem)
	pinCatalogo.ReciboSHA256 = hash(string(semOrigem))
	if err := copia.ConferirLegado(ctx, o.DiretorioCopia, copia.PinosLegado{Conjunto: pinCatalogo.Conjunto, Alvo: p.Alvo, Banco: p.Banco, Schema: p.Schema, Cluster: p.Cluster, Criptografia: p.Criptografia, Destinatario: p.Destinatario}); err != nil {
		t.Fatal("Controle sem origem deveria passar na conferência dos bytes, não na rotina protegida.")
	}
	recusar(pinCatalogo) // O catálogo não substitui a origem ausente no recibo.
	gravar(caminhoRecibo, recibo)
	pinCatalogo = p
	pinCatalogo.Origem.SchemaOID = "4294967295"
	recusar(pinCatalogo) // Alteração semântica mesmo com SHA-256 correto.
	pinCatalogo = p
	alterada := bytes.Clone(cifra)
	alterada[len(alterada)-1] ^= 1
	gravar(caminhoDump, alterada)
	recusar(p)
	gravar(caminhoDump, cifra)

	revogada := a
	revogada.Origem.RaizJournal = dir("journal-revogado")
	adocaoCatalogo = revogada
	leituras := 0
	revogar := func(ctx context.Context, atual rotina.AdocaoRecuperacao, pin copia.PinosLegado) error {
		if err := validar(ctx, atual, pin); err != nil {
			return err
		}
		leituras++
		if leituras == 3 {
			if journal(revogada).Pendente == "" || !vazioSQL() {
				t.Fatal("A revogação não atingiu o gate pré-escrita sob intenção durável.")
			}
			return errors.New("autoridade revogada antes do pg_restore")
		}
		return nil
	}
	if _, err := rotina.RestaurarLocalLegado(ctx, revogada, p, revogar, observar); !errors.Is(err, execucao.ErrIncerta) || leituras != 3 || operacao != "" || !vazioSQL() {
		t.Fatalf("A revogação deveria deixar o destino vazio: %v (%d consultas)", err, leituras)
	}
	pendente := journal(revogada)
	if _, err := rotina.RestaurarLocal(ctx, revogada, p.Conjunto, func(context.Context, rotina.AdocaoRecuperacao, string) error { return nil }, observar); !errors.Is(err, execucao.ErrPendente) || pendente.Pendente == "" || journal(revogada) != pendente {
		t.Fatalf("O mesmo journal não bloqueou a outra entrada local: %v", err)
	}
	adocaoCatalogo = a
	e, err := rotina.RestaurarLocalLegado(ctx, a, p, validar, observar)
	if err != nil || e.Desfecho != execucao.Aplicado || journal(a) != (execucao.Retrato{Encerradas: 1}) {
		t.Fatalf("Restauração de recibo plano não confirmada: %v", err)
	}
	prefixo := filepath.Join(o.RaizJournal, operacao)
	var intencao struct{ Pedido execucao.Pedido }
	var desfecho struct{ Evidencia execucao.Evidencia }
	prova, _ := json.Marshal(struct{ Recibo, Observacao string }{p.ReciboSHA256, hash(string(ler(referencia)))})
	b := ler(filepath.Join(prefixo, "intencao.json"))
	if json.Unmarshal(b, &intencao) != nil || intencao.Pedido.Acao != execucao.Restaurar || e.IntencaoSHA256 != hash(string(b)) ||
		json.Unmarshal(ler(filepath.Join(prefixo, "desfecho.json")), &desfecho) != nil || desfecho.Evidencia != e || e.ProvaSHA256 != hash(string(prova)) ||
		!bytes.Equal(ler(caminhoRecibo), recibo) || !bytes.Equal(ler(caminhoDump), cifra) {
		t.Fatal("Recibo, cifra, intenção ou desfecho divergem.")
	}
	adm := destino
	adm.Nome = "postgres"
	consulta(adm, "CREATE DATABASE qa_incerta TEMPLATE template0")
	incerta := a
	incerta.Banco.Nome, incerta.Origem.RaizJournal = "qa_incerta", dir("journal-incerto")
	adocaoCatalogo = incerta
	semProva := func(_ context.Context, b copia.Banco, _ string) (string, error) {
		trancado()
		if b != incerta.Banco || consulta(b, retrato) != string(ler(referencia)) {
			t.Fatal("Controle de observação não alcançou o efeito confirmado pelo PostgreSQL.")
		}
		return "", errors.New("testemunho final indisponível")
	}
	if e, err := rotina.RestaurarLocalLegado(ctx, incerta, p, validar, semProva); !errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) {
		t.Fatalf("A ausência de testemunho não deveria encerrar a intenção: %v", err)
	}
	pendente = journal(incerta)
	if _, err := rotina.RestaurarLocalLegado(ctx, incerta, p, validar, observar); !errors.Is(err, execucao.ErrPendente) || pendente.Pendente == "" || pendente.Encerradas != 0 || journal(incerta) != pendente {
		t.Fatalf("Resultado incerto não bloqueou a repetição: %v", err)
	}
	t.Log("Recibo original, PostgreSQL 17 e age reais: retrato confirmado sem origem ativa; revogação antes da escrita e falta de testemunho após efeito mantiveram a pendência.")
}

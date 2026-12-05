// Prova o ambiente opcional na agenda Go com PostgreSQL 17, GPG e o espelho TLS.
package espelho_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestDropboxAmbienteAgendadoPostgres17(t *testing.T) {
	if os.Getenv("FREQUENCIAPP_DROPBOX_QA") != "1" {
		t.Skip("Ensaio opt-in em namespace descartável.")
	}
	for _, p := range []string{"/home/ubuntu", "/opt/frequenciapp", "/run/docker.sock", "/var/run/docker.sock"} {
		if _, err := os.Lstat(p); !os.IsNotExist(err) {
			t.Fatal("Sandbox sem isolamento de arquivos.")
		}
	}
	status, err := os.ReadFile("/proc/self/status")
	rotas, rotaErr := os.ReadFile("/proc/net/route")
	interfaces, redeErr := net.Interfaces()
	if err != nil || rotaErr != nil || redeErr != nil || !bytes.Contains(status, []byte("NoNewPrivs:\t1\n")) ||
		!bytes.Contains(status, []byte("CapEff:\t0000000000000000\n")) || os.Getuid() == 0 || os.Getuid() != os.Geteuid() ||
		bytes.Count(rotas, []byte("\n")) != 1 || len(interfaces) != 1 || interfaces[0].Flags&net.FlagLoopback == 0 {
		t.Fatal("Sandbox sem isolamento de rede ou privilégios.")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancelar()
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	dir := func(n string) string {
		t.Helper()
		p := filepath.Join(raiz, n)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	gravar := func(p string, b []byte) {
		t.Helper()
		if err := os.WriteFile(p, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	ler := func(p string) []byte {
		t.Helper()
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	rodar := func(ctx context.Context, bin string, entrada []byte, args ...string) []byte {
		t.Helper()
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "TZ=UTC", "LC_ALL=C", "HOME=/tmp"}
		cmd.Stdin = bytes.NewReader(entrada)
		b, err := cmd.Output()
		if err != nil {
			t.Fatalf("Primitiva sintética %s: %v", filepath.Base(bin), err)
		}
		return b
	}
	const pg, gpg = "/usr/lib/postgresql/17/bin/", "/usr/bin/gpg"
	consulta := func(b copia.Banco, nome, sql string) string {
		return strings.TrimSpace(string(rodar(ctx, pg+"psql", nil, "-XwqAt", "-h", b.Socket, "-p", fmt.Sprint(b.Porta), "-U", b.Usuario,
			"-d", nome, "-v", "ON_ERROR_STOP=1", "-c", sql)))
	}
	iniciar := func(nome string, porta int) copia.Banco {
		b := copia.Banco{Socket: dir("socket-" + nome), Porta: porta, Usuario: "ensaio", Nome: "qa"}
		dados := filepath.Join(raiz, nome)
		rodar(ctx, pg+"initdb", nil, "-D", dados, "--no-locale", "--encoding=UTF8", "--auth-local=peer", "--auth-host=reject", "--username=ensaio")
		rodar(ctx, pg+"pg_ctl", nil, "-D", dados, "-w", "-t", "10", "-l", filepath.Join(raiz, nome+".log"), "-o",
			fmt.Sprintf("-k %s -p %d -c listen_addresses='' -c shared_buffers=16MB -c max_connections=6", b.Socket, b.Porta), "start")
		t.Cleanup(func() {
			parar, cancelar := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancelar()
			rodar(parar, pg+"pg_ctl", nil, "-D", dados, "-w", "-t", "5", "stop", "-m", "fast")
		})
		if consulta(b, "postgres", "SELECT current_setting('server_version_num')::int / 10000 = 17 AND inet_server_addr() IS NULL") != "t" {
			t.Fatal("Conexão fora do PostgreSQL 17 sintético.")
		}
		b.Cluster = consulta(b, "postgres", "SELECT system_identifier::text FROM pg_control_system()")
		consulta(b, "postgres", "CREATE DATABASE qa TEMPLATE template0")
		return b
	}
	origem, destino := iniciar("origem", 55431), iniciar("destino", 55432)
	if origem.Cluster == destino.Cluster {
		t.Fatal("Clusters indistintos.")
	}
	consulta(origem, "qa", "CREATE TABLE public.medida (valor text); INSERT INTO public.medida VALUES ('banco-sintetico')")
	const selecionar = "SELECT valor FROM public.medida"
	retrato := consulta(origem, "qa", selecionar)
	chaves := func(dir string, entrada []byte, args ...string) []byte {
		return rodar(ctx, gpg, entrada, append([]string{"--no-options", "--batch", "--no-tty", "--homedir", dir, "--pinentry-mode", "loopback", "--passphrase", "", "--disable-dirmngr"}, args...)...)
	}
	privado, publico := dir("recuperacao"), dir("publico")
	chaves(privado, nil, "--quick-generate-key", "Ambiente QA <qa@example.invalid>", "ed25519", "cert", "0")
	fingerprint := func(tipo string) string {
		anterior := ""
		for _, linha := range strings.Split(string(chaves(privado, nil, "--with-colons", "--list-keys")), "\n") {
			c := strings.Split(linha, ":")
			if len(c) > 9 && c[0] == "fpr" && anterior == tipo {
				return c[9]
			}
			anterior = c[0]
		}
		t.Fatalf("Chave sintética sem fingerprint %s.", tipo)
		return ""
	}
	primaria := fingerprint("pub")
	chaves(privado, nil, "--quick-add-key", primaria, "cv25519", "encr", "0")
	chaves(publico, chaves(privado, nil, "--export", primaria), "--import")

	const sentinela = "sentinela-exclusiva-de-ambiente"
	const claro = "FREQUENCIAPP_QA=" + sentinela + "\r\nSEGUNDA=  não normalizar \n"
	fonte := filepath.Join(dir("config"), "app.env")
	gravar(fonte, []byte(claro))
	soma := func(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
	novaAdocao := func(sufixo string, dropbox espelho.AdocaoDropbox) rotina.Adocao {
		a := rotina.Adocao{Alvo: soma([]byte("alvo-" + sufixo)), RevisaoSHA256: soma([]byte("adoção-" + sufixo)),
			RaizTrava: dir("trava-" + sufixo), RaizJournal: dir("journal-" + sufixo), DiretorioCopia: dir("backup-" + sufixo),
			Banco: origem, Schema: "public", DiretorioPostgres: filepath.Clean(pg), BinarioGPG: gpg, ChaveiroGPG: publico,
			DestinatarioGPG: fingerprint("sub"), ArquivoAmbiente: fonte, Dropbox: dropbox,
			Janela: agenda.Politica{InicioMinuto: 0, FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute}}
		gravar(filepath.Join(a.RaizTrava, "operacoes-"+a.Alvo+".lock"), nil)
		return a
	}
	d, adotada, _, antesUpload, contagem := espelho.CenarioTLS(t)
	a := novaAdocao("confirmada", adotada)
	confirmar := func(_ context.Context, atual rotina.Adocao) error {
		if atual != a || consulta(origem, "qa", "SELECT system_identifier::text FROM pg_control_system()") != origem.Cluster {
			return rotina.ErrAutoridade
		}
		return nil
	}
	antesUpload(func() {
		j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
		if err != nil || j.Pendente == "" || j.Encerradas != 0 {
			t.Error("Envio sem a intenção do backup agendado.")
		}
	})
	if _, err := rotina.Executar(ctx, rotina.Agendado, a, confirmar); !errors.Is(err, rotina.ErrAutoridade) {
		t.Fatal("Dropbox obrigatório permitiu fallback local.")
	}
	alterada := a
	alterada.ArquivoAmbiente = ""
	if _, err := rotina.ExecutarComDropbox(ctx, rotina.Agendado, alterada, confirmar, d); !errors.Is(err, execucao.ErrLegado) {
		t.Fatal("A alteração da opção escapou da autoridade.")
	}
	if pedidos, _ := contagem(); pedidos != 0 {
		t.Fatal("Contato remoto antes da autoridade.")
	}
	r, err := rotina.ExecutarComDropbox(ctx, rotina.Agendado, a, confirmar, d)
	if err != nil || r.Decisao != agenda.Executar || r.CatalogoDropbox == nil {
		t.Fatalf("Backup agendado sem catálogo: %v", err)
	}
	m := r.CatalogoDropbox.Manifesto
	ambiente, dump := r.Conjunto.Base+"-ambiente.env.gpg", r.Conjunto.Base+".dump.gpg"
	nomes := []string{ambiente, ambiente + ".sha256", dump, dump + ".sha256", r.Conjunto.Base + ".confirmado.json"}
	baseLocal := filepath.Join(a.DiretorioCopia, r.Conjunto.Base)
	if itens, err := os.ReadDir(baseLocal); err != nil || len(itens) != len(nomes) {
		t.Fatal("Conjunto local não tem exatamente cinco membros.")
	}
	if _, enviados := contagem(); enviados != len(nomes) || len(m.Membros) != len(nomes) {
		t.Fatal("O catálogo e o espelho TLS não têm os cinco membros.")
	}
	copias := make(map[string]espelho.Membro)
	for _, membro := range m.Membros {
		copias[membro.Nome] = membro
	}
	j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
	registros, lerErr := os.ReadDir(a.RaizJournal)
	if err != nil || lerErr != nil || j.Pendente != "" || j.Encerradas != 1 || len(registros) != 1 {
		t.Fatal("Backup agendado não tem desfecho único.")
	}
	var fim struct{ Evidencia execucao.Evidencia }
	registro := filepath.Join(a.RaizJournal, registros[0].Name())
	desfecho := ler(filepath.Join(registro, "desfecho.json"))
	if json.Unmarshal(desfecho, &fim) != nil || fim.Evidencia.ProvaSHA256 != r.CatalogoDropbox.SHA256(a) {
		t.Fatal("Desfecho não fixa o catálogo de cinco membros.")
	}
	for _, b := range [][]byte{ler(filepath.Join(registro, "intencao.json")), desfecho} {
		if bytes.Contains(b, []byte(sentinela)) || bytes.Contains(b, []byte(fonte)) {
			t.Fatal("O journal expôs a fonte do ambiente.")
		}
	}
	restante := dir("releitura")
	baixada, err := d.Baixar(ctx, restante, m)
	if err != nil {
		t.Fatal(err)
	}
	for _, nome := range nomes {
		local := ler(filepath.Join(baseLocal, nome))
		remoto := ler(filepath.Join(baixada, r.Conjunto.Base, nome))
		if !bytes.Equal(local, remoto) || copias[nome].SHA256 != soma(remoto) || copias[nome].Bytes != int64(len(remoto)) ||
			bytes.Contains(remoto, []byte(sentinela)) || bytes.Contains(remoto, []byte(fonte)) {
			t.Fatalf("Membro não confirmado ou conteúdo indevido: %s", nome)
		}
	}
	if string(chaves(privado, nil, "--decrypt", filepath.Join(baixada, r.Conjunto.Base, ambiente))) != claro {
		t.Fatal("A decifra independente do ambiente baixado diverge da testemunha.")
	}
	if err := os.Remove(fonte); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(a.DiretorioCopia, filepath.Join(raiz, "origem-local-fora")); err != nil {
		t.Fatal(err)
	}
	rec := rotina.AdocaoRecuperacao{Origem: a, Banco: destino, DiretorioEstagio: dir("estagio"), ChaveiroRecuperacao: privado}
	prova := fim.Evidencia.ProvaSHA256
	e, err := rotina.RestaurarDropbox(ctx, rec, *r.CatalogoDropbox, prova, d,
		func(_ context.Context, atual rotina.AdocaoRecuperacao, pin string) error {
			if atual != rec || pin != prova || consulta(destino, "qa", "SELECT system_identifier::text FROM pg_control_system()") != destino.Cluster {
				return rotina.ErrAutoridade
			}
			return nil
		}, func(_ context.Context, b copia.Banco, schema string) (string, error) {
			if b != destino || schema != "public" || consulta(b, b.Nome, selecionar) != retrato || consulta(origem, origem.Nome, selecionar) != retrato {
				return "", errors.New("Retrato sintético do banco divergiu.")
			}
			return soma([]byte(retrato)), nil
		})
	if err != nil || e.Desfecho != execucao.Aplicado {
		t.Fatalf("Restauração isolada do banco falhou: %v", err)
	}
	if _, err := os.Lstat(fonte); !os.IsNotExist(err) {
		t.Fatal("A restauração recriou o app.env.")
	}
	if itens, err := os.ReadDir(rec.DiretorioEstagio); err != nil || len(itens) != 0 {
		t.Fatal("A restauração deixou artefatos no estágio.")
	}

	// A fonte explícita ausente mantém a tentativa pendente, sem fallback para dump.
	dSemFonte, adotadaSemFonte, _, _, contarSemFonte := espelho.CenarioTLS(t)
	semFonte := novaAdocao("sem-fonte", adotadaSemFonte)
	if r, err := rotina.ExecutarComDropbox(ctx, rotina.Agendado, semFonte, func(_ context.Context, atual rotina.Adocao) error {
		if atual != semFonte {
			return rotina.ErrAutoridade
		}
		return nil
	}, dSemFonte); !errors.Is(err, execucao.ErrIncerta) || r.CatalogoDropbox != nil || r.Conjunto.Base != "" {
		t.Fatal("A fonte ausente permitiu a cópia só do banco.")
	}
	if pedidos, _ := contarSemFonte(); pedidos != 0 {
		t.Fatal("A fonte ausente não bloqueou o espelho TLS.")
	}
	if entradas, err := os.ReadDir(semFonte.DiretorioCopia); err != nil || len(entradas) != 1 || entradas[0].Name() != ".copia.lock" {
		t.Fatal("A fonte ausente publicou artefatos locais.")
	}
	if j, err := execucao.InspecionarRetrato(semFonte.RaizJournal, semFonte.Alvo, ""); err != nil || j.Encerradas != 0 || j.Pendente == "" {
		t.Fatal("A intenção da fonte ausente não ficou pendente.")
	}

	// Revoga a revisão ao observar a publicação local, antes da primeira autenticação TLS.
	gravar(fonte, []byte(claro))
	d2, adotada2, _, _, contar2 := espelho.CenarioTLS(t)
	a2 := novaAdocao("revogada", adotada2)
	recusou := false
	r2, err := rotina.ExecutarComDropbox(ctx, rotina.Agendado, a2, func(_ context.Context, atual rotina.Adocao) error {
		if atual != a2 {
			return rotina.ErrAutoridade
		}
		itens, err := os.ReadDir(a2.DiretorioCopia)
		if err != nil {
			return err
		}
		for _, item := range itens {
			if item.IsDir() {
				recusou = true
				return rotina.ErrAutoridade
			}
		}
		return nil
	}, d2)
	if !recusou || !errors.Is(err, execucao.ErrIncerta) || r2.CatalogoDropbox != nil || r2.Conjunto.Base != "" {
		t.Fatal("A opção foi confirmada apesar da revogação antes do efeito remoto.")
	}
	if pedidos, _ := contar2(); pedidos != 0 {
		t.Fatal("A revogação não bloqueou a autenticação no espelho TLS.")
	}
	if j, err := execucao.InspecionarRetrato(a2.RaizJournal, a2.Alvo, ""); err != nil || j.Encerradas != 0 || j.Pendente == "" {
		t.Fatal("A intenção revogada não ficou pendente.")
	}
	t.Log("Cinco membros confirmados no backup agendado e no TLS; ambiente decifrado só pelo ensaio, sem restauração do app.env; revogação bloqueou autenticação.")

	for _, caso := range []struct {
		nome   string
		envios int
	}{
		{"publicacao-incerta", 1},
		{"releitura-final-divergente", 5},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			d, adotada, modoTLS, _, contar := espelho.CenarioTLS(t)
			a := novaAdocao(caso.nome, adotada)
			if caso.envios == 1 {
				modoTLS("resposta-perdida") // Um objeto é gravado antes da resposta de erro.
			}
			falhaFinal := false
			consultas := 0
			r, err := rotina.ExecutarComRetencaoLocal(ctx, rotina.Agendado, a, func(_ context.Context, atual rotina.Adocao) error {
				if atual != a {
					return rotina.ErrAutoridade
				}
				if _, enviados := contar(); caso.envios == 5 && enviados == 5 {
					// A autoridade vê todos os envios e corrompe só a resposta de download da próxima conferência.
					falhaFinal = true
					modoTLS("bytes")
				}
				return nil
			}, d, func(context.Context, rotina.Adocao, rotina.BackupConfirmado) (rotina.EstadoRetencaoLocal, error) {
				consultas++
				return rotina.EstadoRetencaoLocal{}, errors.New("A retenção não pode consultar o catálogo após falha do espelho.")
			})
			if !errors.Is(err, execucao.ErrIncerta) || r.Conjunto.Base != "" || r.CatalogoDropbox != nil || r.RetencaoLocal != nil || consultas != 0 {
				t.Fatalf("Falha do espelho não bloqueou a retenção: %v, consultas=%d", err, consultas)
			}
			if pedidos, enviados := contar(); pedidos <= enviados || enviados != caso.envios || falhaFinal != (caso.envios == 5) {
				t.Fatalf("Falha do espelho não exercitada na fase esperada: pedidos=%d, envios=%d", pedidos, enviados)
			}
			// Cinco envios e marcador remoto encerrado distinguem a falha de releitura da publicação parcial.
			if _, err := os.Lstat(adotada.Trava + ".upload.json"); (caso.envios == 1 && err != nil) || (caso.envios == 5 && !os.IsNotExist(err)) {
				t.Fatalf("Estado do marcador remoto incompatível com a fase da falha: %v", err)
			}
			j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, "")
			registros, lerErr := os.ReadDir(a.RaizJournal)
			if err != nil || lerErr != nil || j.Encerradas != 0 || j.Pendente == "" || len(registros) != 1 {
				t.Fatalf("O journal deve conter apenas o backup pendente: %+v, %v, %v", j, err, lerErr)
			}
		})
	}
}

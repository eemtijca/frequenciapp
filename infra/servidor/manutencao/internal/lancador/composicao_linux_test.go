// Exercita o carregamento da composição administrativa e dos pinos separados.
package lancador

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestComposicaoBackupCarregaSomenteComPinosExatos(t *testing.T) {
	d := raizPrivada(t)
	base := filepath.Dir(d)
	p := novoPerfil()
	perfilBytes := serializar(t, p)
	gravar(t, filepath.Join(d, "perfil.json"), perfilBytes)
	gravar(t, filepath.Join(d, "pinos.json"), serializar(t, pinosSinteticos(p, hashBytes(perfilBytes))))

	dir := func(nome string) string {
		caminho := filepath.Join(base, nome)
		precisa(t, os.Mkdir(caminho, 0700))
		return caminho
	}
	provaDir := dir("prova-temp")
	precisa(t, os.Chmod(provaDir, 0750))
	gravar(t, filepath.Join(provaDir, "fixture"), []byte("fixture"))
	selecao := dir("selecao")
	gravar(t, filepath.Join(selecao, "trava"), nil)
	helper := filepath.Join(base, "helper")
	gravar(t, helper, []byte("#!/bin/sh\nexit 0\n"))
	precisa(t, os.Chmod(helper, 0755))
	executor := filepath.Join(base, "executor")
	gravar(t, executor, []byte("#!/bin/sh\nexit 0\n"))
	precisa(t, os.Chmod(executor, 0755))
	setpriv := filepath.Join(base, "setpriv")
	gravar(t, setpriv, []byte("#!/bin/sh\nexit 0\n"))
	precisa(t, os.Chmod(setpriv, 0755))
	publicaProva, privadaProva, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	publicaCatalogo, _, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	chaveProva := filepath.Join(base, "prova.key")
	gravar(t, chaveProva, privadaProva)
	precisa(t, os.Chmod(chaveProva, 0600))
	token := filepath.Join(base, "dropbox.json")
	gravar(t, token, []byte(`{"clientId":"aplicativo","clientSecret":"segredo","refreshToken":"renovacao"}`))
	travaDropbox := filepath.Join(base, "dropbox.lock")
	gravar(t, travaDropbox, nil)
	catalogo := dir("catalogo")
	precisa(t, os.Chmod(catalogo, 0750))
	provaSocketDir := dir("prova-socket")
	precisa(t, os.Chmod(provaSocketDir, 0750))
	custodiaDir := dir("custodia")
	precisa(t, os.Chmod(custodiaDir, 0750))
	catalogoSocketDir := dir("catalogo-socket")
	precisa(t, os.Chmod(catalogoSocketDir, 0750))
	socket := filepath.Join(base, "corte.sock")
	socketCatalogo := filepath.Join(catalogoSocketDir, "custodia.sock")
	socketProva := filepath.Join(provaSocketDir, "prova.sock")
	journalSocketDir := dir("journal-socket")
	precisa(t, os.Chmod(journalSocketDir, 0750))
	socketJournal := filepath.Join(journalSocketDir, "journal.sock")
	guardiaoDir := dir("guardiao")
	precisa(t, os.Chmod(guardiaoDir, 0750))
	guardiaoSocket := filepath.Join(guardiaoDir, "guardiao.sock")
	publicaGuardiao, _, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	l, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: socket, Net: "unixpacket"})
	precisa(t, err)
	l.SetUnlinkOnClose(false)
	precisa(t, l.Close())
	lc, err := net.ListenUnix("unix", &net.UnixAddr{Name: socketCatalogo, Net: "unix"})
	precisa(t, err)
	lc.SetUnlinkOnClose(false)
	precisa(t, lc.Close())
	lp, err := net.ListenUnix("unix", &net.UnixAddr{Name: socketProva, Net: "unix"})
	precisa(t, err)
	lp.SetUnlinkOnClose(false)
	precisa(t, lp.Close())

	publicaSelecao, _, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	publicaCorte, _, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	comp := composicaoBackup{
		Versao: 1,
		Selecao: selecaoComposicao{
			Diretorio: selecao, Alvo: "fixture/supervisor", Contrato: 1,
			ChavePublica: base64Chave(publicaSelecao), TemporarioProva: provaDir,
			Helper: helper, Executor: executor, Setpriv: setpriv, SocketProva: socketProva,
			SocketJournal: socketJournal, Custodia: custodiaDir,
			Guardiao: guardiaoSocket, UnidadeGuardiao: "frequenciapp-guardiao-trava.service", ChaveGuardiao: base64Chave(publicaGuardiao),
			ChaveProva: base64Chave(publicaProva), ChavePrivadaProva: chaveProva,
			ChaveCatalogo: base64Chave(publicaCatalogo),
			UIDProva:      uint32(os.Geteuid()), GIDProva: uint32(os.Getegid()),
			UIDLancador: uint32(os.Geteuid()), GIDLancador: uint32(os.Getegid()),
			UIDExecutor: uint32(os.Geteuid()), GIDExecutor: uint32(os.Getegid()),
		},
		Corte: corteComposicao{
			Socket: socket, ChavePublica: base64Chave(publicaCorte), UIDPar: uint32(os.Geteuid()), GIDPar: uint32(os.Getegid()),
		},
		Dropbox: dropboxComposicao{
			Conta: "dbid:conta", Aplicativo: "aplicativo", Namespace: "123", PastaID: "id:pasta", Pasta: "/copias",
			ArquivoToken: token, Trava: travaDropbox, LimiteBytes: 1 << 20, PrazoPedidoMS: 5000,
		},
		Catalogo: catalogoComposicao{
			Diretorio: catalogo, MinimoConjuntos: 30, Socket: socketCatalogo,
			UIDCustodiante: uint32(os.Geteuid()), GIDCustodiante: uint32(os.Getegid()),
		},
	}
	compBytes := serializar(t, comp)
	gravar(t, filepath.Join(d, nomeComposicao), compBytes)

	pinos := pinosComposicao{Versao: 1, ComposicaoSHA256: hashBytes(compBytes), Recursos: make(map[string]pino)}
	for nome, r := range comp.recursos() {
		pinos.Recursos[nome], err = observarRecurso(r, uint32(os.Geteuid()))
		precisa(t, err)
	}
	pinos.Recursos["tokenDropbox"] = pino{
		Dispositivo: pinos.Recursos["tokenDropbox"].Dispositivo,
		Inode:       pinos.Recursos["tokenDropbox"].Inode,
		SHA256:      hashBytes([]byte(`{"clientId":"aplicativo","clientSecret":"segredo","refreshToken":"renovacao"}`)),
	}
	gravar(t, filepath.Join(d, nomePinosComposicao), serializar(t, pinos))

	f := fonte{d, uint32(os.Geteuid())}
	c, carregada, carregados, err := f.carregarComposicao()
	if err != nil {
		t.Fatal(err)
	}
	if carregada.Catalogo != comp.Catalogo || carregados.ComposicaoSHA256 != hashBytes(compBytes) ||
		c.identidadesComposicao[0].SHA256 != hashBytes(compBytes) ||
		c.identidadesComposicao[1].SHA256 != hashBytes(serializar(t, pinos)) {
		t.Fatal("composição carregada não vincula arquivos e pinos exatos")
	}
	cSemPerfil := c
	cSemPerfil.recursos = nil
	if !f.revalidar(cSemPerfil, false) {
		t.Fatal("composição íntegra não foi revalidada")
	}
	compOriginal := append([]byte(nil), compBytes...)
	if err := os.WriteFile(filepath.Join(d, nomeComposicao), append(compOriginal, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if f.revalidar(cSemPerfil, false) {
		t.Fatal("alteração da composição não foi detectada")
	}
	if err := os.WriteFile(filepath.Join(d, nomeComposicao), compOriginal, 0600); err != nil {
		t.Fatal(err)
	}
	credencialOriginal, err := os.ReadFile(token)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(token, append(credencialOriginal, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if f.revalidar(cSemPerfil, false) {
		t.Fatal("alteração do token não foi detectada")
	}
	if err := os.WriteFile(token, credencialOriginal, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := lerCredencialDropbox(token, pinos.Recursos["tokenDropbox"], f.uid); err != nil {
		t.Fatalf("credencial pinada recusada: %v", err)
	}
	if err := os.WriteFile(token, []byte(`{"clientId":"outro"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := lerCredencialDropbox(token, pinos.Recursos["tokenDropbox"], f.uid); err == nil {
		t.Fatal("credencial alterada foi aceita")
	}
	if comp.Selecao.UIDProva = 0; comp.valido(d) {
		t.Fatal("helper como root foi aceito")
	}
}

func base64Chave(chave ed25519.PublicKey) string {
	return base64.StdEncoding.EncodeToString(chave)
}

func TestEntradaCandidataRecusaBackupAgendadoSemCapacidade(t *testing.T) {
	var out bytes.Buffer
	if codigo := ExecutarLancador(t.Context(), []string{"backup", "agendado"}, &out, nil, nil); codigo != 3 || !strings.Contains(out.String(), "operacao_recusada") {
		t.Fatalf("lançador aceitou partida sem capacidade: código %d, saída %s", codigo, out.String())
	}
	out.Reset()
	if codigo := ExecutarBackupAgendado(t.Context(), []string{"backup", "agendado"}, &out); codigo != 3 || !strings.Contains(out.String(), "operacao_recusada") {
		t.Fatalf("executor aceitou partida sem capacidade: código %d, saída %s", codigo, out.String())
	}
}

func TestEntradaCandidataRecusaForaDoBackupAgendado(t *testing.T) {
	for _, args := range [][]string{nil, {"backup"}, {"backup", "manual"}, {"status"}, {"backup", "agendado", "extra"}} {
		var out bytes.Buffer
		if codigo := ExecutarBackupAgendado(t.Context(), args, &out); codigo != 3 || !strings.Contains(out.String(), "operacao_recusada") {
			t.Fatalf("executor %v: código %d, saída %s", args, codigo, out.String())
		}
		out.Reset()
		if codigo := ExecutarLancador(t.Context(), args, &out, nil, nil); codigo != 3 || !strings.Contains(out.String(), "operacao_recusada") {
			t.Fatalf("lançador %v: código %d, saída %s", args, codigo, out.String())
		}
	}
}

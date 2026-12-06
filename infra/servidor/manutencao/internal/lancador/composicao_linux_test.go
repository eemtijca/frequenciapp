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
	gravar(t, filepath.Join(dir("prova"), "fixture"), []byte("fixture"))
	selecao := dir("selecao")
	gravar(t, filepath.Join(selecao, "trava"), nil)
	helper := filepath.Join(base, "helper")
	gravar(t, helper, []byte("#!/bin/sh\nexit 0\n"))
	precisa(t, os.Chmod(helper, 0700))
	token := filepath.Join(base, "dropbox.json")
	gravar(t, token, []byte(`{"clientId":"aplicativo","clientSecret":"segredo","refreshToken":"renovacao"}`))
	travaDropbox := filepath.Join(base, "dropbox.lock")
	gravar(t, travaDropbox, nil)
	catalogo := dir("catalogo")
	socket := filepath.Join(base, "corte.sock")
	l, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: socket, Net: "unixpacket"})
	precisa(t, err)
	l.SetUnlinkOnClose(false)
	precisa(t, l.Close())

	publicaSelecao, _, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	publicaCorte, _, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	comp := composicaoBackup{
		Versao: 1,
		Selecao: selecaoComposicao{
			Diretorio: selecao, Alvo: "fixture/supervisor", Contrato: 1,
			ChavePublica: base64Chave(publicaSelecao), TemporarioProva: filepath.Join(base, "prova"),
			Helper: helper, UIDProva: uint32(os.Geteuid()), GIDProva: uint32(os.Getegid()),
		},
		Corte: corteComposicao{
			Socket: socket, ChavePublica: base64Chave(publicaCorte), UIDPar: uint32(os.Geteuid()), GIDPar: uint32(os.Getegid()),
		},
		Dropbox: dropboxComposicao{
			Conta: "dbid:conta", Aplicativo: "aplicativo", Namespace: "123", PastaID: "id:pasta", Pasta: "/copias",
			ArquivoToken: token, Trava: travaDropbox, LimiteBytes: 1 << 20, PrazoPedidoMS: 5000,
		},
		Catalogo: catalogoComposicao{Diretorio: catalogo, MinimoConjuntos: 30},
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

func TestEntradaCandidataRecusaForaDoBackupAgendado(t *testing.T) {
	for _, args := range [][]string{nil, {"backup"}, {"backup", "manual"}, {"status"}, {"backup", "agendado", "extra"}} {
		var out bytes.Buffer
		if codigo := ExecutarBackupAgendado(t.Context(), args, &out); codigo != 3 || !strings.Contains(out.String(), "operacao_recusada") {
			t.Fatalf("%v: código %d, saída %s", args, codigo, out.String())
		}
	}
}

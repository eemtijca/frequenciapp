// Cobre a CLI operacional, o perfil e o estado de manutenção.
package manutencao

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
)

func perfilTeste(t *testing.T) Perfil {
	t.Helper()
	base := t.TempDir()
	dir := func(nome string) string {
		t.Helper()
		p := filepath.Join(base, nome)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	exec := func(nome string) string {
		t.Helper()
		p := filepath.Join(base, nome)
		if err := os.WriteFile(p, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	controle, copia := dir("controle"), dir("copia")
	estagio := dir("estagio")
	chaveiro := dir("chaveiro")
	espelhoDir := dir("espelho")
	socketOrigem := dir("socket-origem")
	socketDestino := dir("socket-destino")
	trava := filepath.Join(copia, ".copia.lock")
	if err := os.WriteFile(trava, nil, 0600); err != nil {
		t.Fatal(err)
	}
	postgres := dir("postgres")
	for _, nome := range []string{"pg_dump", "pg_restore", "psql"} {
		if err := os.WriteFile(filepath.Join(postgres, nome), []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	p := Perfil{
		Versao: 1, Nome: "lab", Modo: "laboratorio", DestinoPerfil: "lab-destino",
		RaizControle: controle, RaizCopia: copia, RaizEstagio: estagio,
		Trava: trava, DiretorioPostgres: postgres, Schema: "public",
		Banco:              bancoConfig{Socket: socketOrigem, Porta: 55432, Usuario: "ensaio", Nome: "qa", Cluster: "101"},
		DestinoRestauracao: bancoConfig{Socket: socketDestino, Porta: 55433, Usuario: "ensaio", Nome: "qa", Cluster: "202"},
		GPG:                gpgConfig{Binario: exec("gpg"), Chaveiro: chaveiro, Destinatario: strings.Repeat("A", 40)},
		Espelho:            espelhoConfig{Diretorio: espelhoDir, Rclone: exec("rclone")},
	}
	anterior := CaminhoPerfil
	CaminhoPerfil = filepath.Join(base, "perfil.json")
	t.Cleanup(func() { CaminhoPerfil = anterior })
	gravarPerfilTeste(t, p)
	return p
}

func gravarPerfilTeste(t *testing.T, p Perfil) {
	t.Helper()
	b, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(CaminhoPerfil, b, 0600); err != nil {
		t.Fatal(err)
	}
}

func executarJSON(t *testing.T, args ...string) (int, envelope, map[string]any) {
	t.Helper()
	var saida, erros bytes.Buffer
	codigo := Executar(args, &saida, &erros)
	var e envelope
	if err := json.Unmarshal(saida.Bytes(), &e); err != nil {
		t.Fatalf("saída não é JSON: %q (%v)", saida.String(), err)
	}
	dados, _ := e.Dados.(map[string]any)
	return codigo, e, dados
}

func TestSemComandoMostraAjudaSemEfeito(t *testing.T) {
	var saida, erros bytes.Buffer
	if c := Executar(nil, &saida, &erros); c != 0 || !strings.Contains(saida.String(), "Uso: frequenciapp-manutencao-lab") || erros.Len() != 0 {
		t.Fatalf("ajuda: codigo=%d saida=%q erros=%q", c, saida.String(), erros.String())
	}
}

func TestJSONDeVersao(t *testing.T) {
	var saida, erros bytes.Buffer
	if c := Executar([]string{"versao", "--json"}, &saida, &erros); c != 0 {
		t.Fatalf("versao: %d %q %q", c, saida.String(), erros.String())
	}
	var e envelope
	if json.Unmarshal(saida.Bytes(), &e) != nil || e.VersaoEsquema != 1 || e.Comando != "versao" || e.Codigo != 0 || e.Dados == nil {
		t.Fatalf("envelope inválido: %s", saida.String())
	}
}

func TestSituacaoSemPerfilRecusa(t *testing.T) {
	anterior := CaminhoPerfil
	CaminhoPerfil = filepath.Join(t.TempDir(), "ausente.json")
	t.Cleanup(func() { CaminhoPerfil = anterior })
	var saida, erros bytes.Buffer
	if c := Executar([]string{"situacao", "--json"}, &saida, &erros); c != 3 {
		t.Fatalf("situacao sem perfil: %d %s", c, saida.String())
	}
	var e envelope
	if json.Unmarshal(saida.Bytes(), &e) != nil || e.Motivo != "perfil_nao_autorizado" {
		t.Fatalf("motivo inesperado: %s", saida.String())
	}
}

func TestSimularNaoCriaEstado(t *testing.T) {
	p := perfilTeste(t)
	var saida, erros bytes.Buffer
	if c := Executar([]string{"backup", "criar", "--simular", "--json"}, &saida, &erros); c != 0 {
		t.Fatalf("simular: %d %s %s", c, saida.String(), erros.String())
	}
	if _, err := os.Lstat(p.estadoDir()); !os.IsNotExist(err) {
		t.Fatalf("simulação criou estado: %v", err)
	}
	if !strings.Contains(saida.String(), `"simulado":true`) {
		t.Fatalf("saída sem simulado: %s", saida.String())
	}
}

func TestListarInventarioVazioConhecido(t *testing.T) {
	p := perfilTeste(t)
	if err := os.Mkdir(p.estadoDir(), 0700); err != nil {
		t.Fatal(err)
	}
	var saida, erros bytes.Buffer
	if c := Executar([]string{"backup", "listar", "--json"}, &saida, &erros); c != 0 || !strings.Contains(saida.String(), `"conjuntos":[]`) {
		t.Fatalf("inventário vazio: %d %s", c, saida.String())
	}
}

func TestRestaurarExigeConfirmacao(t *testing.T) {
	perfilTeste(t)
	conjunto := "frequenciapp-20261207T120000Z-deadbeef"
	var saida, erros bytes.Buffer
	if c := Executar([]string{"restaurar", "--conjunto", conjunto, "--origem", "local", "--destino", "lab-destino"}, &saida, &erros); c != 3 {
		t.Fatalf("restore sem confirmação: %d %s", c, saida.String())
	}
}

func TestRestaurarFlagInvalidaRetornaUso(t *testing.T) {
	for _, json := range []string{"--json", "--json=true", "-json"} {
		codigo, e, _ := executarJSON(t, "restaurar", "--foo", json)
		if codigo != 2 || e.Motivo != "uso_invalido" {
			t.Fatalf("flag inválida com %s: codigo=%d motivo=%s", json, codigo, e.Motivo)
		}
	}
}

func TestVersaoAceitaFormasDeJSON(t *testing.T) {
	for _, json := range []string{"--json", "-json", "--json=true", "-json=true"} {
		codigo, e, _ := executarJSON(t, "versao", json)
		if codigo != 0 || e.Comando != "versao" {
			t.Fatalf("versão com %s: codigo=%d comando=%s", json, codigo, e.Comando)
		}
	}
}

func TestPerfilRecusaModoAberto(t *testing.T) {
	perfilTeste(t)
	if err := os.Chmod(CaminhoPerfil, 0666); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(CaminhoPerfil, 0600) })
	codigo, e, _ := executarJSON(t, "situacao", "--json")
	if codigo != 3 || e.Motivo != "perfil_nao_autorizado" {
		t.Fatalf("perfil aberto: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestPerfilRecusaSymlink(t *testing.T) {
	perfilTeste(t)
	link := filepath.Join(t.TempDir(), "perfil-link.json")
	if err := os.Symlink(CaminhoPerfil, link); err != nil {
		t.Fatal(err)
	}
	anterior := CaminhoPerfil
	CaminhoPerfil = link
	t.Cleanup(func() { CaminhoPerfil = anterior })
	codigo, e, _ := executarJSON(t, "situacao", "--json")
	if codigo != 3 || e.Motivo != "perfil_nao_autorizado" {
		t.Fatalf("perfil symlink: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestPerfilRecusaTravaForaDaCopia(t *testing.T) {
	p := perfilTeste(t)
	p.Trava = filepath.Join(p.RaizControle, "manutencao.lock")
	if err := os.WriteFile(p.Trava, nil, 0600); err != nil {
		t.Fatal(err)
	}
	gravarPerfilTeste(t, p)
	codigo, e, _ := executarJSON(t, "situacao", "--json")
	if codigo != 3 || e.Motivo != "perfil_nao_autorizado" {
		t.Fatalf("trava separada: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestPerfilRecusaRaizSobreposta(t *testing.T) {
	p := perfilTeste(t)
	p.RaizEstagio = filepath.Join(p.RaizControle, "estagio")
	if err := os.Mkdir(p.RaizEstagio, 0700); err != nil {
		t.Fatal(err)
	}
	gravarPerfilTeste(t, p)
	codigo, e, _ := executarJSON(t, "situacao", "--json")
	if codigo != 3 || e.Motivo != "perfil_nao_autorizado" {
		t.Fatalf("raiz sobreposta: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestPerfilRecusaHardlink(t *testing.T) {
	perfilTeste(t)
	link := filepath.Join(t.TempDir(), "perfil-hardlink.json")
	if err := os.Link(CaminhoPerfil, link); err != nil {
		t.Fatal(err)
	}
	anterior := CaminhoPerfil
	CaminhoPerfil = link
	t.Cleanup(func() { CaminhoPerfil = anterior })
	codigo, e, _ := executarJSON(t, "situacao", "--json")
	if codigo != 3 || e.Motivo != "perfil_nao_autorizado" {
		t.Fatalf("perfil hardlink: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestPerfilRecusaExecutavelSymlink(t *testing.T) {
	p := perfilTeste(t)
	link := filepath.Join(t.TempDir(), "gpg-link")
	if err := os.Symlink(p.GPG.Binario, link); err != nil {
		t.Fatal(err)
	}
	p.GPG.Binario = link
	gravarPerfilTeste(t, p)
	codigo, e, _ := executarJSON(t, "situacao", "--json")
	if codigo != 3 || e.Motivo != "perfil_nao_autorizado" {
		t.Fatalf("executável symlink: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestTravaCompartilhadaBloqueiaBackup(t *testing.T) {
	p := perfilTeste(t)
	sessao, err := copia.AbrirSessao(p.RaizCopia, p.Trava)
	if err != nil {
		t.Fatal(err)
	}
	defer sessao.Fechar()
	codigo, e, _ := executarJSON(t, "backup", "criar", "--json")
	if codigo != 5 || e.Motivo != "trava_ocupada" {
		t.Fatalf("trava compartilhada: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestConciliarPendenciaDeBackup(t *testing.T) {
	p := perfilTeste(t)
	tentativa := "77777777-7777-4777-8777-777777777777"
	if err := gravarEstado(p, Estado{Tentativa: tentativa, Operacao: operacaoBackup,
		Formato: "go", CapturaIniciadaEm: time.Now().UTC(), Local: estadoIncerto, Remoto: estadoAusente}); err != nil {
		t.Fatal(err)
	}
	codigo, e, _ := executarJSON(t, "backup", "conciliar", "--tentativa", tentativa, "--decisao", "recusar", "--json")
	if codigo != 0 || e.Motivo != "conciliada" {
		t.Fatalf("conciliação: codigo=%d motivo=%s", codigo, e.Motivo)
	}
	estados, _, err := lerEstados(p)
	if err != nil {
		t.Fatal(err)
	}
	if pendente := pendenciaBackup(estados); pendente != nil {
		t.Fatalf("pendência não foi conciliada: %+v", pendente)
	}
	_, _, dados := executarJSON(t, "situacao", "--json")
	if lista, ok := dados["conciliadas"].([]any); !ok || len(lista) != 1 {
		t.Fatalf("conciliação ausente da situação: %#v", dados["conciliadas"])
	}
	codigo, e, _ = executarJSON(t, "backup", "conciliar", "--tentativa", tentativa, "--decisao", "recusar", "--json")
	if codigo != 0 || e.Motivo != "ja_conciliada" {
		t.Fatalf("conciliação repetida: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestConciliarRecusaTentativaConfirmada(t *testing.T) {
	p := perfilTeste(t)
	tentativa := "88888888-8888-4888-8888-888888888888"
	if err := gravarEstado(p, Estado{Tentativa: tentativa, Operacao: operacaoBackup,
		Conjunto: "frequenciapp-20261207T120000Z-deadbeef", ReciboSHA256: strings.Repeat("a", 64),
		Formato: "go", CapturaIniciadaEm: time.Now().UTC(), Local: estadoConfirmado, Remoto: estadoConfirmado}); err != nil {
		t.Fatal(err)
	}
	codigo, e, _ := executarJSON(t, "backup", "conciliar", "--tentativa", tentativa, "--decisao", "recusar", "--json")
	if codigo != 3 || e.Motivo != "tentativa_nao_pendente" {
		t.Fatalf("conciliação de confirmada: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestConciliarPendenciaDeRestauracao(t *testing.T) {
	p := perfilTeste(t)
	tentativa := "99999999-9999-4999-8999-999999999999"
	if err := gravarEstado(p, Estado{Tentativa: tentativa, Operacao: operacaoRestauracao,
		Conjunto: "frequenciapp-20261207T120000Z-deadbeef", Formato: "go", CapturaIniciadaEm: time.Now().UTC(),
		Origem: "local", Destino: p.DestinoPerfil, DestinoBanco: p.DestinoRestauracao.Nome,
		DestinoCluster: p.DestinoRestauracao.Cluster, Efeito: efeitoIncerto}); err != nil {
		t.Fatal(err)
	}
	codigo, e, _ := executarJSON(t, "backup", "conciliar", "--tentativa", tentativa, "--decisao", "recusar", "--json")
	if codigo != 3 || e.Motivo != "restauracao_nao_conciliavel" {
		t.Fatalf("conciliação de restauração: codigo=%d motivo=%s", codigo, e.Motivo)
	}
	estados, _, err := lerEstados(p)
	if err != nil {
		t.Fatal(err)
	}
	if pendente := pendenciaRestauracao(estados, p.DestinoRestauracao.Nome, p.DestinoRestauracao.Cluster); pendente == nil {
		t.Fatal("restauração pendente foi liberada sem prova")
	}
}

func TestRestauracaoBloqueiaMesmoBancoAposRenomearPerfil(t *testing.T) {
	p := perfilTeste(t)
	conjunto := "frequenciapp-20261207T120000Z-deadbeef"
	if err := gravarEstado(p, Estado{Tentativa: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", Operacao: operacaoBackup,
		Conjunto: conjunto, ReciboSHA256: strings.Repeat("a", 64), Formato: "go", CapturaIniciadaEm: time.Now().UTC(),
		Local: estadoConfirmado, Remoto: estadoConfirmado}); err != nil {
		t.Fatal(err)
	}
	if err := gravarEstado(p, Estado{Tentativa: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", Operacao: operacaoRestauracao,
		Conjunto: conjunto, Formato: "go", CapturaIniciadaEm: time.Now().UTC(), Origem: "local",
		Destino: "perfil-antigo", DestinoBanco: p.DestinoRestauracao.Nome,
		DestinoCluster: p.DestinoRestauracao.Cluster, Efeito: efeitoIncerto}); err != nil {
		t.Fatal(err)
	}
	codigo, e, _ := executarJSON(t, "restaurar", "--conjunto", conjunto, "--origem", "local",
		"--destino", p.DestinoPerfil, "--confirmar", "--json")
	if codigo != 4 || e.Motivo != "pendencia_aberta" {
		t.Fatalf("renomear perfil liberou o banco: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestRestauracaoSemIdentidadeCompletaBloqueia(t *testing.T) {
	p := perfilTeste(t)
	conjunto := "frequenciapp-20261207T120000Z-deadbeef"
	if err := gravarEstado(p, Estado{Tentativa: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", Operacao: operacaoBackup,
		Conjunto: conjunto, ReciboSHA256: strings.Repeat("a", 64), Formato: "go", CapturaIniciadaEm: time.Now().UTC(),
		Local: estadoConfirmado, Remoto: estadoConfirmado}); err != nil {
		t.Fatal(err)
	}
	if err := gravarEstado(p, Estado{Tentativa: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", Operacao: operacaoRestauracao,
		Conjunto: conjunto, Formato: "go", CapturaIniciadaEm: time.Now().UTC(), Origem: "local",
		Destino: p.DestinoPerfil, Efeito: efeitoIncerto}); err != nil {
		t.Fatal(err)
	}
	codigo, e, _ := executarJSON(t, "restaurar", "--conjunto", conjunto, "--origem", "local",
		"--destino", p.DestinoPerfil, "--confirmar", "--json")
	if codigo != 4 || e.Motivo != "pendencia_aberta" {
		t.Fatalf("identidade incompleta liberou destino: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestBackupPendenteBloqueiaNovaCopia(t *testing.T) {
	p := perfilTeste(t)
	if err := gravarEstado(p, Estado{Tentativa: "11111111-1111-4111-8111-111111111111", Operacao: operacaoBackup,
		Formato: "go", CapturaIniciadaEm: time.Now().UTC(), Local: estadoIncerto, Remoto: estadoAusente}); err != nil {
		t.Fatal(err)
	}
	codigo, e, _ := executarJSON(t, "backup", "criar", "--json")
	if codigo != 4 || e.Motivo != "pendencia_aberta" {
		t.Fatalf("pendência de backup: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestRestauracaoPendenteBloqueiaMesmoDestino(t *testing.T) {
	p := perfilTeste(t)
	conjunto := "frequenciapp-20261207T120000Z-deadbeef"
	if err := gravarEstado(p, Estado{Tentativa: "22222222-2222-4222-8222-222222222222", Operacao: operacaoBackup,
		Conjunto: conjunto, ReciboSHA256: strings.Repeat("a", 64), Formato: "go", CapturaIniciadaEm: time.Now().UTC(),
		Local: estadoConfirmado, Remoto: estadoConfirmado}); err != nil {
		t.Fatal(err)
	}
	if err := gravarEstado(p, Estado{Tentativa: "33333333-3333-4333-8333-333333333333", Operacao: operacaoRestauracao,
		Conjunto: conjunto, Formato: "go", CapturaIniciadaEm: time.Now().UTC(), Origem: "local",
		Destino: p.DestinoPerfil, DestinoBanco: p.DestinoRestauracao.Nome,
		DestinoCluster: p.DestinoRestauracao.Cluster, Efeito: efeitoIncerto}); err != nil {
		t.Fatal(err)
	}
	codigo, e, _ := executarJSON(t, "restaurar", "--conjunto", conjunto, "--origem", "local",
		"--destino", p.DestinoPerfil, "--confirmar", "--json")
	if codigo != 4 || e.Motivo != "pendencia_aberta" {
		t.Fatalf("pendência de restauração: codigo=%d motivo=%s", codigo, e.Motivo)
	}
}

func TestRestaurarRegistraIntencaoAntesDoEfeito(t *testing.T) {
	p := perfilTeste(t)
	conjunto := "frequenciapp-20261207T120000Z-deadbeef"
	if err := gravarEstado(p, Estado{Tentativa: "44444444-4444-4444-8444-444444444444", Operacao: operacaoBackup,
		Conjunto: conjunto, ReciboSHA256: strings.Repeat("a", 64), Formato: "go", CapturaIniciadaEm: time.Now().UTC(),
		Local: estadoConfirmado, Remoto: estadoConfirmado}); err != nil {
		t.Fatal(err)
	}
	codigo, _, _ := executarJSON(t, "restaurar", "--conjunto", conjunto, "--origem", "local",
		"--destino", p.DestinoPerfil, "--confirmar", "--json")
	if codigo == 0 {
		t.Fatal("restauração sem conjunto real não deveria confirmar")
	}
	estados, inventario, err := lerEstados(p)
	if err != nil || inventario != estadoConhecido {
		t.Fatalf("estado após restauração: %s %v", inventario, err)
	}
	encontrada := false
	for _, e := range estados {
		if operacaoDe(e) == operacaoRestauracao {
			encontrada = true
			if e.Origem != "local" || e.Destino != p.DestinoPerfil || e.Efeito != efeitoRecusado {
				t.Fatalf("intenção de restauração incompleta: %+v", e)
			}
		}
	}
	if !encontrada {
		t.Fatal("restauração não registrou intenção")
	}
}

func TestSituacaoPendenciasVaziaNaoENula(t *testing.T) {
	p := perfilTeste(t)
	if err := os.Mkdir(p.estadoDir(), 0700); err != nil {
		t.Fatal(err)
	}
	codigo, _, dados := executarJSON(t, "situacao", "--json")
	if codigo != 0 {
		t.Fatalf("situacao: %d", codigo)
	}
	if _, ok := dados["estado_build"]; !ok {
		t.Fatal("situacao sem estado_build")
	}
	pendencias, ok := dados["pendencias"].([]any)
	if !ok || pendencias == nil || len(pendencias) != 0 {
		t.Fatalf("pendencias deveria ser lista vazia: %#v", dados["pendencias"])
	}
}

func TestListarIncluiConjuntoIncerto(t *testing.T) {
	p := perfilTeste(t)
	conjunto := "frequenciapp-20261207T120000Z-deadbeef"
	reciboSHA256 := strings.Repeat("a", 64)
	if err := gravarEstado(p, Estado{Tentativa: "55555555-5555-4555-8555-555555555555", Operacao: operacaoBackup,
		Conjunto: conjunto, ReciboSHA256: reciboSHA256, Formato: "go", CapturaIniciadaEm: time.Now().UTC(),
		Local: estadoIncerto, Remoto: estadoAusente}); err != nil {
		t.Fatal(err)
	}
	codigo, _, dados := executarJSON(t, "backup", "listar", "--json")
	if codigo != 0 {
		t.Fatalf("listar: %d", codigo)
	}
	lista, ok := dados["conjuntos"].([]any)
	if !ok || len(lista) != 1 {
		t.Fatalf("conjunto incerto ausente da lista: %#v", dados["conjuntos"])
	}
	item, _ := lista[0].(map[string]any)
	if item["reciboSha256"] != reciboSHA256 {
		t.Fatalf("hash do recibo ausente da lista: %#v", item)
	}
}

func TestEstadoRecusaSymlink(t *testing.T) {
	p := perfilTeste(t)
	if err := os.Mkdir(p.estadoDir(), 0700); err != nil {
		t.Fatal(err)
	}
	fora := filepath.Join(t.TempDir(), "estado.json")
	if err := os.WriteFile(fora, []byte(`{"versao":1}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(fora, filepath.Join(p.estadoDir(), "66666666-6666-4666-8666-666666666666.json")); err != nil {
		t.Fatal(err)
	}
	if _, inventario, err := lerEstados(p); err == nil || inventario != estadoDesconhecido {
		t.Fatalf("estado symlink aceito: %s %v", inventario, err)
	}
}

func TestEstadoDuravel(t *testing.T) {
	p := perfilTeste(t)
	e := Estado{Tentativa: "11111111-1111-4111-8111-111111111111", Operacao: operacaoBackup, Formato: "go",
		CapturaIniciadaEm: time.Now().UTC(), Local: estadoPendente, Remoto: estadoAusente}
	if err := gravarEstado(p, e); err != nil {
		t.Fatal(err)
	}
	estados, inventario, err := lerEstados(p)
	if err != nil || inventario != estadoConhecido || len(estados) != 1 || estados[0].Tentativa != e.Tentativa {
		t.Fatalf("estado: %+v %s %v", estados, inventario, err)
	}
}

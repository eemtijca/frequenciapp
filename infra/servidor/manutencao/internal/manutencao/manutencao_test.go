package manutencao

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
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
	estagio := filepath.Join(controle, "estagio")
	if err := os.Mkdir(estagio, 0700); err != nil {
		t.Fatal(err)
	}
	chaveiro := dir("chaveiro")
	espelhoDir := dir("espelho")
	socketOrigem := dir("socket-origem")
	socketDestino := dir("socket-destino")
	trava := filepath.Join(controle, "manutencao.lock")
	if err := os.WriteFile(trava, nil, 0600); err != nil {
		t.Fatal(err)
	}
	p := Perfil{
		Versao: 1, Nome: "lab", Modo: "laboratorio", DestinoPerfil: "lab-destino",
		RaizControle: controle, RaizCopia: copia, RaizEstagio: estagio,
		Trava: trava, DiretorioPostgres: dir("postgres"), Schema: "public",
		Banco:              bancoConfig{Socket: socketOrigem, Porta: 55432, Usuario: "ensaio", Nome: "qa", Cluster: "101"},
		DestinoRestauracao: bancoConfig{Socket: socketDestino, Porta: 55433, Usuario: "ensaio", Nome: "qa", Cluster: "202"},
		GPG:                gpgConfig{Binario: exec("gpg"), Chaveiro: chaveiro, Destinatario: strings.Repeat("A", 40)},
		Espelho:            espelhoConfig{Diretorio: espelhoDir, Rclone: exec("rclone")},
	}
	b, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	anterior := CaminhoPerfil
	CaminhoPerfil = filepath.Join(base, "perfil.json")
	t.Cleanup(func() { CaminhoPerfil = anterior })
	if err := os.WriteFile(CaminhoPerfil, b, 0600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestSemComandoMostraAjudaSemEfeito(t *testing.T) {
	var saida, erros bytes.Buffer
	if c := Executar(nil, &saida, &erros); c != 0 || !strings.Contains(saida.String(), "Uso: frequenciapp-manutencao") || erros.Len() != 0 {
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

func TestEstadoDuravel(t *testing.T) {
	p := perfilTeste(t)
	e := Estado{Tentativa: "11111111-1111-4111-8111-111111111111", Formato: "go",
		CapturaIniciadaEm: time.Now().UTC(), Local: estadoPendente, Remoto: estadoAusente}
	if err := gravarEstado(p, e); err != nil {
		t.Fatal(err)
	}
	estados, inventario, err := lerEstados(p)
	if err != nil || inventario != "conhecido" || len(estados) != 1 || estados[0].Tentativa != e.Tentativa {
		t.Fatalf("estado: %+v %s %v", estados, inventario, err)
	}
}

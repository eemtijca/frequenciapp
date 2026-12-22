// Testes de revisão: pipeline, recusa do scratch, manifesto e apresentação.
package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"

	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

type executorFalso struct {
	respostas map[string]string
	chamadas  []Comando
}

func (e *executorFalso) Executar(_ context.Context, c Comando) error {
	e.chamadas = append(e.chamadas, c)
	if slices.Contains(c.Args, scriptConferirTerminoNoBanco) {
		_, err := io.WriteString(c.Stdout, "0\n")
		return err
	}
	juntos := strings.Join(c.Args, " ")
	for chave, resposta := range e.respostas {
		if strings.Contains(juntos, chave) {
			if c.Stdout != nil {
				_, _ = io.WriteString(c.Stdout, resposta)
			}
			return nil
		}
	}
	return nil
}

func (e *executorFalso) Iniciar(context.Context, Comando) (Processo, error) {
	return nil, fmt.Errorf("iniciar não suportado no dublê")
}

func (e *executorFalso) contem(chave string) bool {
	for _, chamada := range e.chamadas {
		if strings.Contains(strings.Join(chamada.Args, " "), chave) {
			return true
		}
	}
	return false
}

func TestExecutarFluxoFalhaConsumidor(t *testing.T) {
	ex := executorReal{atrasoEspera: 300 * time.Millisecond}
	inicio := time.Now()
	resultado := executarFluxo(context.Background(), ex,
		Comando{Nome: "sh", Args: []string{"-c", "exec sleep 5"}},
		Comando{Nome: "sh", Args: []string{"-c", "exit 1"}},
	)
	if resultado.ErroConsumidor == nil || resultado.ErroProdutor == nil {
		t.Fatalf("erros: produtor=%v consumidor=%v", resultado.ErroProdutor, resultado.ErroConsumidor)
	}
	if resultado.LadoPrincipal != "consumidor" {
		t.Fatalf("lado principal: %s", resultado.LadoPrincipal)
	}
	if decorrido := time.Since(inicio); decorrido > 4*time.Second {
		t.Fatalf("pipeline demorou %s para encerrar", decorrido)
	}
}

func TestExecutarFluxoFalhaProdutor(t *testing.T) {
	ex := executorReal{atrasoEspera: 300 * time.Millisecond}
	inicio := time.Now()
	resultado := executarFluxo(context.Background(), ex,
		Comando{Nome: "sh", Args: []string{"-c", "exit 1"}},
		Comando{Nome: "sh", Args: []string{"-c", "cat >/dev/null; exec sleep 5"}},
	)
	if resultado.ErroProdutor == nil || resultado.ErroConsumidor == nil {
		t.Fatalf("erros: produtor=%v consumidor=%v", resultado.ErroProdutor, resultado.ErroConsumidor)
	}
	if resultado.LadoPrincipal != "produtor" {
		t.Fatalf("lado principal: %s", resultado.LadoPrincipal)
	}
	if decorrido := time.Since(inicio); decorrido > 4*time.Second {
		t.Fatalf("pipeline demorou %s para encerrar", decorrido)
	}
}

const (
	privilegioLimitadoJSON = `{"papel":"frequencia","criaBanco":true,"limitado":true,"isolado":true}`
	privilegioSuperJSON    = `{"papel":"frequencia","criaBanco":true,"limitado":false,"isolado":false}`
	privilegioAcessoJSON   = `{"papel":"frequencia","criaBanco":true,"limitado":true,"isolado":false}`
	hashComposeTeste       = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
)

func TestRcloneNaoHerdaSeletores(t *testing.T) {
	bin := t.TempDir()
	t.Setenv("PATH", bin+":/usr/bin:/bin")
	t.Setenv("RCLONE_CONFIG", filepath.Join(bin, "outra.conf"))
	t.Setenv("RCLONE_CONFIG_DESTINO_TYPE", "local")
	t.Setenv("RCLONE_TRANSFERS", "2")
	t.Setenv("RCLONE_CONFIG_PASS", "senha-sintetica")
	if err := os.WriteFile(filepath.Join(bin, "rclone"), []byte(`#!/bin/sh
set -eu
test "$1" = --ask-password=false
test "$2" = --config
test "$3" = /rclone-qa.conf
test "$4" = listremotes
test -z "${RCLONE_CONFIG+x}${RCLONE_CONFIG_DESTINO_TYPE+x}${RCLONE_TRANSFERS+x}"
test "$RCLONE_CONFIG_PASS" = senha-sintetica
printf 'config local conferida'
`), 0o700); err != nil {
		t.Fatal(err)
	}
	var saida bytes.Buffer
	cfg := config{ArquivoRclone: "/rclone-qa.conf"}
	if err := cfg.executarRclone(t.Context(), executorReal{}, nil, &saida, io.Discard, "listremotes"); err != nil {
		t.Fatal(err)
	}
	if saida.String() != "config local conferida" {
		t.Fatalf("saída inesperada: %q", saida.String())
	}
}

func respostasComposeValido() map[string]string {
	return map[string]string{
		"config --format json": `{"name":"frequenciapp-teste","services":{"db":{}}}`,
		"config --hash":        "db " + hashComposeTeste + "\n",
		"ps -q":                hashComposeTeste + "\n",
		"inspect --format":     hashComposeTeste + "|frequenciapp-teste|db|" + hashComposeTeste + "|true\n",
	}
}

func TestRestaurarDestinoNaoVazioNaoDescarta(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.CFG.tentativaBanco = &tentativaBanco{token: "frequenciapp-man-teste", scratchDescarte: "frequenciapp-descarte-teste"}
	manifestoAtual := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	membro := *membroDump(manifestoAtual)
	arquivo, err := os.Open(filepath.Join(ambiente.CFG.DiretorioBackup, membro.Nome))
	if err != nil {
		t.Fatal(err)
	}
	defer arquivo.Close()
	falso := &executorFalso{respostas: map[string]string{
		"privilegio_restauracao":         privilegioLimitadoJSON,
		"SELECT oid::text":               "12345\n",
		"SELECT count(*) FROM pg_tables": "1\n",
	}}
	_, _, _, _, err = restaurarScratch(context.Background(), falso, ambiente.CFG, "frequencia-restore-12345678", manifestoAtual, membro, arquivo, "")
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "destino_nao_vazio" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if falso.contem("reserva=") || falso.contem("pg_restore") || falso.contem("dropdb") {
		t.Fatal("o banco scratch não comprovado chegou a ser restaurado ou reservado para descarte")
	}
}

func TestRestaurarUsuarioSuperusuario(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	manifestoAtual := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	membro := *membroDump(manifestoAtual)
	arquivo, err := os.Open(filepath.Join(ambiente.CFG.DiretorioBackup, membro.Nome))
	if err != nil {
		t.Fatal(err)
	}
	defer arquivo.Close()
	falso := &executorFalso{respostas: map[string]string{"privilegio_restauracao": privilegioSuperJSON}}
	_, _, _, _, err = restaurarScratch(context.Background(), falso, ambiente.CFG, "frequencia-restore-12345678", manifestoAtual, membro, arquivo, "")
	exigirFalhaTeste(t, err, codigoRecusa)
	if falso.contem("createdb -w") {
		t.Fatal("o scratch foi criado antes da prova de privilégio")
	}
}

func TestRestaurarUsuarioComAcessoAoBancoProtegido(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	manifestoAtual := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	membro := *membroDump(manifestoAtual)
	arquivo, err := os.Open(filepath.Join(ambiente.CFG.DiretorioBackup, membro.Nome))
	if err != nil {
		t.Fatal(err)
	}
	defer arquivo.Close()
	falso := &executorFalso{respostas: map[string]string{"privilegio_restauracao": privilegioAcessoJSON}}
	_, _, _, _, err = restaurarScratch(context.Background(), falso, ambiente.CFG, "frequencia-restore-12345678", manifestoAtual, membro, arquivo, "")
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "privilegio_excessivo" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if falso.contem("createdb -w") {
		t.Fatal("o scratch foi criado apesar do acesso ao banco protegido")
	}
}

func TestValidarComposeServicoAusente(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	falso := &executorFalso{respostas: map[string]string{
		"config --format json": `{"name":"frequenciapp-teste","services":{"outro":{}}}`,
	}}
	err := ambiente.CFG.validarCompose(context.Background(), falso)
	f := exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "servico_ausente" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	falso = &executorFalso{respostas: respostasComposeValido()}
	if err := ambiente.CFG.validarCompose(context.Background(), falso); err != nil {
		t.Fatalf("serviço presente recusado: %v", err)
	}
	respostas := respostasComposeValido()
	respostas["inspect --format"] = "outro|frequenciapp-teste|db\n"
	falso = &executorFalso{respostas: respostas}
	err = ambiente.CFG.validarCompose(context.Background(), falso)
	f = exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "instalacao_incompativel" {
		t.Fatalf("motivo: %s", f.motivo)
	}
}

func TestManifestoFluxoVazio(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	m.Membros[0].Bytes = 0
	m.TamanhoTotal = 0
	err := m.validar(m.Conjunto)
	exigirFalhaTeste(t, err, codigoRecusa)
}

func TestManifestoDumpAmbiguo(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	segundo := m.Membros[0]
	segundo.Nome = strings.Replace(segundo.Nome, ".dump.age", "-outro.dump.age", 1)
	m.Membros = append(m.Membros, segundo)
	m.TamanhoTotal += segundo.Bytes
	err := m.validar(m.Conjunto)
	exigirFalhaTeste(t, err, codigoRecusa)
}

func TestManifestoDumpCifraDesconhecida(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	m.Membros[0].Nome = strings.Replace(m.Membros[0].Nome, ".dump.age", ".dump.txt", 1)
	err := m.validar(m.Conjunto)
	exigirFalhaTeste(t, err, codigoRecusa)
}

func TestManifestoMembroExtraRejeitado(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	extra := membroManifesto{Nome: m.Conjunto + ".extra", Sha256: m.Membros[0].Sha256, Bytes: 1}
	m.Membros = append(m.Membros, extra)
	m.TamanhoTotal += extra.Bytes
	err := m.validar(m.Conjunto)
	exigirFalhaTeste(t, err, codigoRecusa)
}

func TestManifestoExcedeLimite(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	tabelas := make(map[string]int64, 60000)
	for i := 0; i < 60000; i++ {
		tabelas[fmt.Sprintf("tabela_%05d", i)] = 1
	}
	m.Tabelas = tabelas
	_, _, err := serializarManifesto(m)
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "formato_invalido" {
		t.Fatalf("motivo: %s", f.motivo)
	}
}

func TestRestaurarSemTerminalNaoPergunta(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	devNull, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer devNull.Close()
	falso := &executorFalso{respostas: respostasComposeValido()}
	var erros bytes.Buffer
	_, err = comandoRestaurar(context.Background(), falso, &opcoes{
		comando:  "restaurar",
		config:   ambiente.Caminho,
		conjunto: "frequenciapp-20261215T120000Z-abcdef12",
		origem:   "local",
	}, devNull, &erros)
	f := exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "confirmacao_ausente" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if strings.Contains(erros.String(), "Digite SIM") {
		t.Fatalf("prompt emitido sem terminal: %s", erros.String())
	}
}

type processoVazio struct{}

type escritorFechavel struct{ io.Writer }

func (escritorFechavel) Close() error { return nil }

func (processoVazio) Stdin() io.WriteCloser { return escritorFechavel{io.Discard} }
func (processoVazio) Stdout() io.ReadCloser {
	return io.NopCloser(strings.NewReader("00000003-00000001-1\n"))
}
func (processoVazio) Stderr() io.Reader { return strings.NewReader("") }
func (processoVazio) Wait() error       { return nil }

type executorVazio struct{}

func (executorVazio) Executar(_ context.Context, c Comando) error {
	if slices.Contains(c.Args, scriptConferirTerminoNoBanco) {
		_, err := io.WriteString(c.Stdout, "0\n")
		return err
	}
	return nil
}
func (executorVazio) Iniciar(context.Context, Comando) (Processo, error) { return processoVazio{}, nil }

func TestCriarConjuntoFluxoVazioNaoPublica(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	var erros bytes.Buffer
	_, err := criarConjunto(context.Background(), executorVazio{}, ambiente.CFG, nil, &erros)
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "falha_cifra" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	entradas, err := os.ReadDir(ambiente.CFG.DiretorioBackup)
	if err != nil {
		t.Fatal(err)
	}
	if len(entradas) != 0 {
		t.Fatalf("fluxo vazio deixou arquivos: %v", entradas)
	}
}

func TestManifestoNaoSubstitui(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	caminho := caminhoManifesto(ambiente.CFG.DiretorioBackup, m.Conjunto)
	antes, err := os.ReadFile(caminho)
	if err != nil {
		t.Fatal(err)
	}
	m.Tabelas["qa_alunos"] = 99
	_, err = escreverManifesto(caminho, m)
	exigirFalhaTeste(t, err, codigoRecusa)
	depois, err := os.ReadFile(caminho)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(antes, depois) {
		t.Fatal("o manifesto existente foi substituído")
	}
}

func TestRestaurarLocalExigeOrigemDoBackup(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	_, _, _, _, limpar, err := obterConjuntoLocal(ambiente.CFG, m.Conjunto)
	if limpar != nil {
		limpar()
	}
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "origem_nao_comprovada" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if err := prepararDiretorioEstado(ambiente.CFG); err != nil {
		t.Fatal(err)
	}
	bytesManifesto, err := os.ReadFile(caminhoManifesto(ambiente.CFG.DiretorioBackup, m.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	if err := escreverOrigemLocal(ambiente.CFG, m, hashBytes(bytesManifesto)); err != nil {
		t.Fatal(err)
	}
	_, _, _, arquivo, limpar, err := obterConjuntoLocal(ambiente.CFG, m.Conjunto)
	if err != nil {
		t.Fatal(err)
	}
	defer limpar()
	defer arquivo.Close()
}

func TestEscritaAtomicaNaoSubstitui(t *testing.T) {
	dir := t.TempDir()
	caminho := filepath.Join(dir, "manifesto.json")
	if err := escreverArquivoAtomico(caminho, []byte("antigo\n"), 0o600, false); err != nil {
		t.Fatal(err)
	}
	err := escreverArquivoAtomico(caminho, []byte("novo\n"), 0o600, false)
	exigirFalhaTeste(t, err, codigoRecusa)
	dados, err := os.ReadFile(caminho)
	if err != nil || string(dados) != "antigo\n" {
		t.Fatalf("bytes após colisão: %q, erro: %v", dados, err)
	}
}

func TestConfigEstadoConjuntosIncompativel(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	criarDiretorioTeste(t, ambiente.CFG.DiretorioEstado, 0o700)
	escreverTeste(t, filepath.Join(ambiente.CFG.DiretorioEstado, "conjuntos"), "arquivo", 0o600)
	_, err := carregarConfig(ambiente.Caminho)
	f := exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "configuracao_invalida" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	var saida, erros strings.Builder
	codigo := executar([]string{"validar-config", "--config", ambiente.Caminho, "--json"}, &saida, &erros, strings.NewReader(""))
	if codigo != codigoUso {
		t.Fatalf("validar-config retornou %d: %s", codigo, saida.String())
	}
}

func TestConfigEstadoModoIncompativelSemAlterar(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	criarDiretorioTeste(t, ambiente.CFG.DiretorioEstado, 0o755)
	_, err := carregarConfig(ambiente.Caminho)
	f := exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "configuracao_invalida" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	info, err := os.Stat(ambiente.CFG.DiretorioEstado)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o755 {
		t.Fatalf("o modo do diretório existente foi alterado para %o", info.Mode().Perm())
	}
}

func TestConfigEstadoPaiAusente(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.Mapa["diretorioEstado"] = filepath.Join(ambiente.Dir, "ausente", "estado")
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	_, err := carregarConfig(ambiente.Caminho)
	exigirFalhaTeste(t, err, codigoUso)
}

func TestConfigCaminhoCanonico(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.Mapa["arquivoEnvCompose"] = filepath.Join(ambiente.Dir, ".", "app.env")
	ambiente.Mapa["caminhoTrava"] = filepath.Join(ambiente.Dir, "lock", ".", "manutencao.lock")
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	cfg, err := carregarConfig(ambiente.Caminho)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ArquivoEnvCompose != filepath.Join(ambiente.Dir, "app.env") {
		t.Fatalf("caminho de ambiente não foi normalizado: %s", cfg.ArquivoEnvCompose)
	}
	if cfg.CaminhoTrava != filepath.Join(ambiente.Dir, "lock", "manutencao.lock") {
		t.Fatalf("caminho da trava não foi normalizado: %s", cfg.CaminhoTrava)
	}
}

func TestConfigUsuarioRestauracaoEfetivo(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	if ambiente.CFG.usuarioRestauracaoEfetivo() != "frequencia_restauracao" {
		t.Fatalf("usuário efetivo: %s", ambiente.CFG.usuarioRestauracaoEfetivo())
	}
	ambiente.Mapa["usuarioRestauracao"] = ""
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	cfg, err := carregarConfig(ambiente.Caminho)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.usuarioRestauracaoEfetivo() != "frequencia" {
		t.Fatalf("fallback: %s", cfg.usuarioRestauracaoEfetivo())
	}
}

func TestConfigFlagNaoConsomeJson(t *testing.T) {
	var saida, erros strings.Builder
	codigo := executar([]string{"backup", "--config", "--json"}, &saida, &erros, strings.NewReader(""))
	if codigo != codigoUso {
		t.Fatalf("código %d", codigo)
	}
	if !strings.Contains(saida.String(), `"ok":false`) || !strings.Contains(saida.String(), "uso_invalido") {
		t.Fatalf("envelope: %s", saida.String())
	}
}

func TestTerminalFalso(t *testing.T) {
	devNull, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer devNull.Close()
	if ehTerminal(devNull) {
		t.Fatal("arquivo de caracteres comum foi tratado como terminal")
	}
	leitura, escrita, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer leitura.Close()
	defer escrita.Close()
	if ehTerminal(leitura) || ehTerminal(escrita) {
		t.Fatal("pipe foi tratado como terminal")
	}
	if ehTerminal(strings.NewReader("SIM\n")) {
		t.Fatal("leitor em memória foi tratado como terminal")
	}
}

func TestSituacaoMantemUltimaConfirmacao(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	antigo := criarManifestoNomeTeste(t, ambiente.CFG.DiretorioBackup,
		"frequenciapp-20261215T120000Z-aaaaaaaa", time.Now().Add(-time.Hour))
	novo := criarManifestoNomeTeste(t, ambiente.CFG.DiretorioBackup,
		"frequenciapp-20261215T130000Z-bbbbbbbb", time.Now())
	criarConfirmacaoTeste(t, ambiente.CFG, antigo)
	conjuntos, err := listarConjuntos(ambiente.CFG)
	if err != nil {
		t.Fatal(err)
	}
	confirmacoes, err := listarConfirmacoes(ambiente.CFG)
	if err != nil {
		t.Fatal(err)
	}
	if len(conjuntos) != 2 || conjuntos[0].Nome != novo.Conjunto {
		t.Fatalf("ordem: %+v", conjuntos)
	}
	if len(confirmacoes) != 1 || confirmacoes[0].Nome != antigo.Conjunto || confirmacoes[0].EspelhoLocal != "corresponde" {
		t.Fatalf("confirmações: %+v", confirmacoes)
	}
	mensagem := montarMensagemSituacao(ambiente.CFG, conjuntos, &conjuntos[0], &conjuntos[0], confirmacoes, 0, 1, 0)
	if !strings.Contains(mensagem, "Última confirmação remota: "+antigo.Conjunto) {
		t.Fatalf("mensagem sem última confirmação histórica:\n%s", mensagem)
	}
	if err := os.Remove(caminhoManifesto(ambiente.CFG.DiretorioBackup, antigo.Conjunto)); err != nil {
		t.Fatal(err)
	}
	confirmacoes, err = listarConfirmacoes(ambiente.CFG)
	if err != nil {
		t.Fatal(err)
	}
	if len(confirmacoes) != 1 || confirmacoes[0].Nome != antigo.Conjunto || confirmacoes[0].EspelhoLocal != "ausente" {
		t.Fatalf("confirmação histórica sem espelho: %+v", confirmacoes)
	}
	mensagem = montarMensagemSituacao(ambiente.CFG, conjuntos[:1], &conjuntos[0], &conjuntos[0], confirmacoes, 0, 1, 0)
	if !strings.Contains(mensagem, "Última confirmação remota: "+antigo.Conjunto) || !strings.Contains(mensagem, "sem espelho local; não autoriza restauração") {
		t.Fatalf("mensagem sem histórico ou aviso de espelho:\n%s", mensagem)
	}
}

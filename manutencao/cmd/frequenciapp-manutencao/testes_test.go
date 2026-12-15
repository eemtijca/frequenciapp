// Testes unitários de configuração, manifesto, parser, contagens e trava.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type ambienteTeste struct {
	Dir     string
	Caminho string
	Mapa    map[string]any
	CFG     *config
}

func criarAmbienteTeste(t *testing.T) *ambienteTeste {
	t.Helper()
	dir := t.TempDir()
	escreverTeste(t, filepath.Join(dir, "compose.yml"), "services:\n  db:\n    image: postgres:17-alpine\n", 0o644)
	escreverTeste(t, filepath.Join(dir, "app.env"), "", 0o600)
	escreverTeste(t, filepath.Join(dir, "ops.env"), "", 0o600)
	escreverTeste(t, filepath.Join(dir, "rclone.conf"), "[destino]\ntype = local\n", 0o600)
	criarDiretorioTeste(t, filepath.Join(dir, "backup"), 0o700)
	criarDiretorioTeste(t, filepath.Join(dir, "lock"), 0o700)
	mapa := map[string]any{
		"esquema":            1,
		"diretorioCompose":   dir,
		"arquivosCompose":    []string{"compose.yml"},
		"arquivoEnvCompose":  filepath.Join(dir, "app.env"),
		"arquivoEnvOperacao": filepath.Join(dir, "ops.env"),
		"projeto":            "frequenciapp-teste",
		"servicoBanco":       "db",
		"nomeBanco":          "frequencia",
		"usuarioBanco":       "frequencia",
		"usuarioRestauracao": "frequencia_restauracao",
		"diretorioBackup":    filepath.Join(dir, "backup"),
		"diretorioEstado":    filepath.Join(dir, "estado"),
		"remoto":             "destino:/tmp/remoto-teste",
		"arquivoRclone":      filepath.Join(dir, "rclone.conf"),
		"caminhoTrava":       filepath.Join(dir, "lock", "manutencao.lock"),
		"cifra": map[string]any{
			"tipo":         "age",
			"destinatario": "age1teste",
		},
		"atualizacao": map[string]any{
			"habilitada":        false,
			"canal":             "release",
			"release":           "ultima",
			"referenciaMain":    "origin/main",
			"permitirMigracoes": false,
			"imagem":            "exemplo/frequenciapp",
		},
	}
	caminho := filepath.Join(dir, "manutencao.json")
	gravarMapaConfig(t, caminho, mapa)
	cfg, err := carregarConfig(caminho)
	if err != nil {
		t.Fatalf("configuração de teste inválida: %v", err)
	}
	return &ambienteTeste{Dir: dir, Caminho: caminho, Mapa: mapa, CFG: cfg}
}

func escreverTeste(t *testing.T, caminho, conteudo string, modo os.FileMode) {
	t.Helper()
	if err := os.WriteFile(caminho, []byte(conteudo), modo); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(caminho, modo); err != nil {
		t.Fatal(err)
	}
}

func criarDiretorioTeste(t *testing.T, caminho string, modo os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(caminho, modo); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(caminho, modo); err != nil {
		t.Fatal(err)
	}
}

func gravarMapaConfig(t *testing.T, caminho string, mapa map[string]any) {
	t.Helper()
	dados, err := json.MarshalIndent(mapa, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	escreverTeste(t, caminho, string(dados)+"\n", 0o600)
}

func exigirFalhaTeste(t *testing.T, err error, codigo int) *falha {
	t.Helper()
	if err == nil {
		t.Fatal("esperava uma falha")
	}
	f, ok := err.(*falha)
	if !ok {
		t.Fatalf("falha de tipo inesperado: %T", err)
	}
	if f.codigo != codigo {
		t.Fatalf("código %d, esperava %d: %s", f.codigo, codigo, f.mensagem)
	}
	return f
}

func TestConfigValida(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	if ambiente.CFG.Esquema != 1 || ambiente.CFG.Cifra.Tipo != "age" {
		t.Fatalf("configuração carregada de forma inesperada: %+v", ambiente.CFG)
	}
	if len(ambiente.CFG.arquivosComposeAbsolutos()) != 1 {
		t.Fatalf("arquivos Compose: %v", ambiente.CFG.arquivosComposeAbsolutos())
	}
	if ambiente.CFG.DiretorioEstado != filepath.Join(ambiente.Dir, "estado") {
		t.Fatalf("diretório de estado: %s", ambiente.CFG.DiretorioEstado)
	}
}

func TestConfigRecusaChaveDesconhecida(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.Mapa["extra"] = true
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	_, err := carregarConfig(ambiente.Caminho)
	exigirFalhaTeste(t, err, codigoUso)
}

func TestConfigRecusaSemEstado(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	delete(ambiente.Mapa, "diretorioEstado")
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	_, err := carregarConfig(ambiente.Caminho)
	exigirFalhaTeste(t, err, codigoUso)
}

func TestConfigRecusaRemotoSemRclone(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.Mapa["arquivoRclone"] = filepath.Join(ambiente.Dir, "nao-existe.conf")
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	_, err := carregarConfig(ambiente.Caminho)
	exigirFalhaTeste(t, err, codigoUso)
}

func TestConfigRecusaModoColetivo(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	if err := os.Chmod(ambiente.Caminho, 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := carregarConfig(ambiente.Caminho)
	exigirFalhaTeste(t, err, codigoUso)
}

func TestConfigRecusaAgeComChavePublica(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.Mapa["cifra"].(map[string]any)["arquivoChavePublica"] = filepath.Join(ambiente.Dir, "publica.asc")
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	_, err := carregarConfig(ambiente.Caminho)
	exigirFalhaTeste(t, err, codigoUso)
}

func TestConfigAceitaGPG(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	publica := filepath.Join(ambiente.Dir, "publica.asc")
	escreverTeste(t, publica, "chave publica sintetica", 0o644)
	ambiente.Mapa["cifra"] = map[string]any{
		"tipo":                "gpg",
		"destinatario":        "teste@escola.exemplo",
		"arquivoChavePublica": publica,
	}
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	cfg, err := carregarConfig(ambiente.Caminho)
	if err != nil {
		t.Fatalf("gpg deveria ser aceito: %v", err)
	}
	if cfg.Cifra.Tipo != "gpg" {
		t.Fatalf("tipo: %s", cfg.Cifra.Tipo)
	}
}

func TestConfigRecusaCanal(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.Mapa["atualizacao"].(map[string]any)["canal"] = "auto"
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	_, err := carregarConfig(ambiente.Caminho)
	exigirFalhaTeste(t, err, codigoUso)
}

func TestConfigRecusaArquivoComposeAusente(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	ambiente.Mapa["arquivosCompose"] = []string{"nao-existe.yml"}
	gravarMapaConfig(t, ambiente.Caminho, ambiente.Mapa)
	_, err := carregarConfig(ambiente.Caminho)
	exigirFalhaTeste(t, err, codigoUso)
}

func TestVersaoJSON(t *testing.T) {
	var saida, erros bytes.Buffer
	codigo := executar([]string{"versao", "--json"}, &saida, &erros, strings.NewReader(""))
	if codigo != 0 {
		t.Fatalf("código %d: %s", codigo, erros.String())
	}
	var corpo map[string]any
	if err := json.Unmarshal(saida.Bytes(), &corpo); err != nil {
		t.Fatal(err)
	}
	if corpo["ok"] != true || corpo["comando"] != "versao" {
		t.Fatalf("resposta: %s", saida.String())
	}
}

func TestUsoDesconhecidoJSON(t *testing.T) {
	var saida, erros bytes.Buffer
	codigo := executar([]string{"desconhecido", "--json"}, &saida, &erros, strings.NewReader(""))
	if codigo != codigoUso {
		t.Fatalf("código %d", codigo)
	}
	var corpo map[string]any
	if err := json.Unmarshal(saida.Bytes(), &corpo); err != nil {
		t.Fatal(err)
	}
	if corpo["ok"] != false || corpo["motivo"] != "uso_invalido" {
		t.Fatalf("resposta: %s", saida.String())
	}
}

func TestAjuda(t *testing.T) {
	var saida, erros bytes.Buffer
	codigo := executar([]string{"--ajuda"}, &saida, &erros, strings.NewReader(""))
	if codigo != 0 || !strings.Contains(saida.String(), "Comandos:") {
		t.Fatalf("código %d: %s", codigo, saida.String())
	}
}

func TestAnalisarArgumentos(t *testing.T) {
	op, err := analisarArgumentos([]string{"restaurar", "--conjunto", "frequenciapp-20261215T120000Z-abcdef12", "--origem=remoto", "--confirmar", "--config", "/tmp/x.json", "--json"})
	if err != nil {
		t.Fatal(err)
	}
	if op.comando != "restaurar" || op.origem != "remoto" || !op.confirmar || !op.json || op.config != "/tmp/x.json" {
		t.Fatalf("opções: %+v", op)
	}
}

func TestVerificarRecusaOrigem(t *testing.T) {
	_, err := analisarArgumentos([]string{"verificar", "--conjunto", "frequenciapp-20261215T120000Z-abcdef12", "--origem", "local"})
	exigirFalhaTeste(t, err, codigoUso)
}

func TestRestaurarSemConjuntoJSON(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	var saida, erros bytes.Buffer
	codigo := executar([]string{"restaurar", "--config", ambiente.Caminho, "--json"}, &saida, &erros, strings.NewReader(""))
	if codigo != codigoUso {
		t.Fatalf("código %d: %s", codigo, saida.String())
	}
	var corpo map[string]any
	if err := json.Unmarshal(saida.Bytes(), &corpo); err != nil {
		t.Fatal(err)
	}
	if corpo["motivo"] != "uso_invalido" {
		t.Fatalf("resposta: %s", saida.String())
	}
}

func TestConfirmarRemotoExigeConfirmacao(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	var saida, erros bytes.Buffer
	codigo := executar([]string{
		"confirmar-remoto", "--conjunto", "frequenciapp-20261215T120000Z-abcdef12",
		"--config", ambiente.Caminho, "--json",
	}, &saida, &erros, strings.NewReader(""))
	if codigo != codigoUso {
		t.Fatalf("código %d: %s", codigo, saida.String())
	}
	if !strings.Contains(saida.String(), "confirmacao_ausente") {
		t.Fatalf("resposta: %s", saida.String())
	}
}

func TestTravaOcupada(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	primeira, err := travar(ambiente.CFG)
	if err != nil {
		t.Fatal(err)
	}
	_, err = travar(ambiente.CFG)
	exigirFalhaTeste(t, err, codigoTrava)
	primeira.liberar()
	terceira, err := travar(ambiente.CFG)
	if err != nil {
		t.Fatalf("trava deveria ser liberada: %v", err)
	}
	terceira.liberar()
}

func criarManifestoTeste(t *testing.T, dir string) *manifesto {
	t.Helper()
	return criarManifestoNomeTeste(t, dir, "frequenciapp-20261215T120000Z-abcdef12", time.Now().UTC())
}

func criarManifestoNomeTeste(t *testing.T, dir, conjunto string, criadoEm time.Time) *manifesto {
	t.Helper()
	nomeMembro := conjunto + ".dump.age"
	dados := []byte("conteudo cifrado sintetico")
	escreverTeste(t, filepath.Join(dir, nomeMembro), string(dados), 0o600)
	hash := hashBytes(dados)
	membro := membroManifesto{Nome: nomeMembro, Sha256: hash, Bytes: int64(len(dados))}
	if err := escreverSha(caminhoShaMembro(dir, nomeMembro), hash, nomeMembro); err != nil {
		t.Fatal(err)
	}
	m := &manifesto{
		Conjunto:         conjunto,
		CriadoEm:         criadoEm.UTC().Format(time.RFC3339),
		Banco:            "frequencia",
		VersaoFormato:    1,
		TamanhoTotal:     int64(len(dados)),
		Membros:          []membroManifesto{membro},
		Tabelas:          map[string]int64{"qa_alunos": 2, "qa_frequencias": 3},
		TabelaTestemunha: &testemunha{Nome: "qa_alunos", Ordenacao: "id", Md5: "3de59b9d6b166def86b0418737374b42"},
	}
	if err := m.validar(conjunto); err != nil {
		t.Fatal(err)
	}
	if _, err := escreverManifesto(caminhoManifesto(dir, conjunto), m); err != nil {
		t.Fatal(err)
	}
	return m
}

func criarConfirmacaoTeste(t *testing.T, cfg *config, m *manifesto) {
	t.Helper()
	if err := prepararDiretorioEstado(cfg); err != nil {
		t.Fatal(err)
	}
	bytesManifesto, err := os.ReadFile(caminhoManifesto(cfg.DiretorioBackup, m.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	membro := membroDump(m)
	if membro == nil {
		t.Fatal("manifesto sem dump")
	}
	c := &confirmacao{
		Conjunto:        m.Conjunto,
		Destino:         cfg.Remoto,
		EvidenciaOrigem: evidenciaOrigemLocal,
		ManifestoSha256: hashBytes(bytesManifesto),
		MembroSha256:    membro.Sha256,
		ConferidoEm:     time.Now().UTC().Format(time.RFC3339),
		RelidoEm:        time.Now().UTC().Format(time.RFC3339),
	}
	if err := escreverConfirmacao(caminhoConfirmacao(cfg, m.Conjunto), c); err != nil {
		t.Fatal(err)
	}
}

func TestManifestoLocal(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	lido, bytesManifesto, err := lerManifesto(caminhoManifesto(ambiente.CFG.DiretorioBackup, m.Conjunto))
	if err != nil {
		t.Fatal(err)
	}
	if lido.Conjunto != m.Conjunto || hashBytes(bytesManifesto) == "" {
		t.Fatalf("manifesto lido: %+v", lido)
	}
	if err := verificarMembroLocal(ambiente.CFG.DiretorioBackup, lido.Membros[0]); err != nil {
		t.Fatal(err)
	}
}

func TestMembroCorrompido(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	caminho := filepath.Join(ambiente.CFG.DiretorioBackup, m.Membros[0].Nome)
	if err := os.WriteFile(caminho, []byte("outro conteudo"), 0o600); err != nil {
		t.Fatal(err)
	}
	err := verificarMembroLocal(ambiente.CFG.DiretorioBackup, m.Membros[0])
	exigirFalhaTeste(t, err, codigoRecusa)
}

func TestShaDivergente(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	caminho := caminhoShaMembro(ambiente.CFG.DiretorioBackup, m.Membros[0].Nome)
	escreverTeste(t, caminho, strings.Repeat("0", 64)+"  "+m.Membros[0].Nome+"\n", 0o600)
	err := verificarMembroLocal(ambiente.CFG.DiretorioBackup, m.Membros[0])
	exigirFalhaTeste(t, err, codigoRecusa)
}

func TestNomeConjuntoInvalido(t *testing.T) {
	if err := validarNomeConjunto("../../etc/passwd"); err == nil {
		t.Fatal("nome inválido foi aceito")
	}
	if err := validarNomeConjunto("frequenciapp-20261215T120000Z-abcdef12"); err != nil {
		t.Fatal(err)
	}
}

func TestSituacaoConjuntos(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	m := criarManifestoTeste(t, ambiente.CFG.DiretorioBackup)
	criarConfirmacaoTeste(t, ambiente.CFG, m)
	conjuntos, err := listarConjuntos(ambiente.CFG)
	if err != nil || len(conjuntos) != 1 || !conjuntos[0].Confirmado {
		t.Fatalf("conjuntos: %+v, erro: %v", conjuntos, err)
	}
	if !strings.Contains(montarMensagemSituacao(ambiente.CFG, conjuntos, &conjuntos[0], &conjuntos[0], nil, conjuntos[0].Bytes, 1, 0), "cópia remota conferida") {
		t.Fatal("mensagem sem confirmação remota")
	}
	if err := os.Remove(caminhoConfirmacao(ambiente.CFG, m.Conjunto)); err != nil {
		t.Fatal(err)
	}
	conjuntos, err = listarConjuntos(ambiente.CFG)
	if err != nil || len(conjuntos) != 1 || conjuntos[0].Confirmado {
		t.Fatalf("conjuntos sem confirmação: %+v, erro: %v", conjuntos, err)
	}
}

func TestConsultarTabelas(t *testing.T) {
	consulta := func(sql string) (string, error) {
		switch {
		case strings.Contains(sql, "json_agg(json_build_object"):
			return `[{"nome":"qa_alunos","pk":["id"]},{"nome":"qa_sem_pk","pk":null}]`, nil
		case strings.Contains(sql, "count(*)"):
			return "3", nil
		case strings.Contains(sql, "md5("):
			return "3de59b9d6b166def86b0418737374b42", nil
		default:
			return "", fmt.Errorf("sql inesperado: %s", sql)
		}
	}
	tabelas, testemunha, err := consultarTabelas(consulta)
	if err != nil {
		t.Fatal(err)
	}
	if tabelas["qa_alunos"] != 3 || tabelas["qa_sem_pk"] != 3 {
		t.Fatalf("contagens: %+v", tabelas)
	}
	if testemunha == nil || testemunha.Nome != "qa_alunos" || testemunha.Ordenacao != "id" {
		t.Fatalf("testemunha: %+v", testemunha)
	}
}

func TestCompararTabelas(t *testing.T) {
	m := &manifesto{
		Tabelas:          map[string]int64{"qa_alunos": 2},
		TabelaTestemunha: &testemunha{Nome: "qa_alunos", Ordenacao: "id", Md5: "3de59b9d6b166def86b0418737374b42"},
	}
	if err := compararTabelas(m, map[string]int64{"qa_alunos": 2}, m.TabelaTestemunha); err != nil {
		t.Fatal(err)
	}
	err := compararTabelas(m, map[string]int64{"qa_alunos": 3}, m.TabelaTestemunha)
	exigirFalhaTeste(t, err, codigoRecusa)
	if err := compararTabelas(m, map[string]int64{"qa_alunos": 2, "qa_extra": 0}, m.TabelaTestemunha); err == nil {
		t.Fatal("tabela extra foi aceita")
	}
}

func TestSnapshotValido(t *testing.T) {
	if !snapshotValido("00000003-0000001B-1") {
		t.Fatal("snapshot válido recusado")
	}
	if snapshotValido("../../x") || snapshotValido("") {
		t.Fatal("snapshot inválido aceito")
	}
}

func TestCitarIdentificador(t *testing.T) {
	if citarIdentificador(`qa"alunos`) != `"qa""alunos"` {
		t.Fatal(citarIdentificador(`qa"alunos`))
	}
}

func TestNomeScratch(t *testing.T) {
	nome, err := nomeScratch("frequencia")
	if err != nil || !strings.Contains(nome, "-restore-") {
		t.Fatalf("nome: %s, erro: %v", nome, err)
	}
	longo := strings.Repeat("a", 63)
	nome, err = nomeScratch(longo)
	if err != nil || len(nome) > 63 {
		t.Fatalf("nome longo: %s (%d), erro: %v", nome, len(nome), err)
	}
}

func TestIdentidadeAge(t *testing.T) {
	dir := t.TempDir()
	caminho := filepath.Join(dir, "age.txt")
	escreverTeste(t, caminho, "AGE-SECRET-KEY-1 exemplo", 0o600)
	if err := validarIdentidadeAge(caminho); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(caminho, 0o644); err != nil {
		t.Fatal(err)
	}
	exigirFalhaTeste(t, validarIdentidadeAge(caminho), codigoUso)
}

func TestGerarNomeConjunto(t *testing.T) {
	nome, err := gerarNomeConjunto()
	if err != nil {
		t.Fatal(err)
	}
	if !regexConjunto.MatchString(nome) {
		t.Fatalf("nome: %s", nome)
	}
	outro, err := gerarNomeConjunto()
	if err != nil || nome == outro {
		t.Fatalf("nomes repetidos: %s %s", nome, outro)
	}
}

func TestPrepararRcloneTemporario(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	copia, limpar, err := prepararRcloneTemporario(ambiente.CFG)
	if err != nil {
		t.Fatal(err)
	}
	defer limpar()
	if copia.ArquivoRclone == ambiente.CFG.ArquivoRclone {
		t.Fatal("a configuração original foi usada diretamente")
	}
	info, err := os.Stat(copia.ArquivoRclone)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("cópia: %v, modo: %v", err, info)
	}
	dados, err := os.ReadFile(copia.ArquivoRclone)
	if err != nil || !strings.Contains(string(dados), "[destino]") {
		t.Fatalf("conteúdo copiado: %q, erro: %v", dados, err)
	}
}

func TestPrepararDiretorioEstado(t *testing.T) {
	ambiente := criarAmbienteTeste(t)
	if err := prepararDiretorioEstado(ambiente.CFG); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(ambiente.CFG.DiretorioEstado, "conjuntos"))
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("estado: %v, modo: %v", err, info)
	}
}

func TestBufferLimitado(t *testing.T) {
	buffer := &bufferLimitado{limite: 4}
	if _, err := buffer.Write([]byte("abc")); err != nil {
		t.Fatal(err)
	}
	if _, err := buffer.Write([]byte("de")); err == nil || !buffer.excedeu {
		t.Fatal("limite não foi aplicado")
	}
}

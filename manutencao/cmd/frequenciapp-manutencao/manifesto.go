// Manifesto imutável do conjunto, hash dos membros e confirmação remota separada.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"
)

const (
	limiteManifestoBytes = 1 << 20
	evidenciaOrigemLocal = "manifesto-local"
)

type manifesto struct {
	Conjunto         string            `json:"conjunto"`
	CriadoEm         string            `json:"criadoEm"`
	Banco            string            `json:"banco"`
	VersaoFormato    int               `json:"versaoFormato"`
	TamanhoTotal     int64             `json:"tamanhoTotal"`
	Membros          []membroManifesto `json:"membros"`
	Tabelas          map[string]int64  `json:"tabelas"`
	TabelaTestemunha *testemunha       `json:"tabelaTestemunha"`
}

type membroManifesto struct {
	Nome   string `json:"nome"`
	Sha256 string `json:"sha256"`
	Bytes  int64  `json:"bytes"`
}

type testemunha struct {
	Nome      string `json:"nome"`
	Ordenacao string `json:"ordenacao"`
	Md5       string `json:"md5"`
}

type confirmacao struct {
	Conjunto        string `json:"conjunto"`
	Destino         string `json:"destino"`
	EvidenciaOrigem string `json:"evidenciaOrigem"`
	ManifestoSha256 string `json:"manifestoSha256"`
	MembroSha256    string `json:"membroSha256"`
	ConferidoEm     string `json:"conferidoEm"`
	RelidoEm        string `json:"relidoEm"`
}

var (
	regexConjunto = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$`)
	regexMd5      = regexp.MustCompile(`^[a-f0-9]{32}$`)
)

func validarNomeConjunto(nome string) error {
	if !regexConjunto.MatchString(nome) {
		return novaFalha(codigoUso, "uso_invalido", "O nome do conjunto precisa seguir o padrão frequenciapp-AAAAMMDDTHHMMSSZ-xxxxxxxx.")
	}
	return nil
}

func validarSha256(valor string) bool {
	return regexSha256.MatchString(valor)
}

func (m *manifesto) validar(nome string) error {
	if m.Conjunto != nome {
		return novaFalha(codigoRecusa, "divergencia_hash", "O manifesto não corresponde ao conjunto solicitado.")
	}
	if m.VersaoFormato != 1 {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto usa uma versão de formato desconhecida.")
	}
	if _, err := time.Parse(time.RFC3339, m.CriadoEm); err != nil {
		return novaFalha(codigoRecusa, "formato_invalido", "O instante do manifesto é inválido.")
	}
	if strings.TrimSpace(m.Banco) == "" {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto não informa o banco.")
	}
	if len(m.Membros) != 1 {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto v1 precisa identificar exatamente um membro de dump.")
	}
	membro := m.Membros[0]
	if membro.Nome == "" || strings.ContainsAny(membro.Nome, "/\\\r\n\x00") || membro.Nome != filepath.Base(membro.Nome) {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto contém um nome de membro inválido.")
	}
	extensao := extensaoDoMembro(membro.Nome)
	if extensao == "" {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto contém um dump com cifra desconhecida.")
	}
	if membro.Nome != m.Conjunto+".dump."+extensao {
		return novaFalha(codigoRecusa, "formato_invalido", "O membro do dump não corresponde ao conjunto e à cifra declarados.")
	}
	if !validarSha256(membro.Sha256) {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto contém um hash inválido.")
	}
	if membro.Bytes < 1 {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto contém um membro vazio.")
	}
	if m.TamanhoTotal != membro.Bytes {
		return novaFalha(codigoRecusa, "formato_invalido", "O tamanho total do manifesto não corresponde ao membro.")
	}
	if m.TabelaTestemunha != nil {
		if m.TabelaTestemunha.Nome == "" || m.TabelaTestemunha.Ordenacao == "" ||
			!regexMd5.MatchString(m.TabelaTestemunha.Md5) {
			return novaFalha(codigoRecusa, "formato_invalido", "A tabela-testemunha do manifesto é inválida.")
		}
	}
	if m.Tabelas == nil {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto não informa as contagens.")
	}
	return nil
}

func lerManifesto(caminho string) (*manifesto, []byte, error) {
	arquivo, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil, novaFalha(codigoRecusa, "conjunto_nao_encontrado", "O manifesto do conjunto não foi encontrado.")
	}
	if errors.Is(err, syscall.ELOOP) {
		return nil, nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto não pode ser um link simbólico.")
	}
	if err != nil {
		return nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível abrir o manifesto.")
	}
	defer arquivo.Close()
	info, err := arquivo.Stat()
	if err != nil {
		return nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível consultar o manifesto aberto.")
	}
	if !info.Mode().IsRegular() || info.Size() > limiteManifestoBytes {
		return nil, nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto precisa ser um arquivo regular de até 1 MiB.")
	}
	dados, err := io.ReadAll(io.LimitReader(arquivo, limiteManifestoBytes+1))
	if err != nil {
		return nil, nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ler o manifesto.")
	}
	base := strings.TrimSuffix(filepath.Base(caminho), ".json")
	m, err := decodificarManifestoV1(dados, base)
	if err != nil {
		return nil, nil, err
	}
	return m, dados, nil
}

func decodificarManifestoV1(dados []byte, conjunto string) (*manifesto, error) {
	if len(dados) > limiteManifestoBytes {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto excede o limite de 1 MiB.")
	}
	decodificador := json.NewDecoder(bytes.NewReader(dados))
	decodificador.DisallowUnknownFields()
	var m manifesto
	if err := decodificador.Decode(&m); err != nil {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto não é um JSON v1 válido.")
	}
	var extra any
	if err := decodificador.Decode(&extra); err != io.EOF {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O manifesto contém conteúdo extra.")
	}
	if err := validarNomeConjunto(conjunto); err != nil {
		return nil, err
	}
	if err := m.validar(conjunto); err != nil {
		return nil, err
	}
	return &m, nil
}

func caminhoManifesto(diretorio, conjunto string) string {
	return filepath.Join(diretorio, conjunto+".json")
}

func caminhoShaMembro(diretorio, nome string) string {
	return filepath.Join(diretorio, nome+".sha256")
}

func caminhoConfirmacao(cfg *config, conjunto string) string {
	return filepath.Join(cfg.DiretorioEstado, "conjuntos", conjunto+".confirmacao.json")
}

func hashArquivo(caminho string) (string, int64, error) {
	arquivo, err := os.Open(caminho)
	if err != nil {
		return "", 0, err
	}
	defer arquivo.Close()
	return hashArquivoAberto(arquivo)
}

func hashArquivoAberto(arquivo *os.File) (string, int64, error) {
	if _, err := arquivo.Seek(0, io.SeekStart); err != nil {
		return "", 0, err
	}
	hasher := sha256.New()
	bytes, err := io.Copy(hasher, arquivo)
	if err != nil {
		return "", 0, err
	}
	if _, err := arquivo.Seek(0, io.SeekStart); err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(hasher.Sum(nil)), bytes, nil
}

func hashBytes(dados []byte) string {
	soma := sha256.Sum256(dados)
	return hex.EncodeToString(soma[:])
}

func novaFalhaPublicacaoParcial(mensagem string) *falha {
	return falhaComDica(codigoOperacional, "publicacao_parcial", mensagem, "Revise os artefatos locais antes de repetir a operação.")
}

func publicarLinkExclusivo(origem, destino string) error {
	if err := os.Link(origem, destino); err != nil {
		if errors.Is(err, os.ErrExist) {
			return novaFalha(codigoRecusa, "conjunto_existente", "O arquivo de destino já existe; nada foi substituído.")
		}
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível reservar o arquivo de destino.")
	}
	if err := os.Remove(origem); err != nil {
		return novaFalhaPublicacaoParcial("O arquivo de destino foi reservado, mas o temporário não pôde ser removido.")
	}
	if err := sincronizarDiretorio(filepath.Dir(destino)); err != nil {
		return novaFalhaPublicacaoParcial("O arquivo de destino foi reservado, mas o diretório não pôde ser sincronizado.")
	}
	return nil
}

func escreverArquivoAtomico(caminho string, dados []byte, modo os.FileMode, substituir bool) error {
	diretorio := filepath.Dir(caminho)
	temporario, err := os.CreateTemp(diretorio, "."+filepath.Base(caminho)+".tmp.")
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível criar o arquivo temporário.")
	}
	nome := temporario.Name()
	defer os.Remove(nome)
	fecharTemporario := func(erroPrincipal error) error {
		if erroFechar := temporario.Close(); erroFechar != nil {
			return novaFalha(codigoOperacional, "falha_arquivo", erroPrincipal.Error()+"; não foi possível fechar o arquivo temporário.")
		}
		return erroPrincipal
	}
	if _, err := temporario.Write(dados); err != nil {
		return fecharTemporario(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível gravar o arquivo temporário."))
	}
	if err := temporario.Chmod(modo); err != nil {
		return fecharTemporario(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ajustar o modo do arquivo temporário."))
	}
	if err := temporario.Sync(); err != nil {
		return fecharTemporario(novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível sincronizar o arquivo temporário."))
	}
	if err := temporario.Close(); err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível fechar o arquivo temporário.")
	}
	if substituir {
		if err := os.Rename(nome, caminho); err != nil {
			return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível publicar o arquivo.")
		}
		if err := sincronizarDiretorio(diretorio); err != nil {
			return novaFalhaPublicacaoParcial("O arquivo foi substituído, mas o diretório não pôde ser sincronizado.")
		}
		return nil
	}
	return publicarLinkExclusivo(nome, caminho)
}

func serializarManifesto(m *manifesto) ([]byte, string, error) {
	if err := m.validar(m.Conjunto); err != nil {
		return nil, "", err
	}
	dados, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return nil, "", novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível serializar o manifesto.")
	}
	dados = append(dados, '\n')
	if len(dados) > limiteManifestoBytes {
		return nil, "", novaFalha(codigoRecusa, "formato_invalido", "O manifesto excede o limite de 1 MiB do formato v1.")
	}
	return dados, hashBytes(dados), nil
}

func escreverManifesto(caminho string, m *manifesto) (string, error) {
	dados, hashManifesto, err := serializarManifesto(m)
	if err != nil {
		return "", err
	}
	if err := escreverArquivoAtomico(caminho, dados, 0o600, false); err != nil {
		return "", err
	}
	return hashManifesto, nil
}

func lerConfirmacao(caminho string, cfg *config, conjunto string) (*confirmacao, error) {
	info, err := os.Lstat(caminho)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Size() > limiteManifestoBytes {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "A confirmação remota não é um arquivo regular.")
	}
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return nil, err
	}
	var c confirmacao
	decodificador := json.NewDecoder(bytes.NewReader(dados))
	decodificador.DisallowUnknownFields()
	if err := decodificador.Decode(&c); err != nil {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "A confirmação remota não é um JSON válido.")
	}
	var extra any
	if err := decodificador.Decode(&extra); err != io.EOF {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "A confirmação remota contém conteúdo extra.")
	}
	if c.Conjunto != conjunto || c.Destino != cfg.Remoto || c.EvidenciaOrigem != evidenciaOrigemLocal ||
		!validarSha256(c.ManifestoSha256) || !validarSha256(c.MembroSha256) || c.ConferidoEm == "" || c.RelidoEm == "" {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "A confirmação remota não corresponde ao conjunto, ao destino e à evidência de origem locais.")
	}
	if _, err := time.Parse(time.RFC3339, c.ConferidoEm); err != nil {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O instante da confirmação remota é inválido.")
	}
	if _, err := time.Parse(time.RFC3339, c.RelidoEm); err != nil {
		return nil, novaFalha(codigoRecusa, "formato_invalido", "O instante da releitura remota é inválido.")
	}
	return &c, nil
}

func escreverConfirmacao(caminho string, c *confirmacao) error {
	dados, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível serializar a confirmação remota.")
	}
	dados = append(dados, '\n')
	return escreverArquivoAtomico(caminho, dados, 0o600, true)
}

func membroDump(m *manifesto) *membroManifesto {
	for i := range m.Membros {
		if strings.Contains(m.Membros[i].Nome, ".dump.") && !strings.HasSuffix(m.Membros[i].Nome, ".sha256") {
			return &m.Membros[i]
		}
	}
	return nil
}

func nomesMembros(m *manifesto) []string {
	nomes := make([]string, 0, len(m.Membros))
	for _, membro := range m.Membros {
		nomes = append(nomes, membro.Nome)
	}
	sort.Strings(nomes)
	return nomes
}

func resumoManifesto(m *manifesto) string {
	return fmt.Sprintf("%s criado em %s, %d membros, %d bytes", m.Conjunto, m.CriadoEm, len(m.Membros), m.TamanhoTotal)
}

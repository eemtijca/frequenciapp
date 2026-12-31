// Carrega e valida a configuração pt-BR estrita do executor de manutenção.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

const limiteConfigBytes = 1 << 20

type config struct {
	Esquema            int               `json:"esquema"`
	DiretorioCompose   string            `json:"diretorioCompose"`
	ArquivosCompose    []string          `json:"arquivosCompose"`
	ArquivoEnvCompose  string            `json:"arquivoEnvCompose"`
	ArquivoEnvOperacao string            `json:"arquivoEnvOperacao"`
	Projeto            string            `json:"projeto"`
	ServicoBanco       string            `json:"servicoBanco"`
	NomeBanco          string            `json:"nomeBanco"`
	UsuarioBanco       string            `json:"usuarioBanco"`
	UsuarioRestauracao string            `json:"usuarioRestauracao"`
	DiretorioBackup    string            `json:"diretorioBackup"`
	DiretorioEstado    string            `json:"diretorioEstado"`
	Remoto             string            `json:"remoto"`
	ArquivoRclone      string            `json:"arquivoRclone"`
	CaminhoTrava       string            `json:"caminhoTrava"`
	Cifra              cifraConfig       `json:"cifra"`
	Atualizacao        atualizacaoConfig `json:"atualizacao"`
	MontagemBackup     *montagemBackup   `json:"montagemBackup,omitempty"`

	arquivosComposeResolvidos []string
	caminhoConfig             string
	alvoBanco                 string
	modeloCompose             *modeloCompose
	tentativaBanco            *tentativaBanco
}

type cifraConfig struct {
	Tipo                string `json:"tipo"`
	Destinatario        string `json:"destinatario"`
	ArquivoChavePublica string `json:"arquivoChavePublica,omitempty"`
}

type atualizacaoConfig struct {
	Habilitada        bool   `json:"habilitada"`
	Canal             string `json:"canal"`
	Release           string `json:"release"`
	ReferenciaMain    string `json:"referenciaMain"`
	PermitirMigracoes bool   `json:"permitirMigracoes"`
	Automacao         string `json:"automacao"`
	Imagem            string `json:"imagem"`
}

var (
	regexProjeto       = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)
	regexServico       = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)
	regexIdentificador = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,62}$`)
	regexRelease       = regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+$`)
	regexSha256        = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

var chavesConfig = []string{
	"esquema",
	"diretorioCompose",
	"arquivosCompose",
	"arquivoEnvCompose",
	"arquivoEnvOperacao",
	"projeto",
	"servicoBanco",
	"nomeBanco",
	"usuarioBanco",
	"usuarioRestauracao",
	"diretorioBackup",
	"diretorioEstado",
	"remoto",
	"arquivoRclone",
	"caminhoTrava",
	"cifra",
	"atualizacao",
}

func carregarConfig(caminho string) (*config, error) {
	if caminho == "" {
		return nil, falhaComDica(
			codigoUso,
			"configuracao_invalida",
			"Informe a configuração com --config ou mantenha manutencao.json ao lado do executável real.",
			"Use --config /caminho/manutencao.json.",
		)
	}
	info, err := os.Lstat(caminho)
	if err != nil {
		return nil, falhaComDica(codigoUso, "configuracao_invalida", "A configuração não foi encontrada.", "Confira o caminho informado em --config.")
	}
	if info.Mode()&os.ModeSymlink != 0 || info.IsDir() || !info.Mode().IsRegular() || info.Size() > limiteConfigBytes {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "A configuração precisa ser um arquivo regular de até 1 MiB.")
	}
	if info.Mode().Perm()&0o077 != 0 {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "A configuração não pode ter permissões para grupo ou outros.")
	}
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "Não foi possível ler a configuração.")
	}
	var cru map[string]json.RawMessage
	if err := json.Unmarshal(dados, &cru); err != nil {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "A configuração não é um objeto JSON válido.")
	}
	if err := exigirConjuntoChaves(cru, chavesConfig, "montagemBackup"); err != nil {
		return nil, err
	}
	if err := validarChavesObjeto(cru["cifra"], []string{"tipo", "destinatario"}, []string{"arquivoChavePublica"}, "cifra"); err != nil {
		return nil, err
	}
	if err := validarChavesObjeto(cru["atualizacao"], []string{"habilitada", "canal", "release", "referenciaMain", "permitirMigracoes", "imagem"}, []string{"automacao"}, "atualizacao"); err != nil {
		return nil, err
	}
	if bruto, existe := cru["montagemBackup"]; existe {
		if err := validarChavesObjeto(bruto, []string{"diretorio", "uuid"}, nil, "montagemBackup"); err != nil {
			return nil, err
		}
	}
	var c config
	dec := json.NewDecoder(bytes.NewReader(dados))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "A configuração tem tipo ou chave incompatível.")
	}
	c.caminhoConfig = caminho
	if err := c.validar(); err != nil {
		return nil, err
	}
	return &c, nil
}

func exigirConjuntoChaves(cru map[string]json.RawMessage, esperadas []string, opcionais ...string) error {
	permitidas := make(map[string]struct{}, len(esperadas)+len(opcionais))
	for _, chave := range esperadas {
		permitidas[chave] = struct{}{}
		if _, ok := cru[chave]; !ok {
			return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("A configuração não informa a chave %s.", chave))
		}
	}
	for _, chave := range opcionais {
		permitidas[chave] = struct{}{}
	}
	for chave := range cru {
		if _, ok := permitidas[chave]; !ok {
			return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("A configuração contém a chave desconhecida %s.", chave))
		}
	}
	return nil
}

func validarChavesObjeto(bruto json.RawMessage, obrigatorias, opcionais []string, nome string) error {
	var objeto map[string]json.RawMessage
	if len(bruto) == 0 || string(bruto) == "null" || json.Unmarshal(bruto, &objeto) != nil {
		return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("A seção %s precisa ser um objeto JSON.", nome))
	}
	permitidas := make(map[string]struct{}, len(obrigatorias)+len(opcionais))
	for _, chave := range obrigatorias {
		permitidas[chave] = struct{}{}
		if _, ok := objeto[chave]; !ok {
			return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("A seção %s não informa a chave %s.", nome, chave))
		}
	}
	for _, chave := range opcionais {
		permitidas[chave] = struct{}{}
	}
	for chave := range objeto {
		if _, ok := permitidas[chave]; !ok {
			return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("A seção %s contém a chave desconhecida %s.", nome, chave))
		}
	}
	return nil
}

func (c *config) validar() error {
	if c.Esquema != 1 {
		return novaFalha(codigoUso, "configuracao_invalida", "A configuração precisa usar o esquema 1.")
	}
	diretorioCompose, err := exigirDiretorioCanonico("diretorioCompose", c.DiretorioCompose, true)
	if err != nil {
		if os.IsNotExist(err) {
			return novaFalha(codigoUso, "configuracao_invalida", "diretorioCompose não foi encontrado.")
		}
		return err
	}
	c.DiretorioCompose = diretorioCompose
	if len(c.ArquivosCompose) == 0 {
		return novaFalha(codigoUso, "configuracao_invalida", "A configuração precisa listar ao menos um arquivo Compose.")
	}
	resolvidos := make([]string, 0, len(c.ArquivosCompose))
	vistos := make(map[string]struct{}, len(c.ArquivosCompose))
	for _, arquivo := range c.ArquivosCompose {
		resolvido, err := resolverArquivoCompose(c.DiretorioCompose, arquivo)
		if err != nil {
			return err
		}
		if _, repetido := vistos[resolvido]; repetido {
			return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("O arquivo Compose %s aparece mais de uma vez.", arquivo))
		}
		vistos[resolvido] = struct{}{}
		resolvidos = append(resolvidos, resolvido)
	}
	c.arquivosComposeResolvidos = resolvidos
	arquivoEnvCompose, err := exigirArquivoRegular("arquivoEnvCompose", c.ArquivoEnvCompose, true)
	if err != nil {
		return err
	}
	c.ArquivoEnvCompose = arquivoEnvCompose
	arquivoEnvOperacao, err := exigirArquivoRegular("arquivoEnvOperacao", c.ArquivoEnvOperacao, true)
	if err != nil {
		return err
	}
	c.ArquivoEnvOperacao = arquivoEnvOperacao
	if !regexProjeto.MatchString(c.Projeto) {
		return novaFalha(codigoUso, "configuracao_invalida", "O projeto Compose precisa começar com letra minúscula ou número e usar apenas letras minúsculas, números, hífen e sublinhado.")
	}
	if !regexServico.MatchString(c.ServicoBanco) {
		return novaFalha(codigoUso, "configuracao_invalida", "O serviço do banco precisa ser um nome Compose válido.")
	}
	if !regexIdentificador.MatchString(c.NomeBanco) {
		return novaFalha(codigoUso, "configuracao_invalida", "O nome do banco precisa ser um identificador PostgreSQL válido.")
	}
	if !regexIdentificador.MatchString(c.UsuarioBanco) {
		return novaFalha(codigoUso, "configuracao_invalida", "O usuário do banco precisa ser um identificador PostgreSQL válido.")
	}
	if c.UsuarioRestauracao != "" && !regexIdentificador.MatchString(c.UsuarioRestauracao) {
		return novaFalha(codigoUso, "configuracao_invalida", "O usuário de restauração precisa ser um identificador PostgreSQL válido.")
	}
	if c.MontagemBackup != nil {
		if err := c.validarCaminhosMontagemBackup(); err != nil {
			return err
		}
	}
	diretorioBackup, err := exigirDiretorioCanonico("diretorioBackup", c.DiretorioBackup, true)
	if err == nil {
		c.DiretorioBackup = diretorioBackup
	} else if !os.IsNotExist(err) {
		return err
	} else if c.MontagemBackup == nil {
		return novaFalha(codigoUso, "configuracao_invalida", "diretorioBackup não foi encontrado.")
	}
	if strings.TrimSpace(c.DiretorioEstado) == "" || strings.ContainsAny(c.DiretorioEstado, "\r\n\x00") || !filepath.IsAbs(c.DiretorioEstado) {
		return novaFalha(codigoUso, "configuracao_invalida", "diretorioEstado precisa ser um caminho absoluto sem quebras de linha.")
	}
	estado := filepath.Clean(c.DiretorioEstado)
	if err := exigirDiretorioEstadoPrivado("diretorioEstado", estado); err != nil {
		if !os.IsNotExist(err) {
			return err
		}
		if _, err := exigirDiretorioCanonico("diretório pai do estado", filepath.Dir(estado), true); err != nil {
			if os.IsNotExist(err) {
				return novaFalha(codigoUso, "configuracao_invalida", "O diretório pai do estado precisa existir.")
			}
			return err
		}
		if err := exigirEstadoPersistente("diretório pai do estado", filepath.Dir(estado)); err != nil {
			return err
		}
	} else if err := exigirDiretorioEstadoPrivado("estado/conjuntos", filepath.Join(estado, "conjuntos")); err != nil && !os.IsNotExist(err) {
		return err
	}
	c.DiretorioEstado = estado
	if strings.ContainsAny(c.Remoto, "\r\n\x00") || strings.HasPrefix(c.Remoto, "-") {
		return novaFalha(codigoUso, "configuracao_invalida", "O destino remoto precisa ser um caminho rclone válido.")
	}
	if c.Remoto != "" {
		arquivoRclone, err := exigirArquivoRegular("arquivoRclone", c.ArquivoRclone, true)
		if err != nil {
			return err
		}
		c.ArquivoRclone = arquivoRclone
	} else if c.ArquivoRclone != "" {
		arquivoRclone, err := exigirArquivoRegular("arquivoRclone", c.ArquivoRclone, true)
		if err != nil {
			return err
		}
		c.ArquivoRclone = arquivoRclone
	}
	caminhoTrava, err := exigirCaminhoTrava(c.CaminhoTrava)
	if err != nil {
		return err
	}
	c.CaminhoTrava = caminhoTrava
	if c.Cifra.Tipo != "age" && c.Cifra.Tipo != "gpg" {
		return novaFalha(codigoUso, "configuracao_invalida", "O tipo de cifra precisa ser age ou gpg.")
	}
	if strings.TrimSpace(c.Cifra.Destinatario) == "" || strings.ContainsAny(c.Cifra.Destinatario, "\r\n\x00") {
		return novaFalha(codigoUso, "configuracao_invalida", "O destinatário da cifra precisa ser informado.")
	}
	if c.Cifra.Tipo == "age" && c.Cifra.ArquivoChavePublica != "" {
		return novaFalha(codigoUso, "configuracao_invalida", "O ramo age não usa arquivoChavePublica; informe o destinatário age.")
	}
	if c.Cifra.Tipo == "gpg" {
		chavePublica, err := exigirArquivoRegular("cifra.arquivoChavePublica", c.Cifra.ArquivoChavePublica, false)
		if err != nil {
			return err
		}
		c.Cifra.ArquivoChavePublica = chavePublica
	}
	if c.Atualizacao.Automacao == "" {
		c.Atualizacao.Automacao = "manual"
	}
	if c.Atualizacao.Automacao != "manual" && c.Atualizacao.Automacao != "preparo" && c.Atualizacao.Automacao != "completa" {
		return novaFalha(codigoUso, "configuracao_invalida", "A automação da atualização precisa ser manual, preparo ou completa.")
	}
	if c.Atualizacao.Canal != "release" && c.Atualizacao.Canal != "main" {
		return novaFalha(codigoUso, "configuracao_invalida", "O canal de atualização precisa ser release ou main.")
	}
	if c.Atualizacao.Release != "ultima" && !regexRelease.MatchString(c.Atualizacao.Release) {
		return novaFalha(codigoUso, "configuracao_invalida", "A release precisa ser ultima ou uma tag no formato vX.Y.Z.")
	}
	if strings.TrimSpace(c.Atualizacao.ReferenciaMain) == "" {
		return novaFalha(codigoUso, "configuracao_invalida", "A referência main precisa ser informada.")
	}
	if strings.TrimSpace(c.Atualizacao.Imagem) == "" || strings.ContainsAny(c.Atualizacao.Imagem, " \t\r\n\x00") {
		return novaFalha(codigoUso, "configuracao_invalida", "A imagem da atualização precisa ser informada sem espaços.")
	}
	return nil
}

func (c *config) arquivosComposeAbsolutos() []string {
	return append([]string(nil), c.arquivosComposeResolvidos...)
}

func resolverArquivoCompose(diretorio, arquivo string) (string, error) {
	if strings.TrimSpace(arquivo) == "" || strings.ContainsAny(arquivo, "\r\n\x00") {
		return "", novaFalha(codigoUso, "configuracao_invalida", "Um arquivo Compose precisa ter um caminho não vazio.")
	}
	caminho := arquivo
	if !filepath.IsAbs(caminho) {
		caminho = filepath.Join(diretorio, caminho)
	}
	caminho = filepath.Clean(caminho)
	relativo, err := filepath.Rel(diretorio, caminho)
	if err != nil || relativo == ".." || strings.HasPrefix(relativo, ".."+string(filepath.Separator)) {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("O arquivo Compose %s precisa ficar dentro de diretorioCompose.", arquivo))
	}
	return exigirArquivoRegular("arquivo Compose", caminho, false)
}

func exigirDiretorioCanonico(nome, caminho string, semEscritaColetiva bool) (string, error) {
	if strings.TrimSpace(caminho) == "" || strings.ContainsAny(caminho, "\r\n\x00") || !filepath.IsAbs(caminho) {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s precisa ser um caminho absoluto.", nome))
	}
	limpo := filepath.Clean(caminho)
	info, err := os.Lstat(limpo)
	if err != nil {
		if os.IsNotExist(err) {
			return "", err
		}
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("Não foi possível consultar %s.", nome))
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s precisa ser um diretório regular, sem link simbólico.", nome))
	}
	real, err := filepath.EvalSymlinks(limpo)
	if err != nil || real != limpo {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s precisa ser um caminho canônico, sem links no percurso.", nome))
	}
	if semEscritaColetiva && info.Mode().Perm()&0o022 != 0 {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s não pode permitir escrita para grupo ou outros.", nome))
	}
	return limpo, nil
}

func exigirArquivoRegular(nome, caminho string, privado bool) (string, error) {
	if strings.TrimSpace(caminho) == "" || strings.ContainsAny(caminho, "\r\n\x00") || !filepath.IsAbs(caminho) {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s precisa ser um caminho absoluto.", nome))
	}
	limpo := filepath.Clean(caminho)
	info, err := os.Lstat(limpo)
	if err != nil {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s não foi encontrado.", nome))
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s precisa ser um arquivo regular, sem link simbólico.", nome))
	}
	real, err := filepath.EvalSymlinks(limpo)
	if err != nil || real != limpo {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s precisa ser um caminho canônico, sem links no percurso.", nome))
	}
	if privado && info.Mode().Perm()&0o027 != 0 {
		return "", novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s não pode ter escrita ou execução de grupo nem permissões para outros.", nome))
	}
	return limpo, nil
}

func exigirDiretorioEstadoPrivado(nome, caminho string) error {
	if _, err := exigirDiretorioCanonico(nome, caminho, true); err != nil {
		return err
	}
	info, err := os.Lstat(caminho)
	if err != nil {
		if os.IsNotExist(err) {
			return err
		}
		return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("Não foi possível consultar %s.", nome))
	}
	if info.Mode().Perm() != 0o700 {
		return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s precisa ter modo 0700.", nome))
	}
	return exigirEstadoPersistente(nome, caminho)
}

func exigirEstadoPersistente(nome, caminho string) error {
	var sistema syscall.Statfs_t
	if err := syscall.Statfs(caminho, &sistema); err != nil {
		return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("Não foi possível identificar o sistema de arquivos de %s.", nome))
	}
	const tmpfs, ramfs = 0x01021994, 0x858458f6
	switch uint32(sistema.Type) {
	case tmpfs, ramfs:
		return novaFalha(codigoUso, "configuracao_invalida", fmt.Sprintf("%s precisa estar em armazenamento persistente, não em tmpfs ou ramfs.", nome))
	}
	return nil
}

func exigirCaminhoTrava(caminho string) (string, error) {
	if strings.TrimSpace(caminho) == "" || strings.ContainsAny(caminho, "\r\n\x00") || !filepath.IsAbs(caminho) {
		return "", novaFalha(codigoUso, "configuracao_invalida", "caminhoTrava precisa ser um caminho absoluto.")
	}
	limpo := filepath.Clean(caminho)
	if _, err := exigirDiretorioCanonico("diretório da trava", filepath.Dir(limpo), true); err != nil {
		if os.IsNotExist(err) {
			return "", novaFalha(codigoUso, "configuracao_invalida", "O diretório da trava precisa existir antes da operação.")
		}
		return "", err
	}
	info, err := os.Lstat(limpo)
	if err != nil {
		if os.IsNotExist(err) {
			return limpo, nil
		}
		return "", novaFalha(codigoUso, "configuracao_invalida", "Não foi possível consultar o arquivo da trava.")
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return "", novaFalha(codigoUso, "configuracao_invalida", "O arquivo da trava precisa ser regular, sem link simbólico e com permissões privadas.")
	}
	return limpo, nil
}

func (c *config) usuarioRestauracaoEfetivo() string {
	if c.UsuarioRestauracao != "" {
		return c.UsuarioRestauracao
	}
	return c.UsuarioBanco
}

func caminhoConfigPadrao() (string, error) {
	executavel, err := os.Executable()
	if err != nil {
		return "", novaFalha(codigoUso, "configuracao_invalida", "Não foi possível localizar o executável para resolver a configuração.")
	}
	real, err := filepath.EvalSymlinks(executavel)
	if err != nil {
		return "", novaFalha(codigoUso, "configuracao_invalida", "Não foi possível resolver o caminho real do executável.")
	}
	return filepath.Join(filepath.Dir(real), "manutencao.json"), nil
}

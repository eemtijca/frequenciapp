// Evidência local de origem emitida pelo backup para admitir a restauração.
package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const evidenciaOrigemBackup = "backup-local"

type origemLocal struct {
	Conjunto        string `json:"conjunto"`
	EvidenciaOrigem string `json:"evidenciaOrigem"`
	ManifestoSha256 string `json:"manifestoSha256"`
	MembroSha256    string `json:"membroSha256"`
	CriadoEm        string `json:"criadoEm"`
}

func caminhoOrigemLocal(cfg *config, conjunto string) string {
	return filepath.Join(cfg.DiretorioEstado, "conjuntos", conjunto+".origem.json")
}

func escreverOrigemLocal(cfg *config, m *manifesto, hashManifesto string) error {
	membro := membroDump(m)
	if membro == nil {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto não informa o membro do dump.")
	}
	origem := origemLocal{
		Conjunto:        m.Conjunto,
		EvidenciaOrigem: evidenciaOrigemBackup,
		ManifestoSha256: hashManifesto,
		MembroSha256:    membro.Sha256,
		CriadoEm:        time.Now().UTC().Format(time.RFC3339),
	}
	dados, err := json.MarshalIndent(origem, "", "  ")
	if err != nil {
		return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível serializar a evidência de origem local.")
	}
	dados = append(dados, '\n')
	return escreverArquivoAtomico(caminhoOrigemLocal(cfg, m.Conjunto), dados, 0o600, false)
}

func lerOrigemLocal(cfg *config, conjunto string) (*origemLocal, error) {
	caminho := caminhoOrigemLocal(cfg, conjunto)
	info, err := os.Lstat(caminho)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Size() > limiteManifestoBytes {
		return nil, novaFalha(codigoRecusa, "origem_nao_comprovada", "A evidência de origem local do conjunto não é um arquivo regular.")
	}
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return nil, novaFalha(codigoRecusa, "origem_nao_comprovada", "Não foi possível ler a evidência de origem local do conjunto.")
	}
	var origem origemLocal
	decodificador := json.NewDecoder(bytes.NewReader(dados))
	decodificador.DisallowUnknownFields()
	if err := decodificador.Decode(&origem); err != nil {
		return nil, novaFalha(codigoRecusa, "origem_nao_comprovada", "A evidência de origem local do conjunto é inválida.")
	}
	var extra any
	if err := decodificador.Decode(&extra); err != io.EOF {
		return nil, novaFalha(codigoRecusa, "origem_nao_comprovada", "A evidência de origem local do conjunto contém conteúdo extra.")
	}
	if origem.Conjunto != conjunto || origem.EvidenciaOrigem != evidenciaOrigemBackup ||
		!validarSha256(origem.ManifestoSha256) || !validarSha256(origem.MembroSha256) {
		return nil, novaFalha(codigoRecusa, "origem_nao_comprovada", "A evidência de origem local não corresponde ao conjunto.")
	}
	if _, err := time.Parse(time.RFC3339, origem.CriadoEm); err != nil {
		return nil, novaFalha(codigoRecusa, "origem_nao_comprovada", "O instante da evidência de origem local é inválido.")
	}
	return &origem, nil
}

func verificarOrigemLocal(cfg *config, conjunto string, m *manifesto, hashManifesto string) error {
	membro := membroDump(m)
	if membro == nil {
		return novaFalha(codigoRecusa, "formato_invalido", "O manifesto não informa o membro do dump.")
	}
	origem, err := lerOrigemLocal(cfg, conjunto)
	if err != nil {
		return falhaComDica(
			codigoRecusa,
			"origem_nao_comprovada",
			strings.TrimSuffix(err.Error(), ".")+"; a restauração no serviço em uso foi recusada.",
			"Use um conjunto criado pelo backup com evidência local ou uma instância descartável isolada.",
		)
	}
	if origem.ManifestoSha256 != hashManifesto || origem.MembroSha256 != membro.Sha256 {
		return falhaComDica(
			codigoRecusa,
			"origem_nao_comprovada",
			"A evidência de origem local diverge do manifesto e do membro do conjunto.",
			"Preserve o conjunto original ou use uma instância descartável isolada.",
		)
	}
	return nil
}

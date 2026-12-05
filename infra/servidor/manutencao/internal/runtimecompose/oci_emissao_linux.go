// Confere a cadeia dos metadados OCI pinados e o ID no image store clássico.
package runtimecompose

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
)

const (
	tipoIndiceOCI    = "application/vnd.oci.image.index.v1+json"
	tipoManifestoOCI = "application/vnd.oci.image.manifest.v1+json"
	tipoConfigOCI    = "application/vnd.oci.image.config.v1+json"
	limiteOCI        = 2 << 20
)

// ImagemSelada fixa a identidade aprovada fora da candidata e traz os bytes
// brutos para conferência. O supervisor importa a imagem pelo digest no Engine
// privado, que verifica as camadas. Aqui não se baixam ou executam camadas.
type ImagemSelada struct {
	Identidade                autoridade.Imagem
	Indice, Manifesto, Config []byte
}

// ImagensSeladas mantém as três origens fixas, inclusive as imagens já adotadas.
type ImagensSeladas struct{ Base, Alvo, Banco ImagemSelada }

type plataformaOCI struct{ OS, Architecture, Variant string }

type descritorOCI struct {
	MediaType, Digest string
	Size              int64
	Platform          *plataformaOCI
}

func digestDe(b []byte) string {
	h := sha256.Sum256(b)
	return "sha256:" + hex.EncodeToString(h[:])
}

func digestOCI(s string) bool {
	return strings.HasPrefix(s, "sha256:") && hashValido.MatchString(s[len("sha256:"):])
}

func decodificarOCI(b []byte, digest string, v any) bool {
	return len(b) > 0 && len(b) <= limiteOCI && digestOCI(digest) && digestDe(b) == digest && json.Unmarshal(b, v) == nil
}

func (d descritorOCI) confere(tipo, digest string, b []byte) bool {
	return d.MediaType == tipo && d.Digest == digest && d.Size == int64(len(b))
}

func (i ImagemSelada) conferir(app bool) bool {
	a := i.Identidade
	_, raiz, temDigest := strings.Cut(a.Referencia, "@")
	if !temDigest || !digestOCI(raiz) || a.ID != a.Config {
		return false
	}
	if a.Indice == "" {
		if raiz != a.Manifesto || len(i.Indice) != 0 {
			return false
		}
	} else {
		var indice struct {
			SchemaVersion int
			MediaType     string
			Manifests     []descritorOCI
		}
		if raiz != a.Indice || !decodificarOCI(i.Indice, a.Indice, &indice) || indice.SchemaVersion != 2 || indice.MediaType != tipoIndiceOCI {
			return false
		}
		var escolhidos int
		for _, d := range indice.Manifests {
			if d.Platform == nil || d.Platform.OS != "linux" || d.Platform.Architecture != "amd64" {
				continue
			}
			if d.Platform.Variant != "" || !d.confere(tipoManifestoOCI, a.Manifesto, i.Manifesto) {
				return false
			}
			escolhidos++
		}
		if escolhidos != 1 {
			return false
		}
	}
	var manifesto struct {
		SchemaVersion int
		MediaType     string
		Config        descritorOCI
		Layers        []descritorOCI
	}
	if !decodificarOCI(i.Manifesto, a.Manifesto, &manifesto) || manifesto.SchemaVersion != 2 || manifesto.MediaType != tipoManifestoOCI ||
		!manifesto.Config.confere(tipoConfigOCI, a.Config, i.Config) || len(manifesto.Layers) == 0 {
		return false
	}
	var config struct {
		OS, Architecture, Variant string
		Config                    *struct {
			Hostname string
			Volumes  map[string]json.RawMessage
		}
		RootFS struct {
			Type    string
			DiffIDs []string `json:"diff_ids"`
		}
	}
	if !decodificarOCI(i.Config, a.Config, &config) || config.OS != "linux" || config.Architecture != "amd64" || config.Variant != "" ||
		config.Config == nil || (app && (config.Config.Hostname != "" || len(config.Config.Volumes) != 0)) ||
		config.RootFS.Type != "layers" || len(config.RootFS.DiffIDs) != len(manifesto.Layers) {
		return false
	}
	for pos, d := range manifesto.Layers {
		if !digestOCI(d.Digest) || !digestOCI(config.RootFS.DiffIDs[pos]) || d.Size <= 0 ||
			!tipoCamadaOCI(d.MediaType) {
			return false
		}
	}
	return true
}

func tipoCamadaOCI(tipo string) bool {
	switch tipo {
	case "application/vnd.oci.image.layer.v1.tar", "application/vnd.oci.image.layer.v1.tar+gzip", "application/vnd.oci.image.layer.v1.tar+zstd":
		return true
	default:
		return false
	}
}

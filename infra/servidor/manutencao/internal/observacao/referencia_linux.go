// Mede os pins completos em uma pilha de referência mantida pelo supervisor.
package observacao

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
)

// PinsReferencia não exporta o JSON do Engine nem valores do ambiente.
type PinsReferencia struct{ ConfigApp, HostConfigApp, ConfigDB, HostConfigDB string }

// MedirPinsReferencia só serve ao emissor independente, nunca à validação no
// alvo. O supervisor garante que esta pilha materializa a receita selada, está
// isolada e não compartilha Docker, banco ou escritores com o alvo.
func MedirPinsReferencia(ctx context.Context, e Esperado, refApp, refDB, hostnameDB string) (PinsReferencia, error) {
	if len(refApp) > 255 || len(refDB) > 255 || !refValida.MatchString(refApp) || !refValida.MatchString(refDB) || !nomeValido.MatchString(hostnameDB) || e.Qualificacao != nil {
		return PinsReferencia{}, errEntrada
	}
	var p PinsReferencia
	_, err := observar(ctx, e, func(ctx context.Context, tr *http.Transport, app, db container) error {
		if _, err := conferirImagem(ctx, tr, refApp, app.Image, refApp); err != nil {
			return err
		}
		var img imagemEngine
		if err := consultar(ctx, tr, "/images/"+refDB+"/json", nil, &img); err != nil {
			return err
		}
		if img.ID != db.Image || !slices.Contains(img.RepoDigests, refDB) || img.Config == nil {
			return errImagem
		}
		var cfg map[string]json.RawMessage
		var hostname string
		if json.Unmarshal(db.configBruto, &cfg) != nil || json.Unmarshal(cfg["Hostname"], &hostname) != nil || hostname != hostnameDB {
			return errBanco
		}
		for _, d := range []struct {
			buf      json.RawMessage
			hostname string
			destino  *string
		}{
			{app.configBruto, app.ID[:12], &p.ConfigApp}, {app.hostBruto, "", &p.HostConfigApp},
			{db.configBruto, "", &p.ConfigDB}, {db.hostBruto, "", &p.HostConfigDB},
		} {
			h, ok := hashConfig(d.buf, d.hostname)
			if !ok {
				return errApp
			}
			*d.destino = h
		}
		return nil
	})
	if err != nil {
		return PinsReferencia{}, err
	}
	return p, nil
}

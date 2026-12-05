// Exercita a medição de referência pela API HTTP no socket Unix privado.
package observador_test

import (
	"crypto/sha256"
	"fmt"
	"testing"

	obs "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

func TestMedirPinsReferencia(t *testing.T) {
	for _, caso := range []string{"independente", "hostname forjado", "db sem hostname fixo", "digest errado"} {
		t.Run(caso, func(t *testing.T) {
			f := novaFixture()
			refBase := "registry.example.net/escola/app@" + imagem("4")
			refDB := "registry.example.net/escola/db@" + imagem("8")
			f.respostas[api+"/images/"+refBase+"/json"] = objeto{"Id": imagem("4"), "RepoDigests": []string{refBase}, "Config": objeto{"Volumes": nil}}
			f.respostas[api+"/images/"+refDB+"/json"] = objeto{"Id": imagem("6"), "RepoDigests": []string{refDB}, "Config": objeto{"Volumes": objeto{"/var/lib/postgresql/data": objeto{}}}}
			app := f.respostas[api+"/containers/"+id("1")+"/json"]
			db := f.respostas[api+"/containers/"+id("2")+"/json"]
			app["Config"].(objeto)["Hostname"] = id("1")[:12]
			db["Config"].(objeto)["Hostname"] = "db-qa"
			app["HostConfig"].(objeto)["NanoCpus"] = 987654321
			switch caso {
			case "hostname forjado":
				app["Config"].(objeto)["Hostname"] = id("5")[:12]
			case "db sem hostname fixo":
				db["Config"].(objeto)["Hostname"] = id("2")[:12]
			case "digest errado":
				f.respostas[api+"/images/"+refDB+"/json"]["RepoDigests"] = []string{refBase}
			}
			servir(t, f)
			pins, err := obs.MedirPinsReferencia(t.Context(), f.esperado, refBase, refDB, "db-qa")
			if caso != "independente" {
				if err == nil || pins != (obs.PinsReferencia{}) {
					t.Fatal("observação indevida ou pins parciais")
				}
				return
			}
			h := func(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
			if err != nil || pins.ConfigApp == "" || pins.HostConfigDB == "" ||
				pins.ConfigDB != h(`{"Hostname":"db-qa","Labels":{"com.docker.compose.oneoff":"False","com.docker.compose.project":"escola-qa","com.docker.compose.service":"db"}}`) ||
				pins.HostConfigApp != h(`{"NanoCpus":987654321,"NetworkMode":"escola-qa_interna","PortBindings":{},"Privileged":false,"PublishAllPorts":false}`) {
				t.Fatal("medição não preservou os campos completos", err)
			}
		})
	}
}

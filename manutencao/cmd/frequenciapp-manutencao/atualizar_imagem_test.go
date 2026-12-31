// Regressões da inspeção de imagem tolerante a rótulos ausentes.
package main

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
)

type executorInspecaoImagem struct {
	saida  string
	erro   string
	falhar bool
	args   []string
}

func (e *executorInspecaoImagem) Executar(_ context.Context, c Comando) error {
	e.args = append([]string(nil), c.Args...)
	if e.falhar {
		if c.Stderr != nil {
			_, _ = io.WriteString(c.Stderr, e.erro)
		}
		return errors.New("exit status 1")
	}
	if c.Stdout != nil {
		_, _ = io.WriteString(c.Stdout, e.saida)
	}
	return nil
}

func (e *executorInspecaoImagem) Iniciar(context.Context, Comando) (Processo, error) {
	return nil, errors.New("não usado")
}

func TestInspecionarImagemAceitaRotulosAusentes(t *testing.T) {
	id := "sha256:" + strings.Repeat("a", 64)
	revisao := strings.Repeat("b", 40)
	casos := []struct {
		nome       string
		saida      string
		revisao    string
		digests    []string
		queroExist bool
	}{
		{
			nome:       "com rótulos",
			saida:      `[{"Id":"` + id + `","Config":{"Labels":{"org.opencontainers.image.revision":"` + revisao + `"}},"RepoDigests":["exemplo/imagem@sha256:` + strings.Repeat("c", 64) + `"]}]`,
			revisao:    revisao,
			digests:    []string{"exemplo/imagem@sha256:" + strings.Repeat("c", 64)},
			queroExist: true,
		},
		{
			nome:       "sem mapa de rótulos",
			saida:      `[{"Id":"` + id + `","Config":{},"RepoDigests":null}]`,
			queroExist: true,
		},
		{
			nome:       "config nula",
			saida:      `[{"Id":"` + id + `","Config":null,"RepoDigests":[]}]`,
			queroExist: true,
		},
		{
			nome:       "array vazio",
			saida:      `[]`,
			queroExist: false,
		},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			ex := &executorInspecaoImagem{saida: caso.saida}
			cfg := &config{}
			info, ok, err := cfg.inspecionarImagem(context.Background(), ex, "exemplo/imagem:teste")
			if err != nil {
				t.Fatalf("erro inesperado: %v", err)
			}
			if ok != caso.queroExist {
				t.Fatalf("existência %v, esperado %v", ok, caso.queroExist)
			}
			if !ok {
				return
			}
			if info.ID != id || info.Revisao != caso.revisao {
				t.Fatalf("imagem inesperada: %+v", info)
			}
			if len(info.Labels) != len(strings.Split(caso.revisao, ",")) && caso.revisao == "" && len(info.Labels) != 0 {
				t.Fatalf("rótulos inesperados: %+v", info.Labels)
			}
			if len(info.RepoDigests) != len(caso.digests) {
				t.Fatalf("resumos inesperados: %+v", info.RepoDigests)
			}
			if len(ex.args) != 3 || ex.args[0] != "image" || ex.args[1] != "inspect" || ex.args[2] != "exemplo/imagem:teste" {
				t.Fatalf("comando inesperado: %v", ex.args)
			}
		})
	}
}

func TestInspecionarImagemRejeitaFormatoInvalidoEAusente(t *testing.T) {
	cfg := &config{}
	if _, ok, err := cfg.inspecionarImagem(context.Background(), &executorInspecaoImagem{saida: "não é json"}, "x"); err == nil || ok {
		t.Fatalf("JSON inválido deveria falhar: ok=%v err=%v", ok, err)
	}
	if _, ok, err := cfg.inspecionarImagem(context.Background(), &executorInspecaoImagem{saida: `[{"Id":"curto"}]`}, "x"); err == nil || ok {
		t.Fatalf("ID inválido deveria falhar: ok=%v err=%v", ok, err)
	}
	ex := &executorInspecaoImagem{falhar: true, erro: "Error response from daemon: No such image: x"}
	if _, ok, err := cfg.inspecionarImagem(context.Background(), ex, "x"); err != nil || ok {
		t.Fatalf("imagem ausente deveria ser tratada: ok=%v err=%v", ok, err)
	}
}

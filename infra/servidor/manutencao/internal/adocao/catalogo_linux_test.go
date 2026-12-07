// Exercita a emissão e a verificação separadas das decisões de catálogo.
package adocao_test

import (
	"context"
	"crypto/ed25519"
	"errors"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
)

func consultaDeCatalogo() adocao.ConsultaCatalogo {
	h := strings.Repeat("a", 64)
	return adocao.ConsultaCatalogo{
		Vinculo: adocao.VinculoBackup{
			Versao: 1, Alvo: h, GeracaoSHA256: h, PerfilSHA256: h, PinosSHA256: h,
			ComposicaoSHA256: h, PinosComposicaoSHA256: h, DestinosSHA256: h,
			CatalogoSHA256: h, PlanoSHA256: h,
		},
		Fase: adocao.PublicarCatalogo, Tentativa: "01234567-89ab-4def-8123-456789abcdef",
		IntencaoSHA256: h, RegistroSHA256: h, CustodiaSHA256: h, Desafio: [32]byte{1},
	}
}

func chavesDeCatalogo(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	return pub, priv
}

func estadoSintetico(vigente, publicado bool) adocao.EstadoCorteCatalogo {
	agora := time.Now().UnixMilli()
	return adocao.EstadoCorteCatalogo{CorteVigente: vigente, LegadoRevogado: true, LegadoDrenado: true,
		RegistroPublicado: publicado, Epoca: 1, PisoSHA256: strings.Repeat("b", 64),
		InicioMS: agora, FimMS: agora + 5000, JanelaInicioMS: agora, JanelaFimMS: agora + 60000}
}

func travaSintetica(context.Context, adocao.VinculoBackup) error { return nil }

func TestCatalogoRecusaAtestacaoSemEstadoDeCorte(t *testing.T) {
	pubCorte, privCorte := chavesDeCatalogo(t)
	_, privCatalogo := chavesDeCatalogo(t)
	a, err := adocao.NovoAssinadorCatalogo(privCatalogo, pubCorte, func(_ context.Context, q adocao.ConsultaCatalogo, desafio [32]byte) (adocao.AtestacaoCatalogo, error) {
		agora := time.Now().UnixMilli()
		x := adocao.AtestacaoCatalogo{Consulta: q, DesafioAssinador: desafio, Estado: adocao.EstadoCorteCatalogo{
			CorteVigente: true, Epoca: 1, PisoSHA256: strings.Repeat("b", 64), InicioMS: agora, FimMS: agora + 5000}}
		copy(x.Assinatura[:], ed25519.Sign(privCorte, x.Mensagem()))
		return x, nil
	}, travaSintetica)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Autorizar(t.Context(), consultaDeCatalogo()); !errors.Is(err, adocao.ErrCorteCatalogo) {
		t.Fatalf("atestação sem prova de drenagem, revogação e janela aceita: %v", err)
	}
}

func TestCatalogoConfereEstadoAssinadoAntesDaTrava(t *testing.T) {
	pubCorte, privCorte := chavesDeCatalogo(t)
	_, privCatalogo := chavesDeCatalogo(t)
	for _, caso := range []struct {
		nome  string
		mudar func(*adocao.AtestacaoCatalogo)
	}{
		{"controle positivo", nil},
		{"legado ainda autorizado", func(a *adocao.AtestacaoCatalogo) { a.Estado.LegadoRevogado = false }},
		{"legado não drenado", func(a *adocao.AtestacaoCatalogo) { a.Estado.LegadoDrenado = false }},
		{"piso ausente", func(a *adocao.AtestacaoCatalogo) { a.Estado.PisoSHA256 = "" }},
		{"época ausente", func(a *adocao.AtestacaoCatalogo) { a.Estado.Epoca = 0 }},
		{"janela encerrada", func(a *adocao.AtestacaoCatalogo) { a.Estado.JanelaFimMS = a.Estado.InicioMS }},
		{"atestação vencida", func(a *adocao.AtestacaoCatalogo) { a.Estado.FimMS = a.Estado.InicioMS }},
		{"alvo divergente", func(a *adocao.AtestacaoCatalogo) { a.Consulta.Vinculo.Alvo = strings.Repeat("f", 64) }},
		{"política divergente", func(a *adocao.AtestacaoCatalogo) { a.Consulta.Vinculo.CatalogoSHA256 = strings.Repeat("f", 64) }},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			provas := 0
			fonte := func(_ context.Context, q adocao.ConsultaCatalogo, desafio [32]byte) (adocao.AtestacaoCatalogo, error) {
				x := adocao.AtestacaoCatalogo{Consulta: q, DesafioAssinador: desafio, Estado: estadoSintetico(true, false)}
				if caso.mudar != nil {
					caso.mudar(&x)
				}
				copy(x.Assinatura[:], ed25519.Sign(privCorte, x.Mensagem()))
				return x, nil
			}
			a, err := adocao.NovoAssinadorCatalogo(privCatalogo, pubCorte, fonte, func(context.Context, adocao.VinculoBackup) error {
				provas++
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			d, err := a.Autorizar(t.Context(), consultaDeCatalogo())
			if caso.mudar == nil {
				if err != nil || provas != 1 || d == (adocao.DecisaoCatalogo{}) {
					t.Fatalf("controle positivo: err=%v provas=%d", err, provas)
				}
			} else if !errors.Is(err, adocao.ErrCorteCatalogo) || provas != 0 || d != (adocao.DecisaoCatalogo{}) {
				t.Fatalf("estado recusado só depois da prova de trava, ou com decisão: err=%v provas=%d", err, provas)
			}
		})
	}
}

func TestCatalogoDecideCadaFaseComCorteFresco(t *testing.T) {
	q := consultaDeCatalogo()
	pubCorte, privCorte := chavesDeCatalogo(t)
	pubCatalogo, privCatalogo := chavesDeCatalogo(t)
	var desafios [][32]byte
	permitido, publicado := true, false
	fonte := func(_ context.Context, consulta adocao.ConsultaCatalogo, desafio [32]byte) (adocao.AtestacaoCatalogo, error) {
		desafios = append(desafios, desafio)
		a := adocao.AtestacaoCatalogo{Consulta: consulta, DesafioAssinador: desafio, Estado: estadoSintetico(permitido, publicado)}
		copy(a.Assinatura[:], ed25519.Sign(privCorte, a.Mensagem()))
		return a, nil
	}
	a, err := adocao.NovoAssinadorCatalogo(privCatalogo, pubCorte, fonte, travaSintetica)
	if err != nil {
		t.Fatal(err)
	}
	publicacao, err := a.Autorizar(t.Context(), q)
	if err != nil || publicacao.Verificar(q, pubCatalogo, pubCorte, time.Now()) != nil {
		t.Fatalf("publicação válida recusada: %v", err)
	}
	desfecho := q
	desfecho.Fase = adocao.DesfechoCatalogo
	desfecho.ReciboSHA256 = strings.Repeat("c", 64)
	desfecho.DesfechoSHA256 = strings.Repeat("d", 64)
	desfecho.Desafio = [32]byte{2}
	if publicacao.Verificar(desfecho, pubCatalogo, pubCorte, time.Now()) == nil {
		t.Fatal("decisão de publicação virou desfecho")
	}
	if _, err := a.Autorizar(t.Context(), desfecho); !errors.Is(err, adocao.ErrCorteCatalogo) {
		t.Fatalf("desfecho autorizado antes da confirmação da publicação: %v", err)
	}
	publicado = true
	permitido = false
	if _, err := a.Autorizar(t.Context(), desfecho); !errors.Is(err, adocao.ErrCorteCatalogo) {
		t.Fatalf("desfecho não recusou após revogação: %v", err)
	}
	permitido = true
	d, err := a.Autorizar(t.Context(), desfecho)
	if err != nil || d.Verificar(desfecho, pubCatalogo, pubCorte, time.Now()) != nil {
		t.Fatalf("controle positivo de desfecho: %v", err)
	}
	if len(desafios) != 4 {
		t.Fatalf("consultas emitidas: %d", len(desafios))
	}
	vistos := map[[32]byte]bool{q.Desafio: true, desfecho.Desafio: true}
	for _, desafio := range desafios {
		if vistos[desafio] || desafio == [32]byte{} {
			t.Fatal("o assinador não gerou um desafio independente por consulta")
		}
		vistos[desafio] = true
	}
}

func TestCatalogoRecusaQuandoAtestacaoVenceNaConsultaDaTrava(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pubCorte, privCorte := chavesDeCatalogo(t)
		_, privCatalogo := chavesDeCatalogo(t)
		fonte := func(_ context.Context, q adocao.ConsultaCatalogo, desafio [32]byte) (adocao.AtestacaoCatalogo, error) {
			e := estadoSintetico(true, false)
			e.FimMS = e.InicioMS + 100
			x := adocao.AtestacaoCatalogo{Consulta: q, DesafioAssinador: desafio, Estado: e}
			copy(x.Assinatura[:], ed25519.Sign(privCorte, x.Mensagem()))
			return x, nil
		}
		consultas := 0
		a, err := adocao.NovoAssinadorCatalogo(privCatalogo, pubCorte, fonte, func(context.Context, adocao.VinculoBackup) error {
			consultas++
			if consultas == 2 {
				time.Sleep(100 * time.Millisecond)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := a.Autorizar(t.Context(), consultaDeCatalogo()); err != nil || consultas != 1 {
			t.Fatalf("controle com atestação vigente: %v, consultas=%d", err, consultas)
		}
		if d, err := a.Autorizar(t.Context(), consultaDeCatalogo()); !errors.Is(err, adocao.ErrCorteCatalogo) || consultas != 2 || d != (adocao.DecisaoCatalogo{}) {
			t.Fatalf("atestação vencida durante a consulta da trava: %v, consultas=%d", err, consultas)
		}
	})
}

func TestCatalogoRecusaReutilizacaoDaAtestacaoDeCorte(t *testing.T) {
	q := consultaDeCatalogo()
	pubCorte, privCorte := chavesDeCatalogo(t)
	_, privCatalogo := chavesDeCatalogo(t)
	var capturada adocao.AtestacaoCatalogo
	fonte := func(_ context.Context, consulta adocao.ConsultaCatalogo, desafio [32]byte) (adocao.AtestacaoCatalogo, error) {
		if capturada.Estado.Epoca != 0 {
			return capturada, nil
		}
		capturada = adocao.AtestacaoCatalogo{Consulta: consulta, DesafioAssinador: desafio, Estado: estadoSintetico(true, false)}
		copy(capturada.Assinatura[:], ed25519.Sign(privCorte, capturada.Mensagem()))
		return capturada, nil
	}
	a, err := adocao.NovoAssinadorCatalogo(privCatalogo, pubCorte, fonte, travaSintetica)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Autorizar(t.Context(), q); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Autorizar(t.Context(), q); !errors.Is(err, adocao.ErrCorteCatalogo) {
		t.Fatalf("atestação anterior ainda vigente foi reutilizada: %v", err)
	}
}

func TestDecisaoCatalogoRecusaConteudoDivergenteEVigenciaExpirada(t *testing.T) {
	q := consultaDeCatalogo()
	pubCorte, privCorte := chavesDeCatalogo(t)
	pubCatalogo, privCatalogo := chavesDeCatalogo(t)
	a, err := adocao.NovoAssinadorCatalogo(privCatalogo, pubCorte, func(_ context.Context, consulta adocao.ConsultaCatalogo, desafio [32]byte) (adocao.AtestacaoCatalogo, error) {
		x := adocao.AtestacaoCatalogo{Consulta: consulta, DesafioAssinador: desafio, Estado: estadoSintetico(true, false)}
		copy(x.Assinatura[:], ed25519.Sign(privCorte, x.Mensagem()))
		return x, nil
	}, travaSintetica)
	if err != nil {
		t.Fatal(err)
	}
	d, err := a.Autorizar(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	agora := time.UnixMilli(d.Atestacao.Estado.InicioMS)
	if err := d.Verificar(q, pubCatalogo, pubCorte, agora); err != nil {
		t.Fatalf("controle positivo: %v", err)
	}
	for nome, trocar := range map[string]func(*adocao.ConsultaCatalogo){
		"desafio":  func(c *adocao.ConsultaCatalogo) { c.Desafio[0]++ },
		"registro": func(c *adocao.ConsultaCatalogo) { c.RegistroSHA256 = strings.Repeat("d", 64) },
		"custodia": func(c *adocao.ConsultaCatalogo) { c.CustodiaSHA256 = strings.Repeat("d", 64) },
		"plano":    func(c *adocao.ConsultaCatalogo) { c.Vinculo.PlanoSHA256 = strings.Repeat("d", 64) },
		"destinos": func(c *adocao.ConsultaCatalogo) { c.Vinculo.DestinosSHA256 = strings.Repeat("d", 64) },
	} {
		t.Run(nome, func(t *testing.T) {
			alterada := q
			trocar(&alterada)
			if d.Verificar(alterada, pubCatalogo, pubCorte, agora) == nil {
				t.Fatal("decisão para consulta divergente aceita")
			}
		})
	}
	if d.Verificar(q, pubCatalogo, pubCorte, time.UnixMilli(d.Atestacao.Estado.FimMS)) == nil {
		t.Fatal("decisão vencida aceita")
	}
	d.Atestacao.Estado.PisoSHA256 = strings.Repeat("e", 64)
	if d.Verificar(q, pubCatalogo, pubCorte, agora) == nil {
		t.Fatal("piso adulterado aceito")
	}
	if _, err := adocao.NovoAssinadorCatalogo(privCorte, pubCorte, nil, travaSintetica); err == nil {
		t.Fatal("assinador sem fonte independente aceito")
	}
}

func TestVerificadorCatalogoNaoReusaDecisaoNaMesmaFase(t *testing.T) {
	q := consultaDeCatalogo()
	pubCorte, privCorte := chavesDeCatalogo(t)
	pubCatalogo, privCatalogo := chavesDeCatalogo(t)
	a, err := adocao.NovoAssinadorCatalogo(privCatalogo, pubCorte, func(_ context.Context, consulta adocao.ConsultaCatalogo, desafio [32]byte) (adocao.AtestacaoCatalogo, error) {
		x := adocao.AtestacaoCatalogo{Consulta: consulta, DesafioAssinador: desafio, Estado: estadoSintetico(true, false)}
		copy(x.Assinatura[:], ed25519.Sign(privCorte, x.Mensagem()))
		return x, nil
	}, travaSintetica)
	if err != nil {
		t.Fatal(err)
	}
	var capturada adocao.DecisaoCatalogo
	v, err := adocao.NovoVerificadorCatalogo(pubCatalogo, pubCorte, func(ctx context.Context, consulta adocao.ConsultaCatalogo) (adocao.DecisaoCatalogo, error) {
		if capturada.Atestacao.Estado.Epoca != 0 {
			return capturada, nil
		}
		d, err := a.Autorizar(ctx, consulta)
		capturada = d
		return d, err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := v.Conferir(t.Context(), q); err != nil || capturada.Atestacao.Consulta.Desafio == q.Desafio {
		t.Fatalf("controle positivo sem desafio do verificador: %v", err)
	}
	if err := v.Conferir(t.Context(), q); !errors.Is(err, adocao.ErrCorteCatalogo) {
		t.Fatalf("decisão anterior aceita na segunda chamada: %v", err)
	}
}

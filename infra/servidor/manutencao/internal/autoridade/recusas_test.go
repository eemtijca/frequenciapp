// Comprova recusas de qualificação sem depender de acesso operacional.
package autoridade_test

import (
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	a "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
)

func exigirRecusa(t *testing.T, v a.Verificador, pacote a.Pacote, instante time.Time, motivo error) {
	t.Helper()
	prova, err := v.Verificar(pacote, instante)
	m, sha := prova.Dados()
	if !errors.Is(err, motivo) || m.Sequencia != 0 || sha != "" {
		t.Fatalf("esperava recusa %v sem prova, recebeu: %v", motivo, err)
	}
}

func TestConfirmaAppSemMigracoesEImagemSemIndice(t *testing.T) {
	p, esperado, m := prepararFixture()
	esperado.Lote.Novas, m.Lote.Novas = []a.Migracao{}, []a.Migracao{}
	m.Ensaios.Migracoes = false
	for _, v := range []*a.Vinculo{&esperado.Vinculo, &m.Vinculo} {
		v.PlanoSHA256, v.BackupSHA256 = "", ""
		v.ImagemAlvo.Indice = ""
		v.ImagemAlvo.Referencia = "ghcr.io/eemtijca/frequenciapp@" + digest("2")
		v.ImagemAlvo.ID = digest("3")
	}
	m.EmitidaEm = agora.Unix()
	v := verificador(t, p, esperado)
	if _, err := v.Verificar(assinar(t, serializar(t, m), 27, a.ContextoAssinatura), agora); err != nil {
		t.Fatalf("qualificação só do app recusada: %v", err)
	}
	m.Lote.Novas = nil
	exigirRecusa(t, v, assinar(t, serializar(t, m), 27, a.ContextoAssinatura), agora, a.ErrVinculo)
	m.Lote.Novas = []a.Migracao{}
	m.Ensaios.Migracoes = true
	exigirRecusa(t, v, assinar(t, serializar(t, m), 27, a.ContextoAssinatura), agora, a.ErrEnsaio)
	m.Ensaios.Migracoes = false
	m.Vinculo.BackupSHA256 = hash("a")
	exigirRecusa(t, v, assinar(t, serializar(t, m), 27, a.ContextoAssinatura), agora, a.ErrVinculo)
}

func TestRecusaAssinaturaDeOutraAutoridadeOuDominio(t *testing.T) {
	p, esperado, m := prepararFixture()
	v := verificador(t, p, esperado)
	b := serializar(t, m)
	exigirRecusa(t, v, assinar(t, b, 28, a.ContextoAssinatura), agora, a.ErrAutenticidade)
	// Mesmo que uma chave fosse reutilizada, o Ed25519 sem contexto do motor não basta.
	exigirRecusa(t, v, assinar(t, b, 27, ""), agora, a.ErrAutenticidade)
	pacote := assinar(t, b, 27, a.ContextoAssinatura)
	m.ExpiraEm++
	pacote.Manifesto = serializar(t, m)
	exigirRecusa(t, v, pacote, agora, a.ErrAutenticidade)
	pacote.Manifesto, pacote.Assinatura = b, pacote.Assinatura[:63]
	exigirRecusa(t, v, pacote, agora, a.ErrAutenticidade)
	pacote.Assinatura = nil
	exigirRecusa(t, v, pacote, agora, a.ErrAutenticidade)
}

func TestRecusaAteComAssinaturaValida(t *testing.T) {
	for _, caso := range []struct {
		nome   string
		motivo error
		mudar  func(*a.Manifesto)
	}{
		{"papel do motor", a.ErrFormato, func(m *a.Manifesto) { m.Papel = "motor-manutencao" }},
		{"outro aplicativo", a.ErrFormato, func(m *a.Manifesto) { m.Aplicativo = "eemtijca/outro" }},
		{"formato novo", a.ErrFormato, func(m *a.Manifesto) { m.Formato++ }},
		{"sem época", a.ErrVigencia, func(m *a.Manifesto) { m.Epoca = 0 }},
		{"época anterior", a.ErrVigencia, func(m *a.Manifesto) { m.Epoca-- }},
		{"época futura", a.ErrVigencia, func(m *a.Manifesto) { m.Epoca++ }},
		{"emissão futura", a.ErrVigencia, func(m *a.Manifesto) { m.EmitidaEm = agora.Unix() + 1 }},
		{"validade acima da política", a.ErrVigencia, func(m *a.Manifesto) { m.ExpiraEm = m.EmitidaEm + 3601 }},
		{"sequência nula", a.ErrSequencia, func(m *a.Manifesto) { m.Sequencia = 0 }},
		{"sequência abaixo do piso", a.ErrSequencia, func(m *a.Manifesto) { m.Sequencia = 39 }},
		{"destino diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.AlvoOperacional = hash("f") }},
		{"base diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.Base = strings.Repeat("c", 40) }},
		{"alvo diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.Alvo = strings.Repeat("c", 40) }},
		{"imagem de base diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.ImagemBaseID = digest("f") }},
		{"registro diferente com mesmo digest", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.ImagemAlvo.Referencia = "outro.test/app@" + digest("1") }},
		{"índice diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.ImagemAlvo.Indice = digest("f") }},
		{"manifesto de plataforma diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.ImagemAlvo.Manifesto = digest("f") }},
		{"config OCI diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.ImagemAlvo.Config = digest("f") }},
		{"ID observado diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.ImagemAlvo.ID = digest("f") }},
		{"modelo da base diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.ModeloBaseSHA256 = hash("f") }},
		{"modelo selado diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.ModeloAlvoSHA256 = hash("f") }},
		{"perfil de ensaio diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.PerfilSHA256 = hash("f") }},
		{"plano omitido", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.PlanoSHA256 = "" }},
		{"backup diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Vinculo.BackupSHA256 = hash("f") }},
		{"checksum do histórico diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Lote.Anteriores[0].SHA256 = hash("f") }},
		{"checksum novo diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Lote.Novas[0].SHA256 = hash("f") }},
		{"nome novo diferente", a.ErrVinculo, func(m *a.Manifesto) { m.Lote.Novas[0].Nome = "20261101000000_outra" }},
		{"lote parcial", a.ErrVinculo, func(m *a.Manifesto) { m.Lote.Novas = m.Lote.Novas[:1] }},
		{"lote em outra ordem", a.ErrVinculo, func(m *a.Manifesto) { m.Lote.Novas[0], m.Lote.Novas[1] = m.Lote.Novas[1], m.Lote.Novas[0] }},
		{"ensaio do app ausente", a.ErrEnsaio, func(m *a.Manifesto) { m.Ensaios.App = false }},
		{"ensaio do lote ausente", a.ErrEnsaio, func(m *a.Manifesto) { m.Ensaios.Migracoes = false }},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			p, esperado, m := prepararFixture()
			caso.mudar(&m)
			exigirRecusa(t, verificador(t, p, esperado), assinar(t, serializar(t, m), 27, a.ContextoAssinatura), agora, caso.motivo)
		})
	}
}

func TestRecusaFormatoAmbiguoOuIncompleto(t *testing.T) {
	p, esperado, m := prepararFixture()
	v := verificador(t, p, esperado)
	base := string(serializar(t, m))
	for _, caso := range []struct{ nome, bruto string }{
		{"campo extra", strings.Replace(base, `"formato":1`, `"formato":1,"extra":true`, 1)},
		{"campo duplicado no lote", strings.Replace(base, `"sha256":"`, `"sha256":null,"sha256":"`, 1)},
		{"campo ausente", strings.Replace(base, `,"epoca":3`, "", 1)},
		{"chave alternativa", strings.Replace(base, `"modeloAlvoSha256"`, `"MODELOALVOSHA256"`, 1)},
		{"quebra de linha extra", base + "\n"},
		{"inválido", base[:len(base)-1]},
		{"objeto excede limite", base + strings.Repeat(" ", 512<<10)},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			if caso.bruto == base {
				t.Fatal("a mutação não alterou o manifesto")
			}
			exigirRecusa(t, v, assinar(t, []byte(caso.bruto), 27, a.ContextoAssinatura), agora, a.ErrFormato)
		})
	}
	exigirRecusa(t, v, a.Pacote{}, agora, a.ErrFormato)
}

func TestRecusaReplayComPisoAtualizadoEProvaExpirada(t *testing.T) {
	p, esperado, m := prepararFixture()
	pacote := assinar(t, serializar(t, m), 27, a.ContextoAssinatura)
	v := verificador(t, p, esperado)
	prova, err := v.Verificar(pacote, agora)
	if err != nil {
		t.Fatal(err)
	}
	confirmado, _ := prova.Dados()
	esperado.UltimaSequencia = confirmado.Sequencia
	exigirRecusa(t, verificador(t, p, esperado), pacote, agora, a.ErrSequencia)
	exigirRecusa(t, v, pacote, agora.Add(time.Minute), a.ErrVigencia)
	exigirRecusa(t, v, pacote, time.Time{}, a.ErrVigencia)
}

func TestRecusaExpectativasSemIdentidadeImutavel(t *testing.T) {
	for _, caso := range []struct {
		nome  string
		mudar func(*a.Esperado)
	}{
		{"tag", func(e *a.Esperado) { e.Vinculo.ImagemAlvo.Referencia = "ghcr.io/eemtijca/frequenciapp:latest" }},
		{"tag junto do digest", func(e *a.Esperado) {
			e.Vinculo.ImagemAlvo.Referencia = "ghcr.io/eemtijca/frequenciapp:latest@" + digest("1")
		}},
		{"ID curto", func(e *a.Esperado) { e.Vinculo.ImagemAlvo.ID = "sha256:1234" }},
		{"índice sem vínculo com referência", func(e *a.Esperado) { e.Vinculo.ImagemAlvo.Indice = digest("2") }},
		{"referência aponta para índice omitido", func(e *a.Esperado) { e.Vinculo.ImagemAlvo.Indice = "" }},
		{"configuração não medida", func(e *a.Esperado) { e.Vinculo.ModeloAlvoSHA256 = "" }},
		{"histórico desconhecido", func(e *a.Esperado) { e.Lote.Anteriores = nil }},
		{"lote desconhecido", func(e *a.Esperado) { e.Lote.Novas = nil }},
		{"migração repetida", func(e *a.Esperado) { e.Lote.Novas[1] = e.Lote.Novas[0] }},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			p, esperado, _ := prepararFixture()
			caso.mudar(&esperado)
			if _, err := a.Preparar(p, esperado); !errors.Is(err, a.ErrVinculo) {
				t.Fatalf("esperava recusa do vínculo: %v", err)
			}
		})
	}
}

func TestRecusaPoliticaAusente(t *testing.T) {
	p, esperado, m := prepararFixture()
	semEpoca, semChave, semPrazo := p, p, p
	semEpoca.Epoca, semChave.ChavePublica, semPrazo.ValidadeMaxima = 0, nil, 0
	for _, invalida := range []a.Politica{semEpoca, semChave, semPrazo} {
		if _, err := a.Preparar(invalida, esperado); !errors.Is(err, a.ErrPolitica) {
			t.Fatalf("esperava recusa da política: %v", err)
		}
	}
	exigirRecusa(t, a.Verificador{}, assinar(t, serializar(t, m), 27, a.ContextoAssinatura), agora, a.ErrPolitica)
}

func TestFixaExpectativasEProtegeResultadoContraAlteracoesDoChamador(t *testing.T) {
	p, esperado, m := prepararFixture()
	v := verificador(t, p, esperado)
	p.ChavePublica[0] ^= 1
	esperado.Lote.Anteriores[0].SHA256 = hash("f")
	esperado.Lote.Novas[0].SHA256 = hash("f")
	pacote := assinar(t, serializar(t, m), 27, a.ContextoAssinatura)
	prova, err := v.Verificar(pacote, agora)
	if err != nil {
		t.Fatal(err)
	}
	pacote.Manifesto[0] = '['
	saida, _ := prova.Dados()
	saida.Lote.Anteriores[0].SHA256 = hash("f")
	saida.Lote.Novas[0].SHA256 = hash("f")
	if atual, _ := prova.Dados(); !reflect.DeepEqual(atual, m) {
		t.Fatal("a prova mudou depois da verificação")
	}
}

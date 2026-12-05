// Inventaria e classifica migrações Compose sem produzir autorização.
package lote

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	raiz             = "prisma/migrations"
	lockfile         = raiz + "/migration_lock.toml"
	arquivoSQL       = "migration.sql"
	modoDiretorio    = "040000"
	modoBlob         = "100644"
	limiteInventario = 2048
	limiteBlob       = 1024 * 1024
	limiteNovas      = 64
	limiteSQLAuto    = 128 * 1024
	larguraPrefixo   = 14
)

var (
	padraoRevisao = regexp.MustCompile(`^[0-9a-f]{40}$`)
	padraoNome    = regexp.MustCompile(`^[0-9]{14}_[a-z0-9_]{1,120}$`)
)

// Entrada representa um diretório Git (040000, sem conteúdo) ou um arquivo
// regular (100644). Conteudo é uma string dos bytes brutos, sem normalização.
type Entrada struct {
	Caminho  string
	Modo     string
	Conteudo string
}

// Inventario projeta a raiz prisma/migrations e todos os seus descendentes.
// O chamador fornece o instantâneo dos objetos da revisão, não do checkout.
// Cada diretório de migração contém apenas migration.sql. O lockfile é opcional.
// PrimeiroPai é o primeiro pai real do alvo; vazio quando não observado.
type Inventario struct {
	Revisao     string
	PrimeiroPai string
	Entradas    []Entrada
}

// Registro projeta uma linha do histórico protegido do PostgreSQL. O observacao
// marca Completa só para uma linha não revertida, com início e fim finitos e
// coerentes, ao menos um passo aplicado e início único no retrato.
type Registro struct {
	Nome     string
	SHA256   string
	Completa bool
}

// Migracao identifica um SQL pelos bytes, pelo caminho e pelo nome no Prisma.
type Migracao struct {
	Nome    string
	Caminho string
	SHA256  string
}

// Classe é o diagnóstico do lote antes de qualquer tentativa de aplicação.
type Classe string

const (
	RevisaoInvalida       Classe = "revisao_invalida"
	InventarioInvalido    Classe = "inventario_invalido"
	HistoricoReescrito    Classe = "historico_reescrito"
	HistoricoDesconhecido Classe = "historico_desconhecido"
	HistoricoDivergente   Classe = "historico_divergente"
	SemMigracoesNovas     Classe = "sem_migracoes_novas"
	ForaDaPolitica        Classe = "fora_da_politica_automatica"
	RequerEnsaio          Classe = "requer_ensaio"
)

// Diagnostico registra a transição observada. Anteriores e Novas variam apenas
// com os inventários válidos e não reescritos, não com o retrato do banco.
// Nenhuma classe autoriza execução. RequerEnsaio não afirma que o SQL é
// elegível: a política completa e a evidência independente ainda são exigidas.
type Diagnostico struct {
	Base       string
	Alvo       string
	Anteriores []Migracao
	Novas      []Migracao
	Classe     Classe
	Motivo     string
}

// Classificar lê sem modificar os inventários e a observação anterior à troca.
// O histórico precisa ser da base, em ordem de started_at, sem excluir linhas
// revertidas. nil significa histórico indisponível, não uma consulta vazia.
// O diagnóstico não adota histórico parcial nem confirma uma tentativa anterior.
func Classificar(base, alvo Inventario, historico []Registro) Diagnostico {
	if !padraoRevisao.MatchString(base.Revisao) || !padraoRevisao.MatchString(alvo.Revisao) || base.Revisao == alvo.Revisao {
		return Diagnostico{Classe: RevisaoInvalida}
	}
	r := Diagnostico{Base: base.Revisao, Alvo: alvo.Revisao}
	antigas := inventariar(base.Entradas)
	candidatas := inventariar(alvo.Entradas)
	if antigas == nil || candidatas == nil {
		r.Classe = InventarioInvalido
		return r
	}
	for caminho, entrada := range antigas {
		if caminho != lockfile && candidatas[caminho] != entrada {
			r.Classe = HistoricoReescrito
			return r
		}
	}
	if antigas[lockfile] != candidatas[lockfile] {
		r.Classe = HistoricoReescrito
		return r
	}
	for caminho, entrada := range candidatas {
		if entrada.Modo != modoBlob || caminho == lockfile {
			continue
		}
		nome := strings.TrimSuffix(strings.TrimPrefix(caminho, raiz+"/"), "/"+arquivoSQL)
		hash := sha256.Sum256([]byte(entrada.Conteudo))
		m := Migracao{Nome: nome, Caminho: caminho, SHA256: hex.EncodeToString(hash[:])}
		if _, antiga := antigas[caminho]; antiga {
			r.Anteriores = append(r.Anteriores, m)
		} else {
			r.Novas = append(r.Novas, m)
		}
	}
	porNome := func(a, b Migracao) int { return strings.Compare(a.Nome, b.Nome) }
	slices.SortFunc(r.Anteriores, porNome)
	slices.SortFunc(r.Novas, porNome)
	switch {
	case historico == nil:
		r.Classe = HistoricoDesconhecido
	case !confereHistorico(historico, r.Anteriores):
		r.Classe = HistoricoDivergente
	case len(r.Novas) == 0:
		r.Classe = SemMigracoesNovas
	default:
		r.Motivo = motivoForaDaPolitica(r, alvo.PrimeiroPai, candidatas)
		if r.Motivo != "" {
			r.Classe = ForaDaPolitica
		} else {
			r.Classe = RequerEnsaio
		}
	}
	return r
}

func confereHistorico(historico []Registro, esperadas []Migracao) bool {
	if len(historico) != len(esperadas) {
		return false
	}
	for i, m := range esperadas {
		if historico[i] != (Registro{Nome: m.Nome, SHA256: m.SHA256, Completa: true}) {
			return false
		}
	}
	return true
}

// Só verifica condições necessárias de scripts/servidor/politica-migracoes-auto.mjs.
// Não interpreta SQL nem verifica o ensaio de evidencia-migracoes-auto.mjs.
func motivoForaDaPolitica(r Diagnostico, primeiroPai string, entradas map[string]Entrada) string {
	if primeiroPai != r.Base {
		return "primeiro_pai_divergente"
	}
	if len(r.Novas) > limiteNovas {
		return "quantidade_de_novas"
	}
	ultimoPrefixo := r.Anteriores[len(r.Anteriores)-1].Nome[:larguraPrefixo]
	// A primeira nova basta: a lista já está ordenada pelo nome canônico.
	if r.Novas[0].Nome[:larguraPrefixo] <= ultimoPrefixo {
		return "prefixo_nao_posterior"
	}
	for _, m := range r.Novas {
		sql := entradas[m.Caminho].Conteudo
		if len(sql) == 0 || len(sql) > limiteSQLAuto {
			return "tamanho_sql"
		}
		for i := 0; i < len(sql); i++ {
			b := sql[i]
			if (b < ' ' || b > '~') && b != '\t' && b != '\r' && b != '\n' {
				return "bytes_sql_fora_do_subconjunto"
			}
		}
	}
	return ""
}

// Um inventário válido é completo na raiz projetada, inclusive diretórios.
func inventariar(entradas []Entrada) map[string]Entrada {
	if len(entradas) > limiteInventario*2+2 {
		return nil
	}
	porCaminho := make(map[string]Entrada, len(entradas))
	pastas := 0
	for _, entrada := range entradas {
		caminho := entrada.Caminho
		if _, duplicado := porCaminho[caminho]; duplicado {
			return nil
		}
		modo := modoBlob
		switch caminho {
		case raiz:
			modo = modoDiretorio
		case lockfile:
		default:
			relativo, naRaiz := strings.CutPrefix(caminho, raiz+"/")
			nome, arquivo, temArquivo := strings.Cut(relativo, "/")
			if !naRaiz || !padraoNome.MatchString(nome) {
				return nil
			}
			if !temArquivo {
				modo = modoDiretorio
				pastas++
			} else if arquivo != arquivoSQL || !utf8.ValidString(entrada.Conteudo) {
				return nil
			}
		}
		if entrada.Modo != modo || len(entrada.Conteudo) > limiteBlob || (modo == modoDiretorio && entrada.Conteudo != "") {
			return nil
		}
		porCaminho[caminho] = entrada
	}
	if porCaminho[raiz].Modo != modoDiretorio || pastas == 0 || pastas > limiteInventario {
		return nil
	}
	for caminho, entrada := range porCaminho {
		if caminho == raiz || caminho == lockfile {
			continue
		}
		if entrada.Modo == modoDiretorio {
			if porCaminho[caminho+"/"+arquivoSQL].Modo != modoBlob {
				return nil
			}
		} else if porCaminho[strings.TrimSuffix(caminho, "/"+arquivoSQL)].Modo != modoDiretorio {
			return nil
		}
	}
	return porCaminho
}

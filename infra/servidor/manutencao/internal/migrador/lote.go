// Valida o inventário fechado e a política mínima antes de abrir a sessão.
package migrador

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"unicode/utf8"
)

var (
	revisaoRE  = regexp.MustCompile(`^[0-9a-f]{40}$`)
	hashRE     = regexp.MustCompile(`^[0-9a-f]{64}$`)
	migracaoRE = regexp.MustCompile(`^[0-9]{14}_[a-z0-9_]{1,120}$`)
	nomeRE     = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,62}$`)
	schemaRE   = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)
	alterRE    = regexp.MustCompile(`(?i)^ALTER[ \t\r\n]+TABLE[ \t\r\n]+(?:ONLY[ \t\r\n]+)?"([a-z_][a-z0-9_]{0,62})"[ \t\r\n]+ADD[ \t\r\n]+COLUMN[ \t\r\n]+"([a-z_][a-z0-9_]{0,62})"[ \t\r\n]+(BIGINT|BOOLEAN|INTEGER|TEXT)$`)
)

func inteiroPositivo(s string, bits int) bool {
	n, e := strconv.ParseUint(s, 10, bits)
	return e == nil && n > 0 && strconv.FormatUint(n, 10) == s
}

func preparar(p Pedido) ([]string, error) {
	return validarLote(p, p.Aprovacao.pedeTransicao())
}

// ValidarExpectativaAditiva confere as somas e o léxico restrito com o pin
// do backup presente. Não prepara uma sessão nem admite a exceção histórica.
func ValidarExpectativaAditiva(a Aprovacao, arquivos []Arquivo) error {
	return ValidarAditiva(Pedido{Base: a.Base, Alvo: a.Alvo, Aprovacao: a, Arquivos: arquivos})
}

// ValidarAditiva confere somente o pedido SQL, sem I/O. O vínculo de primeiro
// pai e a observação independente do histórico cabem ao coordenador.
func ValidarAditiva(p Pedido) error {
	_, err := prepararAditiva(p)
	return err
}

func prepararAditiva(p Pedido) ([]string, error) {
	a := p.Aprovacao
	if !hashRE.MatchString(a.BackupSHA256) || (a.Base == baseTransicao && a.Alvo == alvoTransicao) {
		return nil, ErrLote
	}
	return validarLote(p, false)
}

func validarLote(p Pedido, transicao bool) ([]string, error) {
	a := p.Aprovacao
	i := a.Identidade
	total := len(a.Anteriores) + len(a.Novas)
	if p.Base != a.Base || p.Alvo != a.Alvo || a.Base == a.Alvo || !revisaoRE.MatchString(a.Base) || !revisaoRE.MatchString(a.Alvo) ||
		(p.IntencaoSHA256 != "" && !hashRE.MatchString(p.IntencaoSHA256)) ||
		!hashRE.MatchString(a.ImpressaoBase) || !hashRE.MatchString(a.ImpressaoAlvo) || a.ImpressaoBase == a.ImpressaoAlvo ||
		!inteiroPositivo(i.Cluster, 64) || !inteiroPositivo(i.BancoOID, 32) || !inteiroPositivo(i.SchemaOID, 32) ||
		!nomeRE.MatchString(i.Banco) || !nomeRE.MatchString(i.Usuario) || !schemaRE.MatchString(i.Schema) ||
		strings.HasPrefix(i.Schema, "pg_") || i.Schema == "information_schema" ||
		len(a.Anteriores) == 0 || len(a.Novas) == 0 || len(a.Novas) > 64 || total > 2048 || len(p.Arquivos) != total {
		return nil, ErrLote
	}
	if transicao && !a.confereTransicao() {
		return nil, ErrLote
	}
	tabelas := make(map[string]bool)
	anterior := ""
	instrucoes := 0
	for pos, m := range slices.Concat(a.Anteriores, a.Novas) {
		arq := p.Arquivos[pos]
		if arq.Nome != m.Nome || !migracaoRE.MatchString(m.Nome) || m.Nome <= anterior ||
			(pos == len(a.Anteriores) && m.Nome[:14] <= anterior[:14]) || !hashRE.MatchString(m.SHA256) ||
			len(arq.SQL) == 0 || len(arq.SQL) > 1<<20 || !utf8.ValidString(arq.SQL) {
			return nil, ErrLote
		}
		soma := sha256.Sum256([]byte(arq.SQL))
		if hex.EncodeToString(soma[:]) != m.SHA256 {
			return nil, ErrLote
		}
		anterior = m.Nome
		if pos < len(a.Anteriores) {
			continue
		}
		if len(arq.SQL) > 128<<10 {
			return nil, ErrLote
		}
		if transicao {
			// Os nomes e as somas desta transição já foram comparados com o
			// pin local; mesmo uma aprovação de origem confiável não os altera.
			continue
		}
		// O léxico não reconhece strings, comentários de bloco ou escapes. Os
		// identificadores realmente enviados devem ser minúsculos, inclusive aspas.
		for j := 0; j < len(arq.SQL); j++ {
			b := arq.SQL[j]
			if (b < 32 || b > 126) && b != '\n' && b != '\r' && b != '\t' {
				return nil, ErrLote
			}
		}
		linhas := strings.FieldsFunc(arq.SQL, func(r rune) bool { return r == '\r' || r == '\n' })
		for j := range linhas {
			linhas[j], _, _ = strings.Cut(linhas[j], "--")
		}
		partes := strings.Split(strings.Join(linhas, "\n"), ";")
		if len(partes) < 2 || strings.TrimSpace(partes[len(partes)-1]) != "" {
			return nil, ErrLote
		}
		for _, parte := range partes[:len(partes)-1] {
			m := alterRE.FindStringSubmatch(strings.TrimSpace(parte))
			if len(m) != 4 || !schemaRE.MatchString(m[1]) || !schemaRE.MatchString(m[2]) ||
				strings.HasPrefix(m[1], "pg_") || m[1] == "_prisma_migrations" {
				return nil, ErrLote
			}
			tabelas[m[1]] = true
			instrucoes++
			if instrucoes > 512 {
				return nil, ErrLote
			}
		}
	}
	if transicao {
		return []string{"fila_planilha", "participantes_prova", "provas_especificas"}, nil
	}
	nomes := make([]string, 0, len(tabelas))
	for nome := range tabelas {
		nomes = append(nomes, nome)
	}
	slices.Sort(nomes)
	return nomes, nil
}

func conferirMarcador(p Pedido) error {
	if p.Autorizacao == nil {
		return ErrAutorizacao
	}
	esperado := p.Marcador()
	f, e := p.Autorizacao.OpenFile("autorizar", syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if e != nil {
		return ErrAutorizacao
	}
	defer f.Close()
	info, e := f.Stat()
	if e != nil || !info.Mode().IsRegular() || info.Size() != int64(len(esperado)) {
		return ErrAutorizacao
	}
	bytes, e := io.ReadAll(io.LimitReader(f, int64(len(esperado)+1)))
	// A remoção ou troca detectável durante a leitura também revoga a autorização.
	atual, erroStat := p.Autorizacao.Lstat("autorizar")
	if e != nil || erroStat != nil || !mesmoArquivo(info, atual) || string(bytes) != esperado {
		return ErrAutorizacao
	}
	return nil
}

func literal(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
func id(s string) string      { return fmt.Sprintf(`"%s"`, s) } // Apenas identificadores já validados.

// Restringe a exceção de DDL à transição qualificada pelos objetos do repositório.
package migrador

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
)

const (
	baseTransicao        = "39eec61e86f505fc21a894b0f7ddb6006ab2f119"
	alvoTransicao        = "c9ec456829188b4dbc12f15814eeef6ff4b8c5a6"
	baseInventarioSHA256 = "98817fa00e099dd00c3e86dafb50907855b77aeddf747ebf5fae801477df48de"
)

var migracoesTransicao = [...]Migracao{
	{"20261128140000_fila_trabalhos", "c36add81f8583893b4330ba14ab3d92aaa6585416333cdf891a03456fcf9f384"},
	{"20261128160000_local_do_aluno_na_prova", "6d71607cd1cc0dcfcc505505ebe84e83a83baeddf05093d7ef46d27d95b0fc11"},
	{"20261128180000_fila_agenda_e_bloqueio_mensal", "a5b2dccdeb2059e5013fa23e1bc0fbe282e16f0108f39832d4651f7d73a1fbca"},
	{"20261128183000_rota_da_prova", "f70e16f4d085d7a771e77f47f4d349f4c45f53a2fc8b4c7aca24c621e39c21c6"},
}

func (a Aprovacao) pedeTransicao() bool {
	return a.BackupSHA256 != "" || (a.Base == baseTransicao && a.Alvo == alvoTransicao)
}

func (a Aprovacao) confereTransicao() bool {
	if a.Base != baseTransicao || a.Alvo != alvoTransicao || len(a.Anteriores) != 53 ||
		!hashRE.MatchString(a.BackupSHA256) || !slices.Equal(a.Novas, migracoesTransicao[:]) {
		return false
	}
	// Cada linha tem um nome canônico seguido do SHA-256 do blob Git.
	h := sha256.New()
	for _, m := range a.Anteriores {
		if !migracaoRE.MatchString(m.Nome) || !hashRE.MatchString(m.SHA256) {
			return false
		}
		fmt.Fprintf(h, "%s %s\n", m.Nome, m.SHA256)
	}
	return hex.EncodeToString(h.Sum(nil)) == baseInventarioSHA256
}

//go:embed testemunho-transicao.sql
var sqlTestemunhoTransicao string

func imprimirTransicao(s *sessao, schema string, concluida bool) (string, error) {
	var o struct {
		SHA256     string
		Base, Alvo bool
	}
	q := strings.ReplaceAll(sqlTestemunhoTransicao, "@SCHEMA@", literal(schema))
	if e := s.consulta(q, &o); e != nil || (!concluida && !o.Base) || (concluida && !o.Alvo) || !hashRE.MatchString(o.SHA256) {
		return "", ErrImpressao
	}
	return o.SHA256, nil
}

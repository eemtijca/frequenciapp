// Confere os arquivos administrativos e os pinos que não vêm do motor candidato.
package lancador

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

const limiteConfiguracao = 64 << 10

var (
	errConfiguracao = errors.New("configuração administrativa inválida")
	hexSHA256       = regexp.MustCompile(`^[a-f0-9]{64}$`)
	identificador   = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,62}$`)
	schemaValido    = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)
	destinatario    = regexp.MustCompile(`^(?:[A-F0-9]{40}|[A-F0-9]{64})$`)
)

type fonte struct {
	raiz string
	uid  uint32
}

type perfil struct {
	Versao                   int    `json:"versao"`
	Alvo                     string `json:"alvo"`
	RaizTrava                string `json:"raizTrava"`
	RaizJournal              string `json:"raizJournal"`
	AncoraQualificacaoSHA256 string `json:"ancoraQualificacaoSha256"`
	DiretorioCopia           string `json:"diretorioCopia"`
	Pausada                  bool   `json:"pausada"`
	InicioMinuto             int    `json:"inicioMinuto"`
	FimMinuto                int    `json:"fimMinuto"`
	Socket                   string `json:"socket"`
	Porta                    int    `json:"porta"`
	Usuario                  string `json:"usuario"`
	Banco                    string `json:"banco"`
	Cluster                  string `json:"cluster"`
	Schema                   string `json:"schema"`
	DiretorioPostgres        string `json:"diretorioPostgres"`
	BinarioGPG               string `json:"binarioGpg"`
	ChaveiroGPG              string `json:"chaveiroGpg"`
	DestinatarioGPG          string `json:"destinatarioGpg"`
}

type pinos struct {
	Versao       int             `json:"versao"`
	PerfilSHA256 string          `json:"perfilSha256"`
	Recursos     map[string]pino `json:"recursos"`
}

type pino struct {
	Dispositivo uint64 `json:"dispositivo"`
	Inode       uint64 `json:"inode"`
	SHA256      string `json:"sha256"`
}

type configuracao struct {
	perfil perfil
	pinos  pinos
	// Inclui o inode da raiz e de cada arquivo administrativo: cópias
	// idênticas de uma configuração revogada não preservam a adoção aberta.
	identidades           [3]pino
	identidadesComposicao [2]pino
	composicao            composicaoBackup
	pinosComposicao       pinosComposicao
	travaExterna          execucao.TravaExterna
	custodiante           rotina.CustodianteCatalogo
	journalCompartilhado  bool
	escritorJournal       execucao.EscritorJournal
	recursos              map[string]recurso
}

type recurso struct {
	caminho string
	tipo    tipoRecurso
	// Diretórios de prova pertencem ao UID não-root do helper, não ao
	// administrador que carrega a configuração.
	uid        uint32
	uidProprio bool
}

func (r recurso) dono(padrao uint32) uint32 {
	if r.uidProprio {
		return r.uid
	}
	return padrao
}

func (f fonte) carregar() (configuracao, error) {
	return f.carregarCom(false)
}

func (f fonte) carregarCompartilhado() (configuracao, error) {
	return f.carregarCom(true)
}

func (f fonte) carregarCom(journalCompartilhado bool) (configuracao, error) {
	var c configuracao
	raiz, st, err := abrirProtegido(f.raiz, f.uid, diretorioPrivado)
	if err != nil {
		return c, err
	}
	defer raiz.Close()
	c.identidades[0] = identidade(st)
	pb, pp, err := lerAdministrativo(raiz, "perfil.json", f.uid)
	if err != nil {
		return c, err
	}
	pi, ip, err := lerAdministrativo(raiz, "pinos.json", f.uid)
	if err != nil || !decodificar(pb, &c.perfil) || !decodificarPinos(pi, &c.pinos) || c.pinos.PerfilSHA256 != pp.SHA256 || !c.perfil.valido(f.raiz) {
		return configuracao{}, errConfiguracao
	}
	c.identidades[1], c.identidades[2] = pp, ip
	c.journalCompartilhado = journalCompartilhado
	c.recursos = c.perfil.recursosCom(journalCompartilhado)
	if !c.pinos.validos(c.recursos) {
		return configuracao{}, errConfiguracao
	}
	return c, nil
}

func (f fonte) revalidar(c configuracao, restaurando bool) bool {
	if !f.mesmaConfiguracao(c) {
		return false
	}
	for nome := range c.recursos {
		// Restauração nunca conecta à origem, que pode estar desligada.
		// O perfil e o catálogo independente ainda vinculam sua identidade.
		if restaurando && nome == "socket" {
			continue
		}
		if !c.confereRecurso(nome, f.uid) {
			return false
		}
	}
	if c.composicao.Versao != 0 {
		for nome, r := range c.composicao.recursos() {
			if restaurando && nome == "socketCorte" {
				continue
			}
			observado, err := observarRecurso(r, f.uid)
			if err != nil || observado != c.pinosComposicao.Recursos[nome] {
				return false
			}
		}
	}
	return true
}

func (f fonte) mesmaConfiguracao(c configuracao) bool {
	if c.composicao.Versao != 0 {
		atual, _, _, err := f.carregarComposicao()
		return err == nil && atual.identidades == c.identidades && atual.identidadesComposicao == c.identidadesComposicao
	}
	atual, err := f.carregar()
	return err == nil && atual.identidades == c.identidades
}

func (c configuracao) confereRecurso(nome string, uid uint32) bool {
	r := c.recursos[nome]
	observado, err := observarRecurso(r, uid)
	return err == nil && observado == c.pinos.Recursos[nome]
}

func (p perfil) valido(raiz string) bool {
	id, err := strconv.ParseUint(p.Cluster, 10, 64)
	if err != nil || id == 0 || strconv.FormatUint(id, 10) != p.Cluster || p.Versao != 1 || !hexSHA256.MatchString(p.Alvo) ||
		(p.AncoraQualificacaoSHA256 != "" && !hexSHA256.MatchString(p.AncoraQualificacaoSHA256)) ||
		!identificador.MatchString(p.Usuario) || !identificador.MatchString(p.Banco) || !schemaValido.MatchString(p.Schema) || !destinatario.MatchString(p.DestinatarioGPG) ||
		p.Porta < 1 || p.Porta > 65535 || strings.Contains(p.Socket, ",") || p.InicioMinuto < 0 || p.FimMinuto > 1440 || p.InicioMinuto >= p.FimMinuto ||
		!caminhoValido(p.DiretorioPostgres) || !caminhoValido(p.BinarioGPG) {
		return false
	}
	raizes := []string{raiz, p.RaizTrava, p.RaizJournal, p.DiretorioCopia, p.ChaveiroGPG, p.Socket}
	for i, caminho := range raizes {
		if !caminhoValido(caminho) || sobreposto(caminho, p.DiretorioPostgres) || sobreposto(caminho, p.BinarioGPG) {
			return false
		}
		for _, outro := range raizes[:i] {
			if sobreposto(caminho, outro) {
				return false
			}
		}
	}
	return true
}

func sobreposto(a, b string) bool {
	return strings.HasPrefix(a+"/", b+"/") || strings.HasPrefix(b+"/", a+"/")
}

func (p perfil) recursos() map[string]recurso {
	return p.recursosCom(false)
}

func (p perfil) recursosCom(journalCompartilhado bool) map[string]recurso {
	tipoJournal := diretorioPrivado
	if journalCompartilhado {
		tipoJournal = diretorioJournal
	}
	return map[string]recurso{
		"diretorioTrava":  {caminho: p.RaizTrava, tipo: diretorioPrivado},
		"trava":           {caminho: filepath.Join(p.RaizTrava, "operacoes-"+p.Alvo+".lock"), tipo: arquivoTrava},
		"journal":         {caminho: p.RaizJournal, tipo: tipoJournal},
		"copia":           {caminho: p.DiretorioCopia, tipo: diretorioPrivado},
		"chaveiro":        {caminho: p.ChaveiroGPG, tipo: diretorioPrivado},
		"diretorioSocket": {caminho: p.Socket, tipo: diretorioPrivado},
		"socket":          {caminho: filepath.Join(p.Socket, fmt.Sprintf(".s.PGSQL.%d", p.Porta)), tipo: socketPrivado},
		"gpg":             {caminho: p.BinarioGPG, tipo: executavel},
		"psql":            {caminho: filepath.Join(p.DiretorioPostgres, "psql"), tipo: executavel},
		"pgDump":          {caminho: filepath.Join(p.DiretorioPostgres, "pg_dump"), tipo: executavel},
		"pgRestore":       {caminho: filepath.Join(p.DiretorioPostgres, "pg_restore"), tipo: executavel},
	}
}

func (p pinos) validos(recursos map[string]recurso) bool {
	if p.Versao != 1 || len(p.Recursos) != len(recursos) {
		return false
	}
	vistos := make(map[[2]uint64]bool, len(recursos))
	for nome, r := range recursos {
		pin := p.Recursos[nome]
		id := [2]uint64{pin.Dispositivo, pin.Inode}
		if pin.Inode == 0 || vistos[id] || (r.tipo == executavel && !hexSHA256.MatchString(pin.SHA256)) || (r.tipo != executavel && pin.SHA256 != "") {
			return false
		}
		vistos[id] = true
	}
	return true
}

func (c configuracao) adocao() rotina.Adocao {
	p := c.perfil
	return rotina.Adocao{
		Alvo: p.Alvo, RevisaoSHA256: c.pinos.PerfilSHA256, RaizTrava: p.RaizTrava, RaizJournal: p.RaizJournal,
		AncoraQualificacaoSHA256: p.AncoraQualificacaoSHA256, Pausada: p.Pausada,
		Janela: agenda.Politica{InicioMinuto: p.InicioMinuto, FimMinuto: p.FimMinuto, Tentativas: 1, Intervalo: time.Minute},
		Banco:  copia.Banco{Socket: p.Socket, Porta: p.Porta, Usuario: p.Usuario, Nome: p.Banco, Cluster: p.Cluster},
		Schema: p.Schema, DiretorioCopia: p.DiretorioCopia, DiretorioPostgres: p.DiretorioPostgres,
		BinarioGPG: p.BinarioGPG, ChaveiroGPG: p.ChaveiroGPG, DestinatarioGPG: p.DestinatarioGPG,
		Dropbox: c.composicao.dropboxAdocao(), TravaExterna: c.travaExterna,
		JournalCompartilhado: c.journalCompartilhado,
		EscritorJournal:      c.escritorJournal,
	}
}

func hashBytes(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

func decodificarPinos(b []byte, p *pinos) bool {
	if !decodificar(b, p) {
		return false
	}
	campos, _ := objeto(b)
	mapa, ok := objeto(campos["recursos"])
	if !ok {
		return false
	}
	for _, v := range mapa {
		var pin pino
		if !decodificar(v, &pin) {
			return false
		}
	}
	return true
}

// Confere as chaves exatas antes de Unmarshal, cujo mapeamento aceita caixa
// diferente, duplicatas e null em escalares. Objetos internos têm seu esquema.
func decodificar[T any](b []byte, destino *T) bool {
	m, ok := objeto(b)
	var zero T
	modelo, _ := json.Marshal(zero)
	// O modelo serve só para enumerar nomes; recursos nil é null no modelo.
	chaves, temModelo := objeto(modelo)
	if !ok || !temModelo || len(m) != len(chaves) {
		return false
	}
	for chave := range chaves {
		v, existe := m[chave]
		if !existe || bytes.Equal(bytes.TrimSpace(v), []byte("null")) {
			return false
		}
	}
	return json.Unmarshal(b, destino) == nil
}

// decodificarCanonico rejeita também subobjetos com caixa divergente,
// duplicatas, chaves desconhecidas e null em escalares: o unmarshal perde
// essas formas e o marshal deixa de coincidir com os bytes de entrada.
func decodificarCanonico[T any](b []byte, destino *T) bool {
	if json.Unmarshal(b, destino) != nil {
		return false
	}
	canonico, err := json.Marshal(destino)
	return err == nil && bytes.Equal(b, canonico)
}

func objeto(b []byte) (map[string]json.RawMessage, bool) {
	if !utf8.Valid(b) {
		return nil, false
	}
	d := json.NewDecoder(bytes.NewReader(b))
	if abre, err := d.Token(); err != nil || abre != json.Delim('{') {
		return nil, false
	}
	m := make(map[string]json.RawMessage)
	for d.More() {
		chave, err := d.Token()
		nome, ok := chave.(string)
		if err != nil || !ok || m[nome] != nil {
			return nil, false
		}
		var v json.RawMessage
		if d.Decode(&v) != nil {
			return nil, false
		}
		m[nome] = v
	}
	if fim, err := d.Token(); err != nil || fim != json.Delim('}') {
		return nil, false
	}
	_, err := d.Token()
	return m, err == io.EOF
}

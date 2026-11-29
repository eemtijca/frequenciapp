// Confere a identidade física observável da pilha, sem acessar a aplicação ou o banco.
package observador

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"
)

const (
	rotuloProjeto = "com.docker.compose.project"
	rotuloServico = "com.docker.compose.service"
	rotuloAvulso  = "com.docker.compose.oneoff"
	maxServicos   = 32
	maxRedes      = 16
)

var (
	nomeValido    = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)
	projetoValido = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)
	idValido      = regexp.MustCompile(`^[a-f0-9]{64}$`)
	imagemValida  = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
	revisaoValida = regexp.MustCompile(`^[a-f0-9]{40}$`)
	refValida     = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+(?::[0-9]{1,5})?/[a-z0-9]+(?:[._/-][a-z0-9]+)*@sha256:[a-f0-9]{64}$`)
	errEntrada    = errors.New("identidade esperada do Engine inválida")
	errDaemon     = errors.New("daemon do Engine divergente")
	errPilha      = errors.New("inventário Compose físico divergente")
	errApp        = errors.New("configuração física do app divergente")
	errBanco      = errors.New("configuração física do serviço db divergente")
	errImagem     = errors.New("imagem local divergente")
	errRede       = errors.New("rede física do Engine divergente")
)

// Esperado vem de uma autoridade independente da inspeção que será conferida.
// Serviços e redes descrevem conjuntos fechados. A referência por digest e o ID
// da candidata são vínculos distintos, não dois formatos do mesmo identificador.
type Esperado struct {
	Socket                                 SocketEsperado
	Daemon, Raiz, Projeto                  string
	RevisaoApp, ImagemAppID                string
	ReferenciaCandidata, ImagemCandidataID string
	Servicos                               map[string]ServicoEsperado
	Redes                                  map[string]string
	RedeBanco                              string
	VolumeBanco                            VolumeBanco
	// Qualificacao, quando presente, também exige a configuração efetiva e
	// o destino das duas URLs do app, antes de devolver os endereços da pilha.
	Qualificacao *ContratoQualificacao
}

// ContratoQualificacao contém pins de Config e HostConfig do app e db,
// materializados independentemente dos inspects desta chamada. Os hashes são
// do JSON canônico (encoding/json, UseNumber), com Env em ordem lexical.
// O hostname automático do app só é neutralizado após conferir o ID curto.
type ContratoQualificacao struct {
	ConfigApp, HostConfigApp, ConfigDB, HostConfigDB, ImagemDB string
	Banco, UsuarioApp, Schema                                  string
	PortaDB                                                    uint16
	HostnameAppAutomatico                                      bool `json:",omitempty"`
}

// ServicoEsperado fixa as ligações e a identidade adotada, incluindo reinícios.
// Só o app pode deixar ID e Inicio vazios, para observar uma instância nova.
type ServicoEsperado struct {
	ID, Inicio string
	Redes      []string
}

// VolumeBanco fixa a montagem persistente observada no contêiner do banco.
type VolumeBanco struct{ Nome, Origem, Destino string }

// Instancia identifica uma partida observada, não apenas o objeto Docker.
type Instancia struct{ ID, Inicio string }

// Retrato só contém a projeção física. Não atesta modelo, schema, saúde HTTP,
// impressão PostgreSQL ou histórico, e não autoriza conexão ou mutação por si só.
type Retrato struct {
	Daemon, Projeto                            string
	App                                        Instancia
	RevisaoApp, ImagemAppID, ImagemCandidataID string
	Preservados                                map[string]Instancia
	Redes                                      map[string]string
	IPApp, IPBanco                             netip.Addr
}

// Observar faz somente GET no socket fixado. Qualquer incerteza devolve um retrato
// zero. O chamador deve manter exclusão contra escritores: as leituras não são
// transacionais. Não altere as coleções de Esperado durante a chamada.
func Observar(ctx context.Context, e Esperado) (Retrato, error) {
	return observar(ctx, e, nil)
}

func observar(ctx context.Context, e Esperado, capturar func(context.Context, *http.Transport, container, container) error) (Retrato, error) {
	if ctx == nil || ctx.Err() != nil || !e.valido() {
		return Retrato{}, errEntrada
	}
	ctx, cancelar := context.WithTimeout(ctx, 10*time.Second)
	defer cancelar()
	tr := e.Socket.transporte()
	defer tr.CloseIdleConnections()

	var daemon infoEngine
	if err := consultar(ctx, tr, "/info", nil, &daemon); err != nil {
		return Retrato{}, err
	}
	if daemon.ID != e.Daemon || daemon.DockerRootDir != e.Raiz || daemon.OSType != "linux" {
		return Retrato{}, errDaemon
	}

	cs, err := inspecionarPilha(ctx, tr, e)
	if err != nil {
		return Retrato{}, err
	}
	app := cs["app"]
	if !app.confereApp(e) {
		return Retrato{}, errApp
	}
	if !cs["db"].confereBanco(e) {
		return Retrato{}, errBanco
	}
	if q := e.Qualificacao; q != nil && !q.confere(app, cs["db"]) {
		return Retrato{}, errApp
	}

	redes, err := conferirRedes(ctx, tr, e, cs)
	if err != nil {
		return Retrato{}, err
	}
	candidata, err := conferirImagem(ctx, tr, e.ReferenciaCandidata, e.ImagemCandidataID, e.ReferenciaCandidata)
	if err != nil {
		return Retrato{}, err
	}
	if app.Image != candidata {
		if _, err := conferirImagem(ctx, tr, app.Image, app.Image, ""); err != nil {
			return Retrato{}, err
		}
	}
	if capturar != nil {
		if err := capturar(ctx, tr, app, cs["db"]); err != nil {
			return Retrato{}, err
		}
	}
	// Não publique a leitura se o nome do socket deixou de apontar para o pin.
	fd, err := e.Socket.abrir()
	if err != nil {
		return Retrato{}, err
	}
	_ = syscall.Close(fd)
	if ctx.Err() != nil {
		return Retrato{}, errHTTP
	}

	preservados := make(map[string]Instancia, len(cs)-1)
	for nome, c := range cs {
		if nome != "app" {
			preservados[nome] = c.instancia()
		}
	}
	return Retrato{Daemon: daemon.ID, Projeto: app.Config.Labels[rotuloProjeto], App: app.instancia(),
		RevisaoApp: app.revisao(), ImagemAppID: app.Image, ImagemCandidataID: candidata,
		Preservados: preservados, Redes: redes,
		IPApp: app.NetworkSettings.Networks[e.RedeBanco].ip(), IPBanco: cs["db"].NetworkSettings.Networks[e.RedeBanco].ip()}, nil
}

func (e Esperado) valido() bool {
	if e.Qualificacao != nil && !e.Qualificacao.valido() {
		return false
	}
	if !nomeValido.MatchString(e.Daemon) || !caminhoCanonico(e.Raiz) || !projetoValido.MatchString(e.Projeto) ||
		!revisaoValida.MatchString(e.RevisaoApp) || !imagemValida.MatchString(e.ImagemAppID) || !imagemValida.MatchString(e.ImagemCandidataID) ||
		len(e.ReferenciaCandidata) > 255 || !refValida.MatchString(e.ReferenciaCandidata) ||
		len(e.Servicos) < 2 || len(e.Servicos) > maxServicos || len(e.Redes) < 1 || len(e.Redes) > maxRedes ||
		!nomeValido.MatchString(e.VolumeBanco.Nome) || !caminhoCanonico(e.VolumeBanco.Origem) || !caminhoCanonico(e.VolumeBanco.Destino) ||
		!slices.Contains(e.Servicos["app"].Redes, e.RedeBanco) || !slices.Contains(e.Servicos["db"].Redes, e.RedeBanco) {
		return false
	}
	ids, usadas := map[string]bool{}, map[string]bool{}
	for nome, id := range e.Redes {
		if !nomeValido.MatchString(nome) || !idValido.MatchString(id) || ids[id] {
			return false
		}
		ids[id] = true
	}
	for nome, s := range e.Servicos {
		if !nomeValido.MatchString(nome) || len(s.Redes) == 0 || len(s.Redes) > len(e.Redes) {
			return false
		}
		if nome != "app" || s.ID != "" || s.Inicio != "" {
			if !idValido.MatchString(s.ID) || !inicioValido(s.Inicio) || ids[s.ID] {
				return false
			}
			ids[s.ID] = true
		}
		locais := map[string]bool{}
		for _, rede := range s.Redes {
			if e.Redes[rede] == "" || locais[rede] {
				return false
			}
			locais[rede], usadas[rede] = true, true
		}
	}
	return len(usadas) == len(e.Redes)
}

func caminhoCanonico(p string) bool {
	return len(p) > 1 && len(p) <= 4096 && filepath.IsAbs(p) && filepath.Clean(p) == p && !strings.ContainsAny(p, "\x00\n\r")
}

func inicioValido(inicio string) bool {
	t, err := time.Parse(time.RFC3339Nano, inicio)
	return err == nil && !t.IsZero()
}

func inspecionarPilha(ctx context.Context, tr *http.Transport, e Esperado) (map[string]container, error) {
	filtro, _ := json.Marshal(map[string][]string{"label": {rotuloProjeto + "=" + e.Projeto}})
	q := url.Values{"all": {"1"}, "filters": {string(filtro)}}
	var lista []resumoContainer
	if err := consultar(ctx, tr, "/containers/json", q, &lista); err != nil {
		return nil, err
	}
	if len(lista) != len(e.Servicos) {
		return nil, errPilha
	}
	vistos, servicos := map[string]bool{}, map[string]bool{}
	for _, r := range lista {
		s := r.Labels[rotuloServico]
		previsto, ok := e.Servicos[s]
		if !ok || servicos[s] || vistos[r.ID] || !idValido.MatchString(r.ID) || !imagemValida.MatchString(r.ImageID) ||
			r.State != "running" || !rotulosConferem(r.Labels, e.Projeto, s) || (previsto.ID != "" && previsto.ID != r.ID) {
			return nil, errPilha
		}
		vistos[r.ID], servicos[s] = true, true
	}
	cs := make(map[string]container, len(lista))
	for _, r := range lista {
		s := r.Labels[rotuloServico]
		var c container
		if err := consultar(ctx, tr, "/containers/"+r.ID+"/json", nil, &c); err != nil {
			return nil, err
		}
		if !c.confere(r, e, s) {
			return nil, errPilha
		}
		cs[s] = c
	}
	return cs, nil
}

func rotulosConferem(l map[string]string, projeto, servico string) bool {
	return l[rotuloProjeto] == projeto && l[rotuloServico] == servico && l[rotuloAvulso] == "False"
}

func conferirImagem(ctx context.Context, tr *http.Transport, chave, id, ref string) (string, error) {
	var img imagemEngine
	if err := consultar(ctx, tr, "/images/"+chave+"/json", nil, &img); err != nil {
		return "", err
	}
	if img.ID != id || (ref != "" && !slices.Contains(img.RepoDigests, ref)) || img.Config == nil || !semObjeto(img.Config.Volumes) {
		return "", errImagem
	}
	return img.ID, nil
}

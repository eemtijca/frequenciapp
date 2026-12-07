// Carrega a composição administrativa do backup agendado e seus pinos.
package lancador

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"io"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/catalogo"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

const (
	nomeComposicao       = "composicao-backup.json"
	nomePinosComposicao  = "pinos-composicao.json"
	limiteComposicao     = 64 << 10
	versaoComposicao     = 1
	minimoConjuntosLocal = 30
)

var (
	errComposicao = errors.New("composição administrativa do backup inválida")
	alvoSelecao   = regexp.MustCompile(`^[a-z0-9]{1,32}/[a-z0-9]{1,32}$`)
)

const limiteCredencialDropbox = 64 << 10

type composicaoBackup struct {
	Versao   int                `json:"versao"`
	Selecao  selecaoComposicao  `json:"selecao"`
	Corte    corteComposicao    `json:"corte"`
	Dropbox  dropboxComposicao  `json:"dropbox"`
	Catalogo catalogoComposicao `json:"catalogo"`
}

type selecaoComposicao struct {
	Diretorio         string `json:"diretorio"`
	Alvo              string `json:"alvo"`
	Contrato          uint64 `json:"contrato"`
	ChavePublica      string `json:"chavePublica"`
	TemporarioProva   string `json:"temporarioProva"`
	Helper            string `json:"helper"`
	Executor          string `json:"executor"`
	ChaveProva        string `json:"chaveProva"`
	ChavePrivadaProva string `json:"chavePrivadaProva"`
	ChaveCatalogo     string `json:"chaveCatalogo"`
	Setpriv           string `json:"setpriv"`
	SocketProva       string `json:"socketProva"`
	SocketJournal     string `json:"socketJournal"`
	Custodia          string `json:"custodia"`
	Guardiao          string `json:"guardiao"`
	UnidadeGuardiao   string `json:"unidadeGuardiao"`
	ChaveGuardiao     string `json:"chaveGuardiao"`
	UIDProva          uint32 `json:"uidProva"`
	GIDProva          uint32 `json:"gidProva"`
	UIDLancador       uint32 `json:"uidLancador"`
	GIDLancador       uint32 `json:"gidLancador"`
	UIDExecutor       uint32 `json:"uidExecutor"`
	GIDExecutor       uint32 `json:"gidExecutor"`
}

type corteComposicao struct {
	Socket       string `json:"socket"`
	ChavePublica string `json:"chavePublica"`
	UIDPar       uint32 `json:"uidPar"`
	GIDPar       uint32 `json:"gidPar"`
}

type dropboxComposicao struct {
	Conta         string `json:"conta"`
	Aplicativo    string `json:"aplicativo"`
	Namespace     string `json:"namespace"`
	PastaID       string `json:"pastaId"`
	Pasta         string `json:"pasta"`
	ArquivoToken  string `json:"arquivoToken"`
	Trava         string `json:"trava"`
	LimiteBytes   int64  `json:"limiteBytes"`
	PrazoPedidoMS int64  `json:"prazoPedidoMs"`
}

type catalogoComposicao struct {
	Diretorio       string `json:"diretorio"`
	MinimoConjuntos int    `json:"minimoConjuntos"`
	Socket          string `json:"socket"`
	UIDCustodiante  uint32 `json:"uidCustodiante"`
	GIDCustodiante  uint32 `json:"gidCustodiante"`
}

type pinosComposicao struct {
	Versao           int             `json:"versao"`
	ComposicaoSHA256 string          `json:"composicaoSha256"`
	Recursos         map[string]pino `json:"recursos"`
}

func (c composicaoBackup) chaveSelecao() (ed25519.PublicKey, bool) {
	return chaveBase64(c.Selecao.ChavePublica)
}

func (c composicaoBackup) chaveCorte() (ed25519.PublicKey, bool) {
	return chaveBase64(c.Corte.ChavePublica)
}

func chaveBase64(s string) (ed25519.PublicKey, bool) {
	b, err := base64.StdEncoding.DecodeString(s)
	return b, err == nil && len(b) == ed25519.PublicKeySize
}

func chaveValida(s string) bool {
	_, ok := chaveBase64(s)
	return ok
}

func (c composicaoBackup) chaveProva() (ed25519.PublicKey, bool) {
	return chaveBase64(c.Selecao.ChaveProva)
}

func (c composicaoBackup) chaveCatalogo() (ed25519.PublicKey, bool) {
	return chaveBase64(c.Selecao.ChaveCatalogo)
}

func (c composicaoBackup) dropboxAdocao() espelho.AdocaoDropbox {
	return espelho.AdocaoDropbox{
		Conta: c.Dropbox.Conta, Aplicativo: c.Dropbox.Aplicativo, Namespace: c.Dropbox.Namespace,
		PastaID: c.Dropbox.PastaID, Pasta: c.Dropbox.Pasta, ArquivoToken: c.Dropbox.ArquivoToken,
		Trava: c.Dropbox.Trava, LimiteBytes: c.Dropbox.LimiteBytes,
		PrazoPedido: timeDurationMillis(c.Dropbox.PrazoPedidoMS),
	}
}

func (c composicaoBackup) valido(raiz string) bool {
	_, chaveSelecao := c.chaveSelecao()
	_, chaveCorte := c.chaveCorte()
	if c.Versao != versaoComposicao || !chaveSelecao || !chaveCorte || !alvoSelecao.MatchString(c.Selecao.Alvo) ||
		c.Selecao.Contrato == 0 || c.Selecao.UIDProva == 0 || c.Selecao.GIDProva == 0 ||
		c.Selecao.UIDExecutor == 0 || c.Selecao.GIDExecutor == 0 ||
		c.Corte.UIDPar == 0 || c.Corte.GIDPar == 0 || !caminhoValido(c.Selecao.Diretorio) ||
		!caminhoValido(c.Selecao.TemporarioProva) || !caminhoValido(c.Selecao.Helper) ||
		!caminhoValido(c.Selecao.Executor) || !caminhoValido(c.Selecao.Setpriv) ||
		!caminhoValido(c.Selecao.ChavePrivadaProva) || !chaveValida(c.Selecao.ChaveProva) ||
		!chaveValida(c.Selecao.ChaveCatalogo) ||
		!caminhoValido(c.Selecao.SocketProva) || !caminhoValido(c.Selecao.SocketJournal) ||
		!caminhoValido(c.Selecao.Custodia) || !caminhoValido(c.Selecao.Guardiao) ||
		!strings.HasSuffix(c.Selecao.UnidadeGuardiao, ".service") || strings.ContainsAny(c.Selecao.UnidadeGuardiao, "/\x00") ||
		!chaveValida(c.Selecao.ChaveGuardiao) ||
		!caminhoValido(c.Corte.Socket) || !caminhoValido(c.Dropbox.ArquivoToken) || !caminhoValido(c.Dropbox.Trava) ||
		!caminhoValido(c.Catalogo.Diretorio) || !caminhoValido(c.Catalogo.Socket) ||
		c.Catalogo.UIDCustodiante == 0 || c.Catalogo.GIDCustodiante == 0 ||
		c.Dropbox.LimiteBytes < 1 || c.Dropbox.PrazoPedidoMS < 50 ||
		c.Dropbox.PrazoPedidoMS > 300000 || c.Catalogo.MinimoConjuntos < minimoConjuntosLocal {
		return false
	}
	// A raiz administrativa, os diretórios operacionais e os arquivos não
	// podem se sobrepor.
	caminhos := []string{c.Selecao.Diretorio, c.Selecao.TemporarioProva, c.Selecao.Helper, c.Corte.Socket,
		c.Dropbox.ArquivoToken, c.Dropbox.Trava, c.Catalogo.Diretorio, c.Catalogo.Socket,
		c.Selecao.SocketProva, c.Selecao.SocketJournal, c.Selecao.Executor, c.Selecao.Setpriv, c.Selecao.ChavePrivadaProva,
		c.Selecao.Custodia, c.Selecao.Guardiao}
	for i, caminho := range caminhos {
		if sobreposto(caminho, raiz) {
			return false
		}
		for _, outro := range caminhos[:i] {
			if sobreposto(caminho, outro) {
				return false
			}
		}
	}
	return true
}

func (c composicaoBackup) recursos() map[string]recurso {
	return map[string]recurso{
		"selecao":           {caminho: c.Selecao.Diretorio, tipo: diretorioPrivado},
		"selecaoTrava":      {caminho: filepath.Join(c.Selecao.Diretorio, "trava"), tipo: arquivoPrivado},
		"temporarioProva":   {caminho: c.Selecao.TemporarioProva, tipo: diretorioProva, uid: c.Selecao.UIDProva, uidProprio: true},
		"helper":            {caminho: c.Selecao.Helper, tipo: executavelProva},
		"executor":          {caminho: c.Selecao.Executor, tipo: executavelProva},
		"setpriv":           {caminho: c.Selecao.Setpriv, tipo: executavel},
		"diretorioProva":    {caminho: filepath.Dir(c.Selecao.SocketProva), tipo: diretorioServico},
		"diretorioJournal":  {caminho: filepath.Dir(c.Selecao.SocketJournal), tipo: diretorioServico},
		"custodia":          {caminho: c.Selecao.Custodia, tipo: diretorioServico},
		"diretorioGuardiao": {caminho: filepath.Dir(c.Selecao.Guardiao), tipo: diretorioServico},
		"socketCorte":       {caminho: c.Corte.Socket, tipo: socketPrivado, uid: c.Corte.UIDPar, uidProprio: true},
		"tokenDropbox":      {caminho: c.Dropbox.ArquivoToken, tipo: arquivoPrivadoComHash},
		"travaDropbox":      {caminho: c.Dropbox.Trava, tipo: arquivoPrivado},
		"catalogo":          {caminho: c.Catalogo.Diretorio, tipo: diretorioCustodia, uid: c.Catalogo.UIDCustodiante, uidProprio: true},
		"diretorioCatalogo": {caminho: filepath.Dir(c.Catalogo.Socket), tipo: diretorioServico, uid: c.Catalogo.UIDCustodiante, uidProprio: true},
	}
}

func (p pinosComposicao) validos(recursos map[string]recurso) bool {
	if p.Versao != versaoComposicao || len(p.Recursos) != len(recursos) || !hexSHA256.MatchString(p.ComposicaoSHA256) {
		return false
	}
	vistos := make(map[[2]uint64]bool, len(recursos))
	for nome, r := range recursos {
		pin := p.Recursos[nome]
		id := [2]uint64{pin.Dispositivo, pin.Inode}
		if pin.Inode == 0 || vistos[id] {
			return false
		}
		switch r.tipo {
		case executavel, executavelProva, arquivoPrivadoComHash:
			if !hexSHA256.MatchString(pin.SHA256) {
				return false
			}
		case diretorioPrivado, diretorioCustodia, diretorioProva, diretorioServico, arquivoPrivado, arquivoTrava, socketPrivado:
			if pin.SHA256 != "" {
				return false
			}
		default:
			return false
		}
		vistos[id] = true
	}
	return true
}

func (f fonte) carregarComposicao() (configuracao, composicaoBackup, pinosComposicao, error) {
	c, err := f.carregarCompartilhado()
	if err != nil {
		return configuracao{}, composicaoBackup{}, pinosComposicao{}, err
	}
	raiz, st, err := abrirProtegido(f.raiz, f.uid, diretorioPrivado)
	if err != nil || identidade(st) != c.identidades[0] {
		return configuracao{}, composicaoBackup{}, pinosComposicao{}, errComposicao
	}
	defer raiz.Close()
	cb, cp, err := lerAdministrativo(raiz, nomeComposicao, f.uid)
	if err != nil {
		return configuracao{}, composicaoBackup{}, pinosComposicao{}, err
	}
	pb, pp, err := lerAdministrativo(raiz, nomePinosComposicao, f.uid)
	if err != nil {
		return configuracao{}, composicaoBackup{}, pinosComposicao{}, err
	}
	var comp composicaoBackup
	var pinos pinosComposicao
	if !decodificarCanonico(cb, &comp) || !decodificarCanonico(pb, &pinos) || pinos.ComposicaoSHA256 != cp.SHA256 ||
		!comp.valido(f.raiz) || !pinos.validos(comp.recursos()) {
		return configuracao{}, composicaoBackup{}, pinosComposicao{}, errComposicao
	}
	for nome, r := range comp.recursos() {
		observado, err := observarRecurso(r, f.uid)
		if err != nil || observado != pinos.Recursos[nome] {
			return configuracao{}, composicaoBackup{}, pinosComposicao{}, errComposicao
		}
	}
	c.identidadesComposicao = [2]pino{cp, pp}
	c.composicao = comp
	c.pinosComposicao = pinos
	return c, comp, pinos, nil
}

func timeDurationMillis(ms int64) time.Duration { return time.Duration(ms) * time.Millisecond }

// ExecutarBackupAgendado é a entrada candidata. A assinatura da CLI é fixa:
// qualquer outro pedido é recusado antes de abrir a composição.
func ExecutarBackupAgendado(ctx context.Context, args []string, saida io.Writer) int {
	if len(args) != 2 || args[0] != "backup" || args[1] != "agendado" || !escritaCatalogoHabilitada {
		return responder(saida, resposta{Resultado: "operacao_recusada"}, 3)
	}
	f := fonte{raizAdministrativa, 0}
	c, comp, pinos, err := f.carregarComposicao()
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	chaveSelecao, ok := comp.chaveSelecao()
	if !ok {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	chaveCorte, ok := comp.chaveCorte()
	if !ok {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	credencial, err := lerCredencialDropbox(comp.Dropbox.ArquivoToken, pinos.Recursos["tokenDropbox"], f.uid)
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	dropbox, err := espelho.AbrirDropboxComCredencial(comp.dropboxAdocao(), credencial)
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	verificador, err := adocao.AbrirVerificadorBackup(comp.Corte.Socket, chaveCorte, comp.Corte.UIDPar, comp.Corte.GIDPar)
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	probador := comp.probadorRemoto()
	selecao, err := geracoes.Abrir(comp.Selecao.Diretorio, geracoes.Politica{
		Alvo: comp.Selecao.Alvo, Contrato: comp.Selecao.Contrato, Chave: chaveSelecao,
	}, probador)
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	defer selecao.Fechar()
	publica, ok := comp.chaveCatalogo()
	if !ok {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	cliente, err := catalogo.AbrirCliente(comp.Catalogo.Socket, comp.Catalogo.UIDCustodiante, comp.Catalogo.GIDCustodiante, catalogo.Pino{Dispositivo: c.pinos.Recursos["trava"].Dispositivo, Inode: c.pinos.Recursos["trava"].Inode}, c.adocao().Dropbox.Destino(), publica)
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	defer cliente.Close()
	c.travaExterna, c.custodiante = cliente, cliente
	chaveJournal, ok := comp.chaveProva()
	if !ok {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	escritorJournal, err := execucao.AbrirEscritorJournal(comp.Selecao.SocketJournal, chaveJournal, comp.Selecao.UIDExecutor, comp.Selecao.GIDExecutor)
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	defer escritorJournal.Close()
	c.escritorJournal = escritorJournal
	prova := &autoridade{selecao: selecao, backupAgendado: verificador, dropbox: dropbox, custodiante: cliente}
	return executarConfig(ctx, args, saida, f, prova, &c)
}

func lerCredencialDropbox(caminho string, esperado pino, uid uint32) ([]byte, error) {
	f, st, err := abrirProtegido(caminho, uid, arquivoPrivado)
	if err != nil {
		return nil, errComposicao
	}
	defer f.Close()
	if st.Dev != esperado.Dispositivo || st.Ino != esperado.Inode || st.Size < 1 || st.Size > limiteCredencialDropbox {
		return nil, errComposicao
	}
	b, err := io.ReadAll(io.LimitReader(f, limiteCredencialDropbox+1))
	if err != nil || int64(len(b)) != st.Size || !inalterado(f, st) || hashBytes(b) != esperado.SHA256 {
		return nil, errComposicao
	}
	return b, nil
}

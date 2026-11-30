// Coordena o diagnóstico administrativo do armazenamento plano sob o flock comum.
package retencao

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"path/filepath"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

// OrigemLegada vem do chamador protegido, nunca da CLI, do ambiente ou dos recibos.
// Dados contém o journal e os pins do controlador; Estado pode estar fora de Dados.
// JournalGo deve existir mesmo vazio. Trava é a identidade cadastrada na
// adoção para os dois escritores, nunca conferida por descoberta neste caminho.
type OrigemLegada struct {
	Travas, Estado, Dados, Banco, JournalGo, AncoraGo string
	Trava                                             execucao.IdentidadeArquivo
}

// ProvaLegada vincula a fonte exclusivamente plana, o escopo e a ausência de
// pendências ao inventário independente dos recibos, pins, ponteiro e journal
// legado já validado pela autoridade. Mapas não nulos denotam inventários completos.
// Journal e JournalGo associam UUID a nomes e hashes de todos os arquivos da
// operação. A âncora Go é verificada separadamente pelo digest de OrigemLegada.
// Pins associa UUID ao hash de pin.json; Recibos associa nome completo ao hash.
type ProvaLegada struct {
	Escopo         Escopo
	SomenteLegado  bool
	SemPendencias  bool
	PonteiroSHA256 string
	Recibos, Pins  map[string]string
	Journal        map[string]map[string]string
	JournalGo      map[string]map[string]string
}

// ConferirFonteLegada é uma consulta confiável e síncrona, sem mutação. Deve
// vincular a prova às raízes e ao escopo pedidos, certificar a procedência e
// verificar continuidade, inclusive de registros históricos de aprovação e
// aborto. Deve cooperar com o cancelamento. Os hashes não podem ser derivados
// da mesma leitura sob avaliação.
type ConferirFonteLegada func(context.Context, OrigemLegada, Escopo) (ProvaLegada, error)

// PlanejarLegadoLocal coleta e confere o retrato sob a trava real, sem abrir
// um motor de escrita. Avalia a idade ao fim da leitura usando o relógio local
// (ignora Politica.Agora). O plano não é uma autorização e pode envelhecer
// assim que a trava for solta. Não incorpora um provedor para instalações reais.
func PlanejarLegadoLocal(ctx context.Context, origem OrigemLegada, politica Politica, fonte ConferirFonteLegada) (Plano, error) {
	if ctx == nil || fonte == nil || politica.Copia != Local || !origem.valida() || politica.Minimo == nil || politica.Dias == nil {
		return Plano{}, ErrRetratoLegado
	}
	minimo, dias := *politica.Minimo, *politica.Dias
	politica.Minimo, politica.Dias = &minimo, &dias
	politica.Agora = time.Now().UTC()
	if err := validarPolitica(politica); err != nil {
		return Plano{}, err
	}
	ctx, cancelar := context.WithTimeout(ctx, politica.ValidadeObservacao)
	defer cancelar()
	var plano Plano
	err := execucao.ComTravaLeitura(ctx, origem.Travas, politica.Escopo.Alvo, origem.Trava, func() error {
		var err error
		plano, err = coletarLegado(ctx, origem, politica, fonte, &fotoLegada{})
		if expirou := ctx.Err(); expirou != nil {
			return expirou
		}
		return err
	})
	if err != nil {
		return Plano{}, err
	}
	return plano, nil
}

func (o OrigemLegada) valida() bool {
	for _, raiz := range []string{o.Travas, o.Estado, o.Dados, o.Banco, o.JournalGo} {
		if !filepath.IsAbs(raiz) || raiz == "/" || filepath.Clean(raiz) != raiz {
			return false
		}
	}
	return o.AncoraGo == "" || padraoHash.MatchString(o.AncoraGo)
}

func coletarLegado(ctx context.Context, origem OrigemLegada, p Politica, fonte ConferirFonteLegada, foto *fotoLegada) (Plano, error) {
	em := time.Now().UTC()
	*foto = fotoLegada{ctx: ctx, ids: make(map[[2]uint64]bool)}
	caminhos := []string{origem.Estado, origem.Banco, filepath.Join(origem.Dados, "pins"), filepath.Join(origem.Dados, "journal"), origem.JournalGo}
	pastas := make([]*pastaLegada, 0, len(caminhos))
	for _, caminho := range caminhos {
		d, err := foto.abrir(caminho, nil)
		if err != nil {
			return Plano{}, err
		}
		defer d.fechar()
		pastas = append(pastas, d)
	}
	estado, banco, pins, legado, goJournal := pastas[0], pastas[1], pastas[2], pastas[3], pastas[4]
	prova, err := fonte(ctx, origem, p.Escopo)
	if err != nil || !prova.valida(p.Escopo) {
		return Plano{}, ErrRetratoLegado
	}
	// Guarde uma cópia por valor, inclusive se a fonte reutilizar seus mapas.
	provaInicial, err := json.Marshal(prova)
	if err != nil {
		return Plano{}, ErrRetratoLegado
	}
	if err := conferirPendenciasLegadas(ctx, estado); err != nil {
		return Plano{}, err
	}
	acoes, err := foto.journalLegado(legado, prova)
	if err != nil {
		return Plano{}, err
	}
	if err := foto.journalGo(goJournal, origem, p.Escopo.Alvo, prova.JournalGo); err != nil {
		return Plano{}, err
	}
	registros, err := foto.catalogo(estado, prova.Recibos)
	if err != nil {
		return Plano{}, err
	}
	_, vigente, err := lerPonteiro(ctx, estado, "ultimo-backup.json", prova.PonteiroSHA256, registros, p.Escopo)
	if err != nil {
		return Plano{}, err
	}
	protegidos, err := foto.pinsLegados(pins, prova, registros, acoes)
	if err != nil {
		return Plano{}, err
	}
	o, err := observarBancoLegado(ctx, banco, p.Escopo, em, registros)
	if err != nil {
		return Plano{}, err
	}
	atual, err := fonte(ctx, origem, p.Escopo)
	if err != nil || !atual.valida(p.Escopo) {
		return Plano{}, ErrRetratoLegado
	}
	releitura, err := json.Marshal(atual)
	if err != nil || !bytes.Equal(provaInicial, releitura) {
		return Plano{}, ErrRetratoLegado
	}
	foto.prova = provaInicial
	if err := foto.conferir(); err != nil {
		return Plano{}, err
	}
	p.Agora = time.Now().UTC()
	return planejarRegistrosLegados(p, registros, o, EstadoLegado{Escopo: p.Escopo, SemPendencias: true, Vigente: vigente, Pins: protegidos})
}

func (p ProvaLegada) valida(escopo Escopo) bool {
	if !p.SomenteLegado || !p.SemPendencias || p.Escopo != escopo || !padraoHash.MatchString(p.PonteiroSHA256) ||
		p.Recibos == nil || p.Pins == nil || p.Journal == nil || p.JournalGo == nil ||
		len(p.Recibos)+len(p.Pins)+len(p.Journal)+len(p.JournalGo) > limiteEntradasLegado {
		return false
	}
	total := 0
	for _, journal := range []map[string]map[string]string{p.Journal, p.JournalGo} {
		for id, arquivos := range journal {
			total += len(arquivos)
			if !padraoOperacao.MatchString(id) || total > limiteEntradasLegado || !hashesValidosLegado(arquivos) {
				return false
			}
		}
	}
	return hashesValidosLegado(p.Recibos) && hashesValidosLegado(p.Pins)
}

func hashesValidosLegado(arquivos map[string]string) bool {
	for nome, sha := range arquivos {
		if len(nome) > 255 || nome == "." || nome == ".." || !textoValido(nome) || strings.ContainsAny(nome, `/\`) || !padraoHash.MatchString(sha) {
			return false
		}
	}
	return true
}

func (f *fotoLegada) catalogo(estado *pastaLegada, esperados map[string]string) (map[string]registro, error) {
	d, err := f.abrir("recibos", estado)
	if err != nil {
		return nil, err
	}
	defer d.fechar()
	if len(d.entradas) != len(esperados) {
		return nil, ErrRetratoLegado
	}
	registros := make(map[string]registro, len(esperados))
	var total int64
	for nome, info := range d.entradas {
		sha := esperados[nome]
		total += info.Size()
		if sha == "" || total > limiteCatalogoLegado {
			return nil, ErrRetratoLegado
		}
		var dados bytes.Buffer
		lido, err := d.ler(f.ctx, nome, &dados, limiteMetadadoLegado)
		if err != nil || lido != sha {
			return nil, ErrRetratoLegado
		}
		r := Recibo{Nome: nome, SHA256: sha, Bytes: dados.Bytes()}
		reg, err := lerReciboNoFormato(r, true)
		if err != nil {
			return nil, err
		}
		if _, repetido := registros[reg.Base]; repetido {
			return nil, ErrRetratoLegado
		}
		registros[reg.Base] = reg
	}
	return registros, nil
}

func observarBancoLegado(ctx context.Context, banco *pastaLegada, escopo Escopo, em time.Time, registros map[string]registro) (Observacao, error) {
	observar := make(map[string]bool)
	for reg := range maps.Values(registros) {
		if err := ctx.Err(); err != nil {
			return Observacao{}, err
		}
		if reg.escopo != escopo {
			continue
		}
		for _, a := range reg.Membros {
			observar[a.Nome] = true
		}
	}
	o := Observacao{Escopo: escopo, Copia: Local, Em: em}
	for nome, info := range banco.entradas {
		if err := ctx.Err(); err != nil {
			return Observacao{}, err
		}
		m := MembroObservado{Nome: nome}
		if strings.HasPrefix(nome, "frequenciapp-") && strings.HasSuffix(nome, ".tmp") {
			return Observacao{}, ErrRetratoLegado
		}
		if observar[nome] && info.Mode().IsRegular() {
			sha, err := banco.ler(ctx, nome, nil, limiteCifraLegada)
			if err != nil {
				return Observacao{}, err
			}
			m.Regular, m.SHA256 = true, sha
		}
		o.Membros = append(o.Membros, m)
	}
	o.Completa = true
	return o, nil
}

func conferirPendenciasLegadas(ctx context.Context, estado *pastaLegada) error {
	for _, nome := range []string{"atualizacao-manual-pendente.json", "atualizacao-em-andamento.json", "ultimo-backup.json.tmp"} {
		if estado.entradas[nome] != nil {
			return execucao.ErrPendente
		}
	}
	if estado.entradas["falha.json"] != nil {
		obj, _, err := objetoLegado(ctx, estado, "falha.json")
		if err != nil || obj["migracoesPossivelmenteAplicadas"] != false || !campoTextoLegado(obj, "ref") || !campoTextoLegado(obj, "commit") {
			return execucao.ErrIncerta
		}
	}
	return nil
}

func campoTextoLegado(m map[string]any, chave string) bool {
	s, _ := m[chave].(string)
	return textoValido(s)
}

func (f *fotoLegada) journalGo(raiz *pastaLegada, origem OrigemLegada, alvo string, esperado map[string]map[string]string) error {
	total := len(raiz.entradas)
	if raiz.entradas["ancora-qualificacao"] != nil {
		total--
	}
	if total != len(esperado) {
		return execucao.ErrJournal
	}
	for nome := range raiz.entradas {
		if nome == "ancora-qualificacao" {
			if _, err := raiz.ler(f.ctx, nome, nil, limiteMetadadoLegado); err != nil {
				return err
			}
			continue
		}
		if esperado[nome] == nil {
			return execucao.ErrJournal
		}
		d, err := f.abrir(nome, raiz)
		if err != nil {
			return err
		}
		err = f.conferirArquivosJournalGo(d, esperado[nome])
		d.fechar()
		if err != nil {
			return err
		}
	}
	r, err := execucao.InspecionarRetratoContexto(f.ctx, origem.JournalGo, alvo, origem.AncoraGo)
	if err != nil {
		return err
	}
	if r.Pendente != "" {
		return errors.Join(execucao.ErrIncerta, execucao.ErrPendente)
	}
	return nil
}

func (f *fotoLegada) conferirArquivosJournalGo(d *pastaLegada, esperado map[string]string) error {
	if len(d.entradas) != len(esperado) {
		return execucao.ErrJournal
	}
	for nome := range d.entradas {
		info := d.entradas[nome]
		if !info.Mode().IsRegular() || (nome != "intencao.json" && nome != "desfecho.json") {
			return execucao.ErrJournal
		}
		if sha, err := d.ler(f.ctx, nome, nil, 4096); err != nil || sha != esperado[nome] {
			return execucao.ErrJournal
		}
	}
	return nil
}

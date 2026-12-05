// Decide o expurgo descartável a partir da adoção, do registro protegido e do disco observado.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
)

type pedidoExpurgo struct {
	Origem    retencao.OrigemLegada
	Escopo    retencao.Escopo
	Confirmar *retencao.ConsultaExpurgoLegado `json:",omitempty"`
}
type respostaExpurgo struct {
	Prova   *retencao.ProvaLegada              `json:",omitempty"`
	Decisao *retencao.ConfirmacaoExpurgoLegado `json:",omitempty"`
}
type inodePlano struct{ Dev, Inode, Montagem uint64 }
type registroExpurgo struct {
	Origem   retencao.OrigemLegada
	Prova    retencao.ProvaLegada
	Raiz     inodePlano
	Conjunto retencao.Conjunto
	Inodes   []inodePlano
}
type guardiaoExpurgo struct {
	registroExpurgo
	adocao, prova, plano, alvo [sha256.Size]byte
	etapas                     []execucao.FronteiraRetencao
	proxima                    int
	tentativa                  execucao.Tentativa
}

func (a *autoridade) administrarExpurgo(acao string, r resposta) resposta {
	if _, err := identidadeDe("/registro-expurgo", os.ModeDir|0700); err != nil {
		return r
	}
	if acao == "registrar-expurgo" {
		if a.expurgo != nil {
			return r
		}
		g, err := a.registrarExpurgo()
		if err != nil {
			fmt.Fprintln(os.Stderr, "registro do expurgo recusado:", err)
			return r
		}
		a.expurgo = g
		r.Estado = "registrado"
		return r
	}
	s := a.s
	switch acao {
	case "suspender-manutencao":
		s.ManutencaoSuspensa = true
	case "suspender-expurgo":
		s.ExpurgoSuspenso = true
	default:
		return r
	}
	a.salvar(s)
	r.Estado = "suspenso"
	return r
}

func (a *autoridade) registrarExpurgo() (*guardiaoExpurgo, error) {
	g := &guardiaoExpurgo{}
	const arquivo = "/registro-expurgo/adocao.json"
	b, err := os.ReadFile(arquivo)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &g.registroExpurgo); err != nil {
		return nil, err
	}
	o := g.Origem
	esperada := retencao.OrigemLegada{Travas: trava, Estado: "/referencias", Dados: "/dados", Banco: "/banco",
		JournalGo: journal, AncoraGo: a.Ancora, Trava: execucao.IdentidadeArquivo{Dev: a.s.Trava.Dispositivo, Ino: a.s.Trava.Inode}}
	if err := exigirSomenteLeitura(filepath.Join(journal, "ancora-qualificacao"), filepath.Join(esperada.Banco, "alheio.txt"), arquivo); err != nil {
		return nil, err
	}
	id, err := identidadeDe(esperada.Banco, os.ModeDir|0700)
	if err != nil || o != esperada || g.Prova.Escopo.Alvo != a.Alvo || !g.Prova.SemPendencias || !g.Prova.SomenteLegado ||
		g.Raiz.Dev != id.Dispositivo || g.Raiz.Inode != id.Inode || g.Raiz.Montagem == 0 || len(g.Conjunto.Membros) != 5 || len(g.Inodes) != 5 {
		return nil, fmt.Errorf("instalação ou conjunto não cadastrado")
	}
	for i, membro := range g.Conjunto.Membros {
		id, err := identidadeDe(filepath.Join(o.Banco, membro.Nome), 0600)
		if err != nil || g.Inodes[i] != (inodePlano{id.Dispositivo, id.Inode, g.Raiz.Montagem}) || !g.membro(o.Banco, i) {
			return nil, fmt.Errorf("membro de referência não confere")
		}
	}
	if _, err := hex.Decode(g.alvo[:], []byte(a.Alvo)); err != nil {
		return nil, err
	}
	g.adocao, err = retencao.DigestAdocaoExpurgoLegado(o, g.Prova.Escopo)
	if err != nil {
		return nil, err
	}
	b, err = json.Marshal(g.Prova)
	if err != nil {
		return nil, err
	}
	g.prova = sha256.Sum256(b)
	// Codifica a receita cadastrada pelo provisionador, sem chamar o planejador nem receber o plano do executor.
	b, err = json.Marshal(struct {
		Versao      int
		Tipo        string
		Escopo      retencao.Escopo
		Raiz        inodePlano
		Conjunto    retencao.Conjunto
		Inodes      []inodePlano
		ProvaSHA256 string
	}{1, "legado-plano", g.Prova.Escopo, g.Raiz, g.Conjunto, g.Inodes, hex.EncodeToString(g.prova[:])})
	if err != nil {
		return nil, err
	}
	g.plano = sha256.Sum256(b)
	g.etapas = []execucao.FronteiraRetencao{{Etapa: execucao.GravarIntencaoRetencao}, {Etapa: execucao.CriarQuarentenaRetencao}}
	for _, etapa := range []execucao.EtapaRetencao{execucao.MoverMembroRetencao, execucao.ExcluirMembroRetencao} {
		for i := range g.Conjunto.Membros {
			g.etapas = append(g.etapas, execucao.FronteiraRetencao{Etapa: etapa, Membro: uint8(i + 1)})
		}
	}
	g.etapas = append(g.etapas, execucao.FronteiraRetencao{Etapa: execucao.RemoverQuarentenaRetencao}, execucao.FronteiraRetencao{Etapa: execucao.GravarDesfechoRetencao})
	return g, nil
}

// Chamado com o mesmo mutex que revoga escritores e capacidades no broker.
func (a *autoridade) decidirExpurgo(p *pedidoExpurgo, r resposta, provar func() bool) resposta {
	recusar := func(motivo string) resposta {
		r.Motivo = motivo
		fmt.Fprintln(os.Stderr, "expurgo recusado:", motivo)
		return r
	}
	g := a.expurgo
	if !a.corteAutorizado() || a.s.ExpurgoSuspenso {
		return recusar("vigencia_conjunta")
	}
	if g == nil {
		return recusar("registro_indisponivel")
	}
	if p.Origem != g.Origem || p.Escopo != g.Prova.Escopo {
		return recusar("adocao_ou_escopo")
	}
	j, captura, err := a.lerJournal()
	if err != nil {
		return recusar("journal_ilegivel")
	}
	atual := captura.piso()
	var t execucao.Tentativa
	if j.Pendente != "" {
		nome := j.Pendente + "/intencao.json"
		b := captura[nome]
		var i struct {
			Alvo, Operacao string
			Pedido         execucao.Pedido
		}
		if json.Unmarshal(b, &i) != nil || i.Alvo != a.Alvo || i.Operacao != j.Pendente ||
			i.Pedido != (execucao.Pedido{Acao: execucao.Reter, PlanoSHA256: hex.EncodeToString(g.plano[:])}) {
			return recusar("intencao_observada")
		}
		t = execucao.Tentativa{Operacao: i.Operacao, Alvo: i.Alvo, Pedido: i.Pedido, IntencaoSHA256: atual[nome]}
		delete(atual, nome)
	}
	if !maps.Equal(a.s.Piso, atual) || !g.referenciasVigentes(atual) {
		return recusar("inventario_ou_piso")
	}
	c := p.Confirmar
	if c == nil {
		if t != (execucao.Tentativa{}) || g.proxima != 0 {
			return recusar("coleta_fora_da_preparacao")
		}
		if !provar() {
			return recusar("posse_trava")
		}
		return resposta{Estado: "observado", Expurgo: &respostaExpurgo{Prova: &g.Prova}}
	}
	if c.Origem != g.Origem || c.Escopo != g.Prova.Escopo || c.PlanoSHA256 != g.plano {
		return recusar("plano_ou_escopo")
	}
	if g.proxima >= len(g.etapas) || c.Fronteira != g.etapas[g.proxima] {
		return recusar("etapa_ou_membro")
	}
	f := g.etapas[g.proxima]
	if c.Tentativa != t || (f.Etapa == execucao.GravarIntencaoRetencao) != (t == (execucao.Tentativa{})) ||
		(g.tentativa != (execucao.Tentativa{}) && g.tentativa != t) {
		return recusar("vinculo_intencao")
	}
	if !g.conferirEfeitos(f, t.Operacao) {
		return recusar("efeito_anterior")
	}
	var intencao [sha256.Size]byte
	if t.IntencaoSHA256 != "" {
		if _, err := hex.Decode(intencao[:], []byte(t.IntencaoSHA256)); err != nil {
			return recusar("digest_intencao")
		}
	}
	if !provar() {
		return recusar("posse_trava")
	}
	if t.IntencaoSHA256 != "" {
		g.tentativa = t
	}
	g.proxima++
	fmt.Fprintf(os.Stderr, "expurgo confirmado: etapa=%d membro=%d\n", f.Etapa, f.Membro)
	d := &retencao.ConfirmacaoExpurgoLegado{Alvo: g.alvo, AdocaoSHA256: g.adocao, ProvaSHA256: g.prova, PlanoSHA256: g.plano,
		IntencaoSHA256: intencao, Fronteira: f, Manutencao: true, ExpurgoSemOutrosEscritores: true}
	return resposta{Estado: "confirmado", Expurgo: &respostaExpurgo{Decisao: d}}
}

func exigirSomenteLeitura(caminhos ...string) error {
	for _, nome := range caminhos {
		f, err := os.OpenFile(nome, os.O_WRONLY, 0)
		if f != nil {
			_ = f.Close()
		}
		if !errors.Is(err, syscall.EROFS) {
			return fmt.Errorf("montagem de %s não comprovada como somente leitura: %v", filepath.Base(nome), err)
		}
	}
	return nil
}

func lerPrivado(caminho string, validar func(*os.File, os.FileInfo) bool) ([]byte, error) {
	raiz, err := execucao.AbrirRaizLeitura(filepath.Dir(caminho))
	if err != nil {
		return nil, err
	}
	defer raiz.Close()
	f, info, err := execucao.AbrirArquivoLeitura(raiz, filepath.Base(caminho), validar)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	const limite = 1 << 20
	if info.Size() > limite {
		return nil, os.ErrInvalid
	}
	b, err := io.ReadAll(io.LimitReader(f, limite+1))
	atual, er := f.Stat()
	if err != nil || er != nil || int64(len(b)) != info.Size() || atual.Size() != info.Size() ||
		atual.Sys().(*syscall.Stat_t).Ctim != info.Sys().(*syscall.Stat_t).Ctim {
		return nil, os.ErrInvalid
	}
	return b, nil
}

func mesmoDigest(caminho, esperado string) bool {
	b, err := lerPrivado(caminho, nil)
	return err == nil && hash(b) == esperado
}

func nomesExatos[T any](caminho string, esperado map[string]T) bool {
	raiz, err := execucao.AbrirRaizLeitura(caminho)
	if err != nil {
		return false
	}
	defer raiz.Close()
	f, err := raiz.Open(".")
	if err != nil {
		return false
	}
	defer f.Close()
	nomes, err := f.Readdirnames(len(esperado) + 1)
	if err != nil && !errors.Is(err, io.EOF) || len(nomes) != len(esperado) {
		return false
	}
	vistos := make(map[string]bool, len(nomes))
	for _, n := range nomes {
		if _, ok := esperado[n]; !ok || vistos[n] {
			return false
		}
		vistos[n] = true
	}
	return true
}

func (g *guardiaoExpurgo) referenciasVigentes(historico map[string]string) bool {
	o, p := g.Origem, g.Prova
	if !mesmoDigest(filepath.Join(o.Estado, "ultimo-backup.json"), p.PonteiroSHA256) {
		return false
	}
	for _, nome := range []string{"atualizacao-manual-pendente.json", "atualizacao-em-andamento.json", "ultimo-backup.json.tmp", "falha.json"} {
		if _, err := os.Lstat(filepath.Join(o.Estado, nome)); !os.IsNotExist(err) {
			return false
		}
	}
	esperado := map[string]string{"ancora-qualificacao": o.AncoraGo}
	for id, arquivos := range p.JournalGo {
		for nome, sha := range arquivos {
			esperado[id+"/"+nome] = sha
		}
	}
	if !maps.Equal(historico, esperado) {
		return false
	}
	if !nomesExatos(filepath.Join(o.Estado, "recibos"), p.Recibos) ||
		!nomesExatos(filepath.Join(o.Dados, "pins"), p.Pins) || !nomesExatos(filepath.Join(o.Dados, "journal"), p.Journal) {
		return false
	}
	for nome, sha := range p.Recibos {
		if !mesmoDigest(filepath.Join(o.Estado, "recibos", nome), sha) {
			return false
		}
	}
	for id, sha := range p.Pins {
		pasta := filepath.Join(o.Dados, "pins", id)
		b, err := lerPrivado(filepath.Join(pasta, "pin.json"), nil)
		var pin struct {
			Arquivos []struct{ Nome, SHA256 string }
		}
		if err != nil || hash(b) != sha || json.Unmarshal(b, &pin) != nil {
			return false
		}
		nomes := map[string]bool{"pin.json": true}
		for _, membro := range pin.Arquivos {
			if nomes[membro.Nome] || !filepath.IsLocal(membro.Nome) || filepath.Base(membro.Nome) != membro.Nome ||
				!mesmoDigest(filepath.Join(pasta, membro.Nome), membro.SHA256) {
				return false
			}
			nomes[membro.Nome] = true
		}
		if !nomesExatos(pasta, nomes) {
			return false
		}
	}
	for id, arquivos := range p.Journal {
		if !nomesExatos(filepath.Join(o.Dados, "journal", id), arquivos) {
			return false
		}
		for nome, sha := range arquivos {
			if !mesmoDigest(filepath.Join(o.Dados, "journal", id, nome), sha) {
				return false
			}
		}
	}
	return true
}

func (g *guardiaoExpurgo) membro(pasta string, i int) bool {
	a := g.Conjunto.Membros[i]
	caminho := filepath.Join(pasta, a.Nome)
	b, err := lerPrivado(caminho, func(_ *os.File, info os.FileInfo) bool {
		s := info.Sys().(*syscall.Stat_t)
		return s.Dev == g.Inodes[i].Dev && s.Ino == g.Inodes[i].Inode
	})
	return err == nil && hash(b) == a.SHA256
}

func ausente(caminho string) bool { _, err := os.Lstat(caminho); return os.IsNotExist(err) }

func (g *guardiaoExpurgo) conferirEfeitos(f execucao.FronteiraRetencao, operacao string) bool {
	banco := g.Origem.Banco
	id, err := identidadeDe(banco, os.ModeDir|0700)
	if err != nil || id != (identidade{g.Raiz.Dev, g.Raiz.Inode}) {
		return false
	}
	q := filepath.Join(banco, ".retencao-"+operacao)
	temQ := f.Etapa >= execucao.MoverMembroRetencao && f.Etapa <= execucao.RemoverQuarentenaRetencao
	if temQ {
		if _, err := identidadeDe(q, os.ModeDir|0700); err != nil {
			return false
		}
	} else if !ausente(q) {
		return false
	}
	for i, membro := range g.Conjunto.Membros {
		pos := uint8(i + 1)
		movido := f.Etapa > execucao.MoverMembroRetencao || f.Etapa == execucao.MoverMembroRetencao && pos < f.Membro
		excluido := f.Etapa > execucao.ExcluirMembroRetencao || f.Etapa == execucao.ExcluirMembroRetencao && pos < f.Membro
		if !movido && !g.membro(banco, i) || movido && !ausente(filepath.Join(banco, membro.Nome)) {
			return false
		}
		if temQ && (movido && !excluido && !g.membro(q, i) || (!movido || excluido) && !ausente(filepath.Join(q, membro.Nome))) {
			return false
		}
	}
	return true
}

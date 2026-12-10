// Coleta somente leitura dos conjuntos Go locais e alimenta o planejador puro.
package retencao

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

// ErrRetratoGoLocal marca a recusa do retrato somente leitura ou do inventário de pins.
var ErrRetratoGoLocal = errors.New("Retrato somente leitura dos conjuntos Go ou inventário de pins não comprovado.")

const limiteCatalogoGoLocal = 64 << 20

var (
	padraoHex40               = regexp.MustCompile(`^[a-f0-9]{40}$`)
	padraoCaminhoMigracaoAuto = regexp.MustCompile(`^prisma/migrations/[0-9]{14}_[a-z0-9_]{1,120}/migration\.sql$`)
)

// Motivos estáveis de proteção devolvidos na camada Go.
const (
	MotivoPin                   = "pin"
	MotivoConjuntoDaTentativa   = "conjunto-da-tentativa"
	MotivoUltimoUsado           = "ultimo-usado"
	MotivoUltimaCopiaConfirmada = "ultima-copia-confirmada"
	MotivoPiso                  = "piso"
	MotivoIdadeInsuficiente     = "idade-insuficiente"
	MotivoSelecaoDesativada     = "selecao-desativada"
)

// ProtegidoGoLocal identifica um conjunto contado não candidato e o motivo
// estável pelo qual ele ficou fora da seleção.
type ProtegidoGoLocal struct {
	Base   string
	Motivo string
}

// Protegido é o nome curto de ProtegidoGoLocal.
type Protegido = ProtegidoGoLocal

// PlanoGoLocal embute o plano puro e lista, em ordem determinística do mais
// recente ao mais antigo, os conjuntos contados e não candidatos com motivo.
type PlanoGoLocal struct {
	Plano
	Protegidos []ProtegidoGoLocal
}

// OrigemGoLocal fixa as raízes privadas adotadas da coleta. Armazenamento contém
// um subdiretório por base. Estado é o ESTADO_DIR, com recibos em recibos/.
// Dados é o diretório do controlador, com pins/ e journal/ obrigatoriamente
// presentes e legíveis; ambos vazios comprovam instalação inicializada.
// Tentativa e UltimoUsado são referências injetadas pela autoridade chamadora;
// o valor zero indica ausência.
// Arquivos planos soltos no armazenamento são conjuntos legados e ficam fora
// desta coleta: não contam, não são candidatos e não são lidos como conjuntos Go.
type OrigemGoLocal struct {
	Armazenamento, Estado, Dados string
	Tentativa, UltimoUsado       ReferenciaLocal
}

func (o OrigemGoLocal) valida() bool {
	for _, raiz := range []string{o.Armazenamento, o.Estado, o.Dados} {
		if !filepath.IsAbs(raiz) || raiz == "/" || filepath.Clean(raiz) != raiz {
			return false
		}
	}
	for _, ref := range []ReferenciaLocal{o.Tentativa, o.UltimoUsado} {
		if ref != (ReferenciaLocal{}) && (!baseValida(ref.Base) || !padraoHash.MatchString(ref.ReciboSHA256)) {
			return false
		}
	}
	return true
}

// PlanejarGoLocal coleta catálogo, observação e pins sem escrever, sem criar
// arquivos e sem adquirir trava. Não remove, não põe em quarentena e não
// executa expurgo. O wiring do orquestrador deve invocar esta coleta sob o
// protocolo de leitura já existente (por exemplo ComTravaLeitura) ou sob o
// motor, com todos os escritores cooperando; sem essa exclusão, a coleta
// confere a deriva ao fim, mas o plano pode envelhecer assim que a leitura
// termina. Politica.Agora é o instante lógico da coleta quando informado;
// zero usa o relógio local. Minimo e Dias seguem o contrato de Planejar,
// inclusive os zeros explícitos. pins/ e journal/ em Dados são obrigatórios e
// legíveis; ambos vazios comprovam instalação inicializada. A última cópia
// confirmada contada, determinada pela mesma lista que Planejar conta, é
// protegida sempre, inclusive com piso zero, sem alterar Planejar. O retorno
// traz os protegidos contados e não candidatos com motivo estável.
func PlanejarGoLocal(ctx context.Context, origem OrigemGoLocal, politica Politica) (PlanoGoLocal, error) {
	if ctx == nil || politica.Copia != Local || !origem.valida() {
		return PlanoGoLocal{}, ErrRetratoGoLocal
	}
	p := politica
	if p.Minimo != nil {
		minimo := *p.Minimo
		p.Minimo = &minimo
	}
	if p.Dias != nil {
		dias := *p.Dias
		p.Dias = &dias
	}
	if p.Agora.IsZero() {
		p.Agora = time.Now().UTC()
	} else {
		p.Agora = p.Agora.UTC()
	}
	if err := validarPolitica(p); err != nil {
		return PlanoGoLocal{}, err
	}
	em := p.Agora
	ctx, cancelar := context.WithTimeout(ctx, p.ValidadeObservacao)
	defer cancelar()
	foto := &fotoLegada{ctx: ctx, ids: make(map[[2]uint64]bool)}
	armazenamento, err := foto.abrir(origem.Armazenamento, nil)
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	defer armazenamento.fechar()
	estado, err := foto.abrir(origem.Estado, nil)
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	defer estado.fechar()
	dados, err := foto.abrir(origem.Dados, nil)
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	defer dados.fechar()
	if estado.entradas["recibos"] == nil || dados.entradas["pins"] == nil || dados.entradas["journal"] == nil {
		return PlanoGoLocal{}, fmt.Errorf("%w: catálogo, diretório de pins ou journal ausente", ErrRetratoGoLocal)
	}
	recibos, err := foto.abrir("recibos", estado)
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	defer recibos.fechar()
	catalogo, registros, reciboSHA, err := coletarCatalogoGoLocal(ctx, recibos)
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	pinsDir, err := foto.abrir("pins", dados)
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	defer pinsDir.fechar()
	basesPins, pinsByOp, err := coletarPinsGoLocal(ctx, foto, pinsDir, registros, reciboSHA, p.Escopo)
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	journalDir, err := foto.abrir("journal", dados)
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	opsJournal, err := coletarJournalGoLocal(ctx, foto, journalDir, p.Escopo.Alvo, pinsByOp)
	journalDir.fechar()
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	for op := range pinsByOp {
		if !opsJournal[op] {
			return PlanoGoLocal{}, fmt.Errorf("%w: pin sem operação correspondente no journal", ErrRetratoGoLocal)
		}
	}
	conferirReferencia := func(ref ReferenciaLocal) (string, error) {
		if ref == (ReferenciaLocal{}) {
			return "", nil
		}
		sha, existe := reciboSHA[ref.Base]
		reg, temReg := registros[ref.Base]
		if !existe || !temReg || sha != ref.ReciboSHA256 || reg.escopo != p.Escopo {
			return "", fmt.Errorf("%w: referência injetada sem vínculo com o catálogo do escopo", ErrRetratoGoLocal)
		}
		return ref.Base, nil
	}
	baseTentativa, err := conferirReferencia(origem.Tentativa)
	if err != nil {
		return PlanoGoLocal{}, err
	}
	baseUltimoUsado, err := conferirReferencia(origem.UltimoUsado)
	if err != nil {
		return PlanoGoLocal{}, err
	}
	observacao, err := observarConjuntosGoLocal(ctx, foto, armazenamento, registros, p.Escopo, em)
	if err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	if err := foto.conferir(); err != nil {
		return PlanoGoLocal{}, erroColetaGoLocal(ctx, err)
	}
	if err := ctx.Err(); err != nil {
		return PlanoGoLocal{}, err
	}
	// A lista contada espelha a de Planejar para a cópia local: mesmo
	// escopo, instante não posterior à observação e membros disponíveis.
	membrosObservados := make(map[string]MembroObservado, len(observacao.Membros))
	for _, membro := range observacao.Membros {
		membrosObservados[membro.Nome] = membro
	}
	var confirmados []registro
	for _, reg := range registros {
		if reg.escopo == p.Escopo && !reg.em.After(observacao.Em) && reg.disponivel(membrosObservados) {
			confirmados = append(confirmados, reg)
		}
	}
	slices.SortFunc(confirmados, compararMaisRecentes)
	ultimaBase := ""
	protegidosMapa := make(map[string]bool, len(basesPins)+3)
	for base := range basesPins {
		protegidosMapa[base] = true
	}
	if baseTentativa != "" {
		protegidosMapa[baseTentativa] = true
	}
	if baseUltimoUsado != "" {
		protegidosMapa[baseUltimoUsado] = true
	}
	if len(confirmados) > 0 {
		ultimaBase = confirmados[0].Base
		protegidosMapa[ultimaBase] = true
	}
	bases := make([]string, 0, len(protegidosMapa))
	for base := range protegidosMapa {
		bases = append(bases, base)
	}
	slices.Sort(bases)
	planoInterno, err := Planejar(p, catalogo, observacao, Pins{Completos: true, Bases: bases})
	if err != nil {
		return PlanoGoLocal{}, err
	}
	candidatos := make(map[string]bool, len(planoInterno.Candidatos))
	for _, conjunto := range planoInterno.Candidatos {
		candidatos[conjunto.Base] = true
	}
	// Precedência de motivo: pin, tentativa, último usado, última cópia
	// confirmada, piso e, por fim, seleção desativada ou idade insuficiente.
	var protegidos []ProtegidoGoLocal
	for indice, reg := range confirmados {
		if candidatos[reg.Base] {
			continue
		}
		motivo := MotivoIdadeInsuficiente
		switch {
		case basesPins[reg.Base]:
			motivo = MotivoPin
		case baseTentativa != "" && reg.Base == baseTentativa:
			motivo = MotivoConjuntoDaTentativa
		case baseUltimoUsado != "" && reg.Base == baseUltimoUsado:
			motivo = MotivoUltimoUsado
		case ultimaBase != "" && reg.Base == ultimaBase:
			motivo = MotivoUltimaCopiaConfirmada
		case indice < *p.Minimo:
			motivo = MotivoPiso
		case *p.Dias == 0:
			motivo = MotivoSelecaoDesativada
		}
		protegidos = append(protegidos, ProtegidoGoLocal{Base: reg.Base, Motivo: motivo})
	}
	return PlanoGoLocal{Plano: planoInterno, Protegidos: protegidos}, nil
}

func erroColetaGoLocal(ctx context.Context, err error) error {
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if errors.Is(err, ErrRetratoGoLocal) {
		return err
	}
	return ErrRetratoGoLocal
}

func coletarCatalogoGoLocal(ctx context.Context, recibos *pastaLegada) (Catalogo, map[string]registro, map[string]string, error) {
	nomes := make([]string, 0, len(recibos.entradas))
	for nome := range recibos.entradas {
		nomes = append(nomes, nome)
	}
	slices.Sort(nomes)
	catalogo := Catalogo{Completo: true}
	registros := make(map[string]registro, len(nomes))
	reciboSHA := make(map[string]string, len(nomes))
	var total int64
	for _, nome := range nomes {
		info := recibos.entradas[nome]
		base, sufixo := strings.CutSuffix(nome, sufixoRecibo)
		total += info.Size()
		if !info.Mode().IsRegular() || !sufixo || !baseValida(base) || total > limiteCatalogoGoLocal {
			return Catalogo{}, nil, nil, fmt.Errorf("%w: entrada inválida no catálogo de recibos", ErrRetratoGoLocal)
		}
		var buf bytes.Buffer
		sha, err := recibos.ler(ctx, nome, &buf, limites.Recibo)
		if err != nil {
			return Catalogo{}, nil, nil, erroColetaGoLocal(ctx, err)
		}
		entrada := Recibo{Nome: nome, Bytes: buf.Bytes(), SHA256: sha}
		reg, err := lerRecibo(entrada)
		if err != nil {
			return Catalogo{}, nil, nil, fmt.Errorf("%w: recibo inválido no catálogo", ErrRetratoGoLocal)
		}
		if _, repetido := registros[reg.Base]; repetido {
			return Catalogo{}, nil, nil, fmt.Errorf("%w: base repetida no catálogo", ErrRetratoGoLocal)
		}
		registros[reg.Base] = reg
		reciboSHA[reg.Base] = sha
		catalogo.Recibos = append(catalogo.Recibos, entrada)
	}
	return catalogo, registros, reciboSHA, nil
}

func coletarPinsGoLocal(ctx context.Context, foto *fotoLegada, pinsDir *pastaLegada, registros map[string]registro, reciboSHA map[string]string, escopo Escopo) (map[string]bool, map[string]string, error) {
	bases := make(map[string]bool)
	pinsByOp := make(map[string]string)
	ids := make([]string, 0, len(pinsDir.entradas))
	for id := range pinsDir.entradas {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	for _, id := range ids {
		info := pinsDir.entradas[id]
		if !padraoOperacao.MatchString(id) || !info.IsDir() {
			return nil, nil, fmt.Errorf("%w: entrada inválida no inventário de pins", ErrRetratoGoLocal)
		}
		pasta, err := foto.abrir(id, pinsDir)
		if err != nil {
			return nil, nil, erroColetaGoLocal(ctx, err)
		}
		base, shaPin, err := conferirPinGoLocal(ctx, pasta, id, registros, reciboSHA, escopo)
		pasta.fechar()
		if err != nil {
			return nil, nil, erroColetaGoLocal(ctx, err)
		}
		bases[base] = true
		pinsByOp[id] = shaPin
	}
	return bases, pinsByOp, nil
}

// conferirPinGoLocal reconhece o pin novo do controlador (conjunto e
// reciboSha256) e o pin histórico (ponteiro.json obrigatório), sempre com
// vínculo ao recibo do catálogo no mesmo escopo e com as cópias do diretório
// de pins relidas por hash. No pin novo, ponteiro.json é apenas membro
// opcional: vale o conjunto explícito e o ponteiro é conferido como os
// demais membros, sem exigir igualdade com o recibo selecionado. A
// derivação pelo ponteiro e a exigência de igualdade ficam no histórico.
// Qualquer divergência recusa a seleção inteira.
func conferirPinGoLocal(ctx context.Context, pasta *pastaLegada, id string, registros map[string]registro, reciboSHA map[string]string, escopo Escopo) (string, string, error) {
	recusa := func(motivo string) (string, string, error) {
		return "", "", fmt.Errorf("%w: %s", ErrRetratoGoLocal, motivo)
	}
	if pasta.entradas["pin.json"] == nil {
		return recusa("pin sem pin.json")
	}
	obj, shaPin, err := objetoLegado(ctx, pasta, "pin.json")
	if err != nil {
		return recusa("pin.json ilegível ou malformado")
	}
	if obj["versao"] != json.Number("1") || obj["operacao"] != id || obj["alvo"] != escopo.Alvo {
		return recusa("pin.json com escopo divergente")
	}
	lista, ok := obj["arquivos"].([]any)
	if !ok || len(lista) < 3 || len(lista) > 6 {
		return recusa("pin.json com lista de arquivos inválida")
	}
	arquivos := make(map[string]string, len(lista))
	for _, item := range lista {
		a, ok := item.(map[string]any)
		if !ok || len(a) != 2 {
			return recusa("pin.json com arquivo malformado")
		}
		nome, _ := a["nome"].(string)
		sha, _ := a["sha256"].(string)
		if nome == "" || nome == "." || nome == ".." || nome == "pin.json" || path.Base(nome) != nome ||
			strings.ContainsAny(nome, `/\`) || !utf8.ValidString(nome) ||
			strings.IndexFunc(nome, unicode.IsControl) != -1 || !padraoHash.MatchString(sha) || arquivos[nome] != "" {
			return recusa("pin.json com nome ou hash inválido")
		}
		arquivos[nome] = sha
	}
	conjuntoValor, temConjunto := obj["conjunto"]
	reciboValor, temRecibo := obj["reciboSha256"]
	if temConjunto != temRecibo {
		return recusa("pin.json com metadados do conjunto incompletos")
	}
	var base, reciboSHAEsperado string
	if temConjunto {
		base, _ = conjuntoValor.(string)
		reciboSHAEsperado, _ = reciboValor.(string)
		if !baseValida(base) || !padraoHash.MatchString(reciboSHAEsperado) {
			return recusa("pin.json com conjunto ou hash de recibo inválido")
		}
	} else {
		nomePonteiro, err := lerPonteiroPinGoLocal(ctx, pasta, arquivos)
		if err != nil {
			return "", "", err
		}
		base, _ = strings.CutSuffix(nomePonteiro, sufixoRecibo)
		reciboSHAEsperado = arquivos[nomePonteiro]
		if !baseValida(base) || !padraoHash.MatchString(reciboSHAEsperado) {
			return recusa("pin histórico sem conjunto ou hash de recibo")
		}
	}
	nomeRecibo := base + sufixoRecibo
	registrosBase, existe := registros[base]
	if arquivos[nomeRecibo] != reciboSHAEsperado || !existe || registrosBase.escopo != escopo || reciboSHA[base] != reciboSHAEsperado {
		return recusa("pin sem vínculo com o recibo do catálogo no escopo")
	}
	esperados := make(map[string]string, len(registrosBase.Membros))
	for _, membro := range registrosBase.Membros {
		esperados[membro.Nome] = membro.SHA256
	}
	if len(arquivos) != len(esperados) && len(arquivos) != len(esperados)+1 {
		return recusa("pin com cobertura de membros divergente do recibo")
	}
	for nome, sha := range esperados {
		if arquivos[nome] != sha {
			return recusa("pin com hash de membro divergente do recibo")
		}
	}
	for nome := range arquivos {
		if _, ok := esperados[nome]; !ok && nome != "ponteiro.json" {
			return recusa("pin com membro fora do recibo")
		}
	}
	if len(pasta.entradas) != len(arquivos)+1 {
		return recusa("pin com inventário físico divergente")
	}
	for nome := range pasta.entradas {
		if nome != "pin.json" && arquivos[nome] == "" {
			return recusa("pin com arquivo físico fora da lista")
		}
	}
	// Somente o pin histórico deriva o conjunto do ponteiro e exige que ele
	// aponte para o mesmo recibo. No pin novo, um ponteiro presente é
	// membro opcional e será relido por hash no laço abaixo, como os demais.
	if !temConjunto {
		if _, temPonteiro := arquivos["ponteiro.json"]; temPonteiro {
			nomePonteiro, err := lerPonteiroPinGoLocal(ctx, pasta, arquivos)
			if err != nil {
				return "", "", err
			}
			if nomePonteiro != nomeRecibo {
				return recusa("ponteiro do pin divergente do recibo")
			}
		}
	}
	for nome, esperado := range arquivos {
		limite := limiteMetadadoLegado
		if nome != "ponteiro.json" {
			lim, ok := limites.DeNome(nome)
			if !ok {
				return recusa("pin com membro sem limite reconhecido")
			}
			limite = lim
		}
		lido, err := pasta.ler(ctx, nome, nil, limite)
		if err != nil || lido != esperado {
			return recusa("pin com cópia ilegível ou divergente")
		}
	}
	return base, shaPin, nil
}

// lerPonteiroPinGoLocal lê a cópia de ponteiro dentro do pin e devolve o nome
// do recibo nela registrado, conferindo o hash contra a lista do pin.
func lerPonteiroPinGoLocal(ctx context.Context, pasta *pastaLegada, arquivos map[string]string) (string, error) {
	esperado := arquivos["ponteiro.json"]
	if pasta.entradas["ponteiro.json"] == nil || esperado == "" {
		return "", fmt.Errorf("%w: pin sem ponteiro.json", ErrRetratoGoLocal)
	}
	obj, sha, err := objetoLegado(ctx, pasta, "ponteiro.json")
	if err != nil || sha != esperado {
		return "", fmt.Errorf("%w: ponteiro do pin ilegível ou divergente", ErrRetratoGoLocal)
	}
	recibo, _ := obj["recibo"].(string)
	base, sufixo := strings.CutSuffix(recibo, sufixoRecibo)
	if !sufixo || !baseValida(base) {
		return "", fmt.Errorf("%w: ponteiro do pin sem recibo válido", ErrRetratoGoLocal)
	}
	return recibo, nil
}

func coletarJournalGoLocal(ctx context.Context, foto *fotoLegada, journalDir *pastaLegada, alvo string, pinsByOp map[string]string) (map[string]bool, error) {
	ops := make(map[string]bool, len(journalDir.entradas))
	ids := make([]string, 0, len(journalDir.entradas))
	for id := range journalDir.entradas {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	for _, id := range ids {
		info := journalDir.entradas[id]
		if !padraoOperacao.MatchString(id) || !info.IsDir() {
			return nil, fmt.Errorf("%w: entrada inválida no journal", ErrRetratoGoLocal)
		}
		pasta, err := foto.abrir(id, journalDir)
		if err != nil {
			return nil, erroColetaGoLocal(ctx, err)
		}
		err = conferirOperacaoJournalGoLocal(ctx, pasta, id, alvo, pinsByOp)
		pasta.fechar()
		if err != nil {
			return nil, erroColetaGoLocal(ctx, err)
		}
		ops[id] = true
	}
	return ops, nil
}

func conferirOperacaoJournalGoLocal(ctx context.Context, pasta *pastaLegada, id, alvo string, pinsByOp map[string]string) error {
	recusa := func(motivo string) error {
		return fmt.Errorf("%w: %s", ErrRetratoGoLocal, motivo)
	}
	permitidos := map[string]bool{
		"intencao.json": true, "concluida.json": true, "abortada.json": true, "incerta.json": true,
		"migracoes-auto.json": true, "recusa-migracoes-auto.json": true,
		"observado-antes.json": true, "observado-depois.json": true,
	}
	for nome := range pasta.entradas {
		if !permitidos[nome] {
			return recusa("journal com arquivo não reconhecido")
		}
	}
	if pasta.entradas["incerta.json"] != nil {
		return recusa("journal com operação incerta")
	}
	concluida := pasta.entradas["concluida.json"] != nil
	abortada := pasta.entradas["abortada.json"] != nil
	if concluida == abortada {
		return recusa("journal sem desfecho único comprovado")
	}
	intencao, shaIntencao, err := objetoLegado(ctx, pasta, "intencao.json")
	if err != nil {
		return recusa("intenção do journal ilegível ou malformada")
	}
	acao, _ := intencao["acao"].(string)
	if intencao["versao"] != json.Number("1") || intencao["alvo"] != alvo || intencao["operacao"] != id || !textoValido(acao) {
		return recusa("intenção do journal divergente")
	}
	fimNome := "concluida.json"
	if abortada {
		fimNome = "abortada.json"
	}
	fim, _, err := objetoLegado(ctx, pasta, fimNome)
	if err != nil || fim["versao"] != json.Number("1") || fim["alvo"] != alvo || fim["operacao"] != id ||
		fim["intencaoSha256"] != shaIntencao {
		return recusa("desfecho do journal divergente")
	}
	if concluida && fim["status"] != json.Number("0") {
		return recusa("desfecho concluído do journal divergente")
	}
	if abortada && fim["status"] != json.Number("20") {
		return recusa("desfecho abortado do journal divergente")
	}
	// Desfecho vinculado à intenção, espelhando verificarJournal do
	// controlador: concluída não admite recusa; automática exige aprovação
	// íntegra e vinculada pelo hash no fim; sem automação exige ausência
	// dos dois vínculos. Abortada só vale para atualização automática com
	// recusa íntegra vinculada pelo hash no fim.
	automatico := acao == "atualizar" && intencao["migracoesAuto"] == true
	temMigracoesAuto := pasta.entradas["migracoes-auto.json"] != nil
	temRecusa := pasta.entradas["recusa-migracoes-auto.json"] != nil
	if concluida {
		if temRecusa {
			return recusa("journal concluído com recusa de migrações automáticas")
		}
		if automatico {
			if !temMigracoesAuto {
				return recusa("atualização automática concluída sem aprovação de migrações")
			}
			aprovacao, shaAprovacao, err := objetoLegado(ctx, pasta, "migracoes-auto.json")
			pinSHA, _ := aprovacao["pinSha256"].(string)
			emAprovacao, _ := aprovacao["em"].(string)
			if err != nil || aprovacao["versao"] != json.Number("1") || aprovacao["alvo"] != alvo ||
				aprovacao["operacao"] != id || !padraoHash.MatchString(pinSHA) || pinsByOp[id] != pinSHA ||
				!instanteMigracoesAutoValido(emAprovacao) || !evidenciaMigracoesAutoValida(aprovacao) {
				return recusa("aprovação de migrações inválida ou sem vínculo com o pin")
			}
			if fim["migracoesAutoSha256"] != shaAprovacao {
				return recusa("conclusão sem vínculo com a aprovação de migrações")
			}
		} else {
			if temMigracoesAuto {
				return recusa("aprovação de migrações sem intenção automática correspondente")
			}
			if _, tem := fim["migracoesAutoSha256"]; tem {
				return recusa("conclusão sem automação com hash de aprovação de migrações")
			}
		}
	} else {
		if !automatico {
			return recusa("aborto sem intenção de atualização automática")
		}
		if temMigracoesAuto {
			return recusa("aborto com aprovação de migrações presente")
		}
		if !temRecusa {
			return recusa("aborto sem recusa de migrações automáticas")
		}
		recusaObj, shaRecusa, err := objetoLegado(ctx, pasta, "recusa-migracoes-auto.json")
		if err != nil || recusaObj["versao"] != json.Number("1") || recusaObj["alvo"] != alvo ||
			recusaObj["operacao"] != id || recusaObj["intencaoSha256"] != shaIntencao ||
			fim["recusaSha256"] != shaRecusa {
			return recusa("aborto sem vínculo com a recusa de migrações automáticas")
		}
	}
	if acao == "atualizar" && concluida {
		if _, temPin := pinsByOp[id]; !temPin {
			return recusa("atualização concluída sem pin correspondente")
		}
	}
	return nil
}

// instanteMigracoesAutoValido aceita o instante ISO emitido pelo controlador.
func instanteMigracoesAutoValido(s string) bool {
	if s == "" {
		return false
	}
	_, err := time.Parse(time.RFC3339Nano, s)
	return err == nil
}

// evidenciaMigracoesAutoValida espelha exigirEvidenciaMigracoesAuto mais a
// estrutura total de lerAprovacaoMigracoesAuto: nove chaves no arquivo, lote
// exato com hex40 distintos e 1 a 64 migrações Prisma em ordem estritamente
// crescente, ensaio com inteiros positivos seguros, recuperacao hex64 e
// imagem sha256 com hex64.
func evidenciaMigracoesAutoValida(aprovacao map[string]any) bool {
	if !chavesExatasMigracoesAuto(aprovacao, "versao", "alvo", "operacao", "pinSha256", "em", "lote", "ensaio", "recuperacao", "imagem") {
		return false
	}
	lote, ok := aprovacao["lote"].(map[string]any)
	if !ok || !chavesExatasMigracoesAuto(lote, "base", "alvo", "migracoes") {
		return false
	}
	baseLote, _ := lote["base"].(string)
	alvoLote, _ := lote["alvo"].(string)
	if !padraoHex40.MatchString(baseLote) || !padraoHex40.MatchString(alvoLote) || baseLote == alvoLote {
		return false
	}
	migracoes, ok := lote["migracoes"].([]any)
	if !ok || len(migracoes) == 0 || len(migracoes) > 64 {
		return false
	}
	anterior := ""
	for indice, item := range migracoes {
		migracao, ok := item.(map[string]any)
		if !ok || !chavesExatasMigracoesAuto(migracao, "caminho", "sha256") {
			return false
		}
		caminho, _ := migracao["caminho"].(string)
		shaMigracao, _ := migracao["sha256"].(string)
		if !padraoCaminhoMigracaoAuto.MatchString(caminho) || !padraoHash.MatchString(shaMigracao) {
			return false
		}
		if indice > 0 && anterior >= caminho {
			return false
		}
		anterior = caminho
	}
	ensaio, ok := aprovacao["ensaio"].(map[string]any)
	if !ok || !chavesExatasMigracoesAuto(ensaio, "runId", "tentativa") ||
		!inteiroPositivoSeguroMigracoesAuto(ensaio["runId"]) ||
		!inteiroPositivoSeguroMigracoesAuto(ensaio["tentativa"]) {
		return false
	}
	recuperacao, _ := aprovacao["recuperacao"].(string)
	if !padraoHash.MatchString(recuperacao) {
		return false
	}
	imagem, _ := aprovacao["imagem"].(string)
	resto, prefixo := strings.CutPrefix(imagem, "sha256:")
	return prefixo && padraoHash.MatchString(resto)
}

func chavesExatasMigracoesAuto(obj map[string]any, nomes ...string) bool {
	if len(obj) != len(nomes) {
		return false
	}
	for _, nome := range nomes {
		if _, existe := obj[nome]; !existe {
			return false
		}
	}
	return true
}

// inteiroPositivoSeguroMigracoesAuto espelha Number.isSafeInteger positivo.
func inteiroPositivoSeguroMigracoesAuto(v any) bool {
	n, ok := v.(json.Number)
	if !ok {
		return false
	}
	f, err := n.Float64()
	if err != nil {
		return false
	}
	return f > 0 && f <= 9007199254740991 && f == math.Trunc(f)
}

func observarConjuntosGoLocal(ctx context.Context, foto *fotoLegada, armazenamento *pastaLegada, registros map[string]registro, escopo Escopo, em time.Time) (Observacao, error) {
	for nome := range armazenamento.entradas {
		if strings.HasPrefix(nome, ".retencao-") || strings.HasPrefix(nome, ".parcial-") {
			return Observacao{}, fmt.Errorf("%w: resíduo de expurgo ou publicação no armazenamento", ErrRetratoGoLocal)
		}
	}
	observacao := Observacao{Completa: true, Escopo: escopo, Copia: Local, Em: em}
	bases := make([]string, 0, len(registros))
	for base, reg := range registros {
		if reg.escopo == escopo {
			bases = append(bases, base)
		}
	}
	slices.Sort(bases)
	for _, base := range bases {
		entrada := armazenamento.entradas[base]
		if entrada == nil || !entrada.IsDir() {
			continue
		}
		pasta, err := foto.abrir(base, armazenamento)
		if err != nil {
			// A entrada existe e é diretório, mas não pôde ser enumerada com
			// segurança (limite global, identidade ou leitura): inventário
			// desconhecido recusa o plano inteiro, nunca vira ausência.
			return Observacao{}, erroColetaGoLocal(ctx, err)
		}
		membros, confirmados, errConf := conferirConjuntoGoLocal(ctx, pasta, registros[base])
		pasta.fechar()
		if errConf != nil {
			return Observacao{}, erroColetaGoLocal(ctx, errConf)
		}
		if !confirmados {
			continue
		}
		observacao.Membros = append(observacao.Membros, membros...)
	}
	return observacao, nil
}

// conferirConjuntoGoLocal exige os nomes exatos do recibo, todos regulares e
// com os hashes relidos iguais aos declarados. Divergência exclui somente este
// conjunto da observação; ele não conta para o piso nem vira candidato.
func conferirConjuntoGoLocal(ctx context.Context, pasta *pastaLegada, reg registro) ([]MembroObservado, bool, error) {
	if len(pasta.entradas) != len(reg.Membros) {
		return nil, false, nil
	}
	membros := make([]MembroObservado, 0, len(reg.Membros))
	for _, artefato := range reg.Membros {
		info := pasta.entradas[artefato.Nome]
		if info == nil || !info.Mode().IsRegular() {
			return nil, false, nil
		}
		limite, ok := limites.DeNome(artefato.Nome)
		if !ok {
			return nil, false, nil
		}
		if info.Size() > limite {
			// O tamanho já observado comprova a divergência deste conjunto:
			// ele fica fora sem leitura do conteúdo, e os demais seguem.
			return nil, false, nil
		}
		sha, err := pasta.ler(ctx, artefato.Nome, nil, limite)
		if err != nil {
			return nil, false, err
		}
		if sha != artefato.SHA256 {
			return nil, false, nil
		}
		membros = append(membros, MembroObservado{Nome: artefato.Nome, SHA256: sha, Regular: true})
	}
	return membros, true, nil
}

// Situação somente leitura dos conjuntos, da configuração e do candidato preparado.
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type resumoConjunto struct {
	Nome            string `json:"nome"`
	CriadoEm        string `json:"criadoEm"`
	Bytes           int64  `json:"bytes"`
	ManifestoSha256 string `json:"manifestoSha256,omitempty"`
	LocalDisponivel bool   `json:"localDisponivel"`
	Confirmado      bool   `json:"confirmado"`
	ConfirmadoEm    string `json:"confirmadoEm,omitempty"`
}

type resumoConfirmacao struct {
	Nome            string `json:"nome"`
	Destino         string `json:"destino"`
	EvidenciaOrigem string `json:"evidenciaOrigem"`
	ManifestoSha256 string `json:"manifestoSha256"`
	MembroSha256    string `json:"membroSha256"`
	EspelhoLocal    string `json:"espelhoLocal"`
	ConferidoEm     string `json:"conferidoEm"`
	RelidoEm        string `json:"relidoEm"`
	ConfirmadoEm    string `json:"confirmadoEm"`
}

func comandoSituacao(op *opcoes) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	conjuntos, err := listarConjuntos(cfg)
	if err != nil {
		return resposta{}, err
	}
	confirmacoes, err := listarConfirmacoes(cfg)
	if err != nil {
		return resposta{}, err
	}
	var total, disponiveis, incompletos int64
	var ultimo, ultimoDisponivel *resumoConjunto
	for i := range conjuntos {
		conjunto := &conjuntos[i]
		if ultimo == nil {
			ultimo = conjunto
		}
		if conjunto.LocalDisponivel {
			disponiveis++
			total += conjunto.Bytes
			if ultimoDisponivel == nil {
				ultimoDisponivel = conjunto
			}
		} else {
			incompletos++
		}
	}
	var ultimoConfirmado *resumoConfirmacao
	if len(confirmacoes) > 0 {
		ultimoConfirmado = &confirmacoes[0]
	}
	dados := map[string]any{
		"config":               caminho,
		"conjuntos":            conjuntos,
		"confirmacoes":         confirmacoes,
		"destinoRemoto":        cfg.Remoto,
		"quantidade":           len(conjuntos),
		"quantidadeDisponivel": disponiveis,
		"quantidadeIncompleta": incompletos,
		"backup": map[string]any{
			"quantidade":   disponiveis,
			"tamanhoTotal": total,
		},
		"atualizacao": map[string]any{
			"habilitada":        cfg.Atualizacao.Habilitada,
			"canal":             cfg.Atualizacao.Canal,
			"release":           cfg.Atualizacao.Release,
			"referenciaMain":    cfg.Atualizacao.ReferenciaMain,
			"permitirMigracoes": cfg.Atualizacao.PermitirMigracoes,
			"automacao":         cfg.Atualizacao.Automacao,
			"imagem":            cfg.Atualizacao.Imagem,
		},
	}
	if ultimo != nil {
		dados["ultimo"] = ultimo
	}
	if ultimoDisponivel != nil {
		dados["ultimoDisponivel"] = ultimoDisponivel
	}
	if ultimoConfirmado != nil {
		dados["ultimoConfirmado"] = ultimoConfirmado
	}
	mensagem := montarMensagemSituacao(cfg, conjuntos, ultimo, ultimoDisponivel, confirmacoes, total, disponiveis, incompletos)
	if preparado := lerCandidatoPreparado(cfg); preparado != nil {
		dados["atualizacaoPreparada"] = preparado
		mensagem += fmt.Sprintf("\nCandidato preparado: %s, canal %s.", resumirRevisao(preparado.Revisao), preparado.Canal)
	}
	if reg, caminhoRegistro, ativo, falhaBloqueio := registroAtivo(cfg); falhaBloqueio != nil {
		dados["atualizacaoBloqueada"] = map[string]any{"registro": caminhoRegistro, "motivo": "estado_incerto"}
		mensagem += "\nAtualização bloqueada: registro sem desfecho seguro; inspecione antes de conciliar."
	} else if ativo && reg != nil {
		dados["atualizacaoBloqueada"] = map[string]any{"transacao": reg.Id, "estado": reg.Estado, "backup": reg.Backup.Conjunto, "registro": caminhoRegistro}
		mensagem += fmt.Sprintf("\nAtualização bloqueada: transação %s; use atualizar conciliar.", reg.Id)
	} else if reg != nil {
		dados["ultimaAtualizacao"] = map[string]any{"estado": reg.Estado, "motivo": reg.Motivo, "decisao": reg.Decisao, "atualizadoEm": reg.AtualizadoEm}
	}
	if retencao := lerRetencaoAtualizacao(cfg); retencao != nil {
		dados["atualizacaoRetida"] = retencao
		mensagem += fmt.Sprintf("\nAtualização retida: %s.", retencao.Motivo)
	}
	if pendencia := verificarPendencia(cfg); pendencia != nil {
		dados["pendencia"] = pendencia.dados["pendencia"]
		mensagem += "\n" + pendencia.mensagem
	}
	return respostaOk("situacao", mensagem, dados), nil
}

func listarConjuntos(cfg *config) ([]resumoConjunto, error) {
	entradas, err := os.ReadDir(cfg.DiretorioBackup)
	if err != nil {
		return nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ler o diretório de backup.")
	}
	conjuntos := make([]resumoConjunto, 0)
	for _, entrada := range entradas {
		if entrada.IsDir() || !strings.HasSuffix(entrada.Name(), ".json") {
			continue
		}
		nome := strings.TrimSuffix(entrada.Name(), ".json")
		if !regexConjunto.MatchString(nome) {
			continue
		}
		manifestoAtual, bytesManifesto, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, nome))
		if err != nil {
			continue
		}
		instante, err := time.Parse(time.RFC3339, manifestoAtual.CriadoEm)
		if err != nil {
			continue
		}
		resumo := resumoConjunto{
			Nome:     manifestoAtual.Conjunto,
			CriadoEm: instante.UTC().Format(time.RFC3339),
			Bytes:    manifestoAtual.TamanhoTotal,
		}
		if membro := membroDump(manifestoAtual); membro != nil {
			info, errMembro := os.Lstat(filepath.Join(cfg.DiretorioBackup, membro.Nome))
			infoSha, errSha := os.Lstat(caminhoShaMembro(cfg.DiretorioBackup, membro.Nome))
			resumo.LocalDisponivel = errMembro == nil && info.Mode()&os.ModeSymlink == 0 &&
				info.Mode().IsRegular() && info.Size() == membro.Bytes &&
				errSha == nil && infoSha.Mode()&os.ModeSymlink == 0 && infoSha.Mode().IsRegular()
		}
		if confirmacaoAtual, err := lerConfirmacao(caminhoConfirmacao(cfg, nome), cfg, nome); err == nil {
			if membro := membroDump(manifestoAtual); membro != nil &&
				confirmacaoAtual.MembroSha256 == membro.Sha256 &&
				confirmacaoAtual.ManifestoSha256 == hashBytes(bytesManifesto) {
				resumo.Confirmado = true
				resumo.ConfirmadoEm = confirmacaoAtual.RelidoEm
				resumo.ManifestoSha256 = confirmacaoAtual.ManifestoSha256
			}
		}
		conjuntos = append(conjuntos, resumo)
	}
	sort.Slice(conjuntos, func(i, j int) bool {
		if conjuntos[i].CriadoEm == conjuntos[j].CriadoEm {
			return conjuntos[i].Nome > conjuntos[j].Nome
		}
		return conjuntos[i].CriadoEm > conjuntos[j].CriadoEm
	})
	return conjuntos, nil
}

func listarConfirmacoes(cfg *config) ([]resumoConfirmacao, error) {
	diretorio := filepath.Join(cfg.DiretorioEstado, "conjuntos")
	entradas, err := os.ReadDir(diretorio)
	if err != nil {
		if os.IsNotExist(err) {
			return []resumoConfirmacao{}, nil
		}
		return nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ler o diretório de confirmações.")
	}
	confirmacoes := make([]resumoConfirmacao, 0)
	for _, entrada := range entradas {
		if entrada.IsDir() || !strings.HasSuffix(entrada.Name(), ".confirmacao.json") {
			continue
		}
		nome := strings.TrimSuffix(entrada.Name(), ".confirmacao.json")
		if !regexConjunto.MatchString(nome) {
			continue
		}
		caminho := filepath.Join(diretorio, entrada.Name())
		confirmacaoAtual, err := lerConfirmacao(caminho, cfg, nome)
		if err != nil {
			continue
		}
		resumo := resumoConfirmacao{
			Nome:            nome,
			Destino:         confirmacaoAtual.Destino,
			EvidenciaOrigem: confirmacaoAtual.EvidenciaOrigem,
			ManifestoSha256: confirmacaoAtual.ManifestoSha256,
			MembroSha256:    confirmacaoAtual.MembroSha256,
			EspelhoLocal:    "inconclusivo",
			ConferidoEm:     confirmacaoAtual.ConferidoEm,
			RelidoEm:        confirmacaoAtual.RelidoEm,
			ConfirmadoEm:    confirmacaoAtual.RelidoEm,
		}
		manifestoLocal, bytesLocais, errLocal := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, nome))
		if errLocal == nil {
			resumo.EspelhoLocal = "diverge"
			if membro := membroDump(manifestoLocal); membro != nil && membro.Sha256 == confirmacaoAtual.MembroSha256 &&
				hashBytes(bytesLocais) == confirmacaoAtual.ManifestoSha256 {
				resumo.EspelhoLocal = "corresponde"
			}
		} else {
			switch comoFalha(errLocal).motivo {
			case "conjunto_nao_encontrado":
				resumo.EspelhoLocal = "ausente"
			case "divergencia_hash":
				resumo.EspelhoLocal = "diverge"
			case "formato_invalido":
				resumo.EspelhoLocal = "invalido"
			}
		}
		confirmacoes = append(confirmacoes, resumo)
	}
	sort.Slice(confirmacoes, func(i, j int) bool {
		instanteI, _ := time.Parse(time.RFC3339, confirmacoes[i].RelidoEm)
		instanteJ, _ := time.Parse(time.RFC3339, confirmacoes[j].RelidoEm)
		if instanteI.Equal(instanteJ) {
			return confirmacoes[i].Nome > confirmacoes[j].Nome
		}
		return instanteI.After(instanteJ)
	})
	return confirmacoes, nil
}

func montarMensagemSituacao(cfg *config, conjuntos []resumoConjunto, ultimo, ultimoDisponivel *resumoConjunto, confirmacoes []resumoConfirmacao, total int64, disponiveis, incompletos int64) string {
	var texto strings.Builder
	texto.WriteString("Situação do backup\n")
	var ultimoConfirmado *resumoConfirmacao
	if len(confirmacoes) > 0 {
		ultimoConfirmado = &confirmacoes[0]
	}
	if ultimo == nil {
		texto.WriteString("Nenhum conjunto local.\n")
	} else {
		disponibilidade := "sem membro local utilizável"
		if ultimo.LocalDisponivel {
			disponibilidade = "membro local disponível"
		}
		confirmacao := "sem confirmação remota"
		if ultimo.Confirmado {
			confirmacao = "cópia remota conferida"
		}
		fmt.Fprintf(&texto, "Último conjunto local: %s, criado em %s, %s, %s, %s.\n",
			ultimo.Nome, ultimo.CriadoEm, formatarTamanho(ultimo.Bytes), disponibilidade, confirmacao)
	}
	if ultimoConfirmado != nil {
		fmt.Fprintf(&texto, "Última confirmação remota: %s, em %s.\n", ultimoConfirmado.Nome, ultimoConfirmado.RelidoEm)
		for _, confirmacao := range confirmacoes {
			switch confirmacao.EspelhoLocal {
			case "ausente":
				fmt.Fprintf(&texto, "Confirmação histórica %s sem espelho local; não autoriza restauração no serviço em uso.\n", confirmacao.Nome)
			case "diverge":
				fmt.Fprintf(&texto, "O manifesto local diverge da confirmação histórica %s.\n", confirmacao.Nome)
			case "invalido":
				fmt.Fprintf(&texto, "O manifesto local da confirmação histórica %s está inválido.\n", confirmacao.Nome)
			case "inconclusivo":
				fmt.Fprintf(&texto, "Não foi possível conferir o manifesto local da confirmação histórica %s.\n", confirmacao.Nome)
			}
		}
	} else {
		texto.WriteString("Nenhuma confirmação remota registrada.\n")
	}
	if ultimo != nil && !ultimo.LocalDisponivel {
		texto.WriteString("O conjunto local mais recente está incompleto; não use a cópia local para restaurar.\n")
	}
	if ultimo != nil && !ultimo.Confirmado && ultimoConfirmado != nil && ultimoConfirmado.Nome != ultimo.Nome {
		texto.WriteString("O conjunto local mais recente ainda não tem confirmação remota.\n")
	}
	if ultimoDisponivel != nil && (ultimo == nil || ultimoDisponivel.Nome != ultimo.Nome) {
		fmt.Fprintf(&texto, "Conjunto local disponível mais recente: %s.\n", ultimoDisponivel.Nome)
	}
	fmt.Fprintf(&texto, "Conjuntos locais disponíveis: %d de %d; total de %s.\n", disponiveis, len(conjuntos), formatarTamanho(total))
	if incompletos > 0 {
		fmt.Fprintf(&texto, "Manifestos sem membro local utilizável: %d.\n", incompletos)
	}
	if cfg.Remoto == "" {
		texto.WriteString("Destino remoto: não configurado.\n")
	} else {
		fmt.Fprintf(&texto, "Destino remoto: %s.\n", cfg.Remoto)
	}
	automacao := "desligada"
	if cfg.Atualizacao.Habilitada {
		automacao = "ligada"
	}
	migracoes := "não permitidas"
	if cfg.Atualizacao.PermitirMigracoes {
		migracoes = "permitidas"
	}
	canal := cfg.Atualizacao.Canal
	if canal == "release" && cfg.Atualizacao.Release == "ultima" {
		canal = "release (última)"
	}
	fmt.Fprintf(&texto, "Atualização: automática %s, automação %s, canal %s, migrações automáticas %s.\n", automacao, cfg.Atualizacao.Automacao, canal, migracoes)
	return strings.TrimRight(texto.String(), "\n")
}

func formatarTamanho(bytes int64) string {
	const (
		kib = 1024
		mib = 1024 * kib
		gib = 1024 * mib
	)
	switch {
	case bytes >= gib:
		return fmt.Sprintf("%.1f GiB", float64(bytes)/float64(gib))
	case bytes >= mib:
		return fmt.Sprintf("%.1f MiB", float64(bytes)/float64(mib))
	case bytes >= kib:
		return fmt.Sprintf("%.1f KiB", float64(bytes)/float64(kib))
	default:
		return fmt.Sprintf("%d bytes", bytes)
	}
}

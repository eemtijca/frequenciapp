// Exercita o motor real de expurgo usando apenas o socket de consulta da fixture.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
)

func aguardarExpurgo() error {
	var b [1]byte
	if _, err := io.ReadFull(os.Stdin, b[:]); err != nil {
		return err
	}
	if b[0] != '!' {
		return errors.New("sinal de ensaio inválido")
	}
	return nil
}

func (i instalacao) executarExpurgo(modo string) error {
	switch modo {
	case "normal", "plano", "etapa", "membro", "intencao", "escopo", "pausa-parcial", "pausa-desfecho", "pausa-intencao", "posse-ausente", "posse-divergente", "provar-posse":
	default:
		return errors.New("modo de ensaio inválido")
	}
	if _, err := os.Lstat("/registro-expurgo"); !os.IsNotExist(err) {
		return errors.New("registro protegido visível")
	}
	// Prova de que o executor não pode gravar na fonte das referências.
	if err := exigirSomenteLeitura("/referencias/ultimo-backup.json", "/adocao.json"); err != nil {
		return err
	}

	fmt.Println("executor_pronto")
	if err := aguardarExpurgo(); err != nil {
		return err
	}
	if modo == "posse-ausente" || modo == "posse-divergente" || modo == "provar-posse" {
		ctx, cancelar := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancelar()
		var f *os.File
		var err error
		if modo == "provar-posse" {
			f, err = i.bloquear()
		} else {
			// Outra abertura da trava não compartilha a descrição bloqueada.
			f, err = os.Open(i.caminhoTrava())
		}
		if err != nil {
			return err
		}
		defer f.Close()
		fd := -1
		if modo != "posse-ausente" {
			fd = int(f.Fd())
		}
		r, err := solicitarExpurgo(ctx, pedido{Acao: "provar", Alvo: i.Alvo}, fd)
		if err != nil {
			return err
		}
		if r.Estado == "autorizado" && r.Alvo == i.Alvo {
			fmt.Println("autorizado")
		} else {
			fmt.Println(r.Estado + " " + r.Motivo)
		}
		return nil
	}
	var origem retencao.OrigemLegada
	b, err := os.ReadFile("/adocao.json")
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, &origem); err != nil {
		return err
	}
	escopo := retencao.Escopo{Alvo: i.Alvo, Banco: "banco_sintetico", Schema: "public"}
	ctx, cancelar := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelar()
	r, err := solicitarExpurgo(ctx, pedido{Acao: "aplicar", Alvo: i.Alvo}, -1)
	if err == nil && r.Estado != "recusado" {
		return errors.New("canal de expurgo aceitou ação de outro papel")
	}
	motor, err := execucao.Abrir(execucao.Configuracao{Alvo: i.Alvo, RaizTrava: trava, RaizJournal: journal, AncoraQualificacaoSHA256: i.Ancora,
		ConferirLegado: func(ctx context.Context) (string, error) {
			r, err := solicitarExpurgo(ctx, pedido{Acao: "provar", Alvo: i.Alvo}, i.descritorFlock())
			if err != nil || r.Estado != "autorizado" || r.Alvo != i.Alvo {
				return "", execucao.ErrLegado
			}
			return r.Alvo, nil
		}})
	if err != nil {
		return err
	}
	minimo, dias := 2, 1
	p := retencao.Politica{Escopo: escopo, Copia: retencao.Local, ValidadeObservacao: 10 * time.Second, Minimo: &minimo, Dias: &dias}
	motivo := ""
	consultar := func(ctx context.Context, o retencao.OrigemLegada, e retencao.Escopo, c *retencao.ConsultaExpurgoLegado) (*respostaExpurgo, error) {
		r, err := solicitarExpurgo(ctx, pedido{Alvo: i.Alvo, Expurgo: &pedidoExpurgo{Origem: o, Escopo: e, Confirmar: c}}, i.descritorFlock())
		if err == nil && r.Estado == "recusado" {
			motivo = r.Motivo
		}
		if err != nil || r.Expurgo == nil {
			return nil, errors.New("guardião recusou ou está indisponível")
		}
		return r.Expurgo, nil
	}
	ev, err := retencao.ExecutarLegadoLocal(ctx, motor, origem, p, retencao.AutoridadeExpurgoLegado{
		Observar: func(ctx context.Context, o retencao.OrigemLegada, e retencao.Escopo) (retencao.ProvaLegada, error) {
			r, err := consultar(ctx, o, e, nil)
			if err != nil || r.Prova == nil {
				return retencao.ProvaLegada{}, retencao.ErrRetratoLegado
			}
			return *r.Prova, nil
		},
		Confirmar: func(ctx context.Context, c retencao.ConsultaExpurgoLegado) (retencao.ConfirmacaoExpurgoLegado, error) {
			f := c.Fronteira
			switch {
			case modo == "plano" && f.Etapa == execucao.GravarIntencaoRetencao:
				c.PlanoSHA256[0] ^= 1
			case modo == "escopo" && f.Etapa == execucao.GravarIntencaoRetencao:
				c.Escopo.Schema = "outro"
			case modo == "etapa" && f.Etapa == execucao.GravarIntencaoRetencao:
				c.Fronteira.Etapa = execucao.CriarQuarentenaRetencao
			case modo == "membro" && f.Etapa == execucao.MoverMembroRetencao:
				c.Fronteira.Membro++
			case modo == "intencao" && f.Etapa == execucao.CriarQuarentenaRetencao:
				c.Tentativa.IntencaoSHA256 = strings.Repeat("0", 64)
			}
			if modo == "pausa-intencao" && f.Etapa == execucao.GravarIntencaoRetencao ||
				modo == "pausa-parcial" && f.Etapa == execucao.ExcluirMembroRetencao && f.Membro == 2 ||
				modo == "pausa-desfecho" && f.Etapa == execucao.GravarDesfechoRetencao {
				fmt.Println("fronteira_suspensa")
				if err := aguardarExpurgo(); err != nil {
					return retencao.ConfirmacaoExpurgoLegado{}, err
				}
			}
			r, err := consultar(ctx, c.Origem, c.Escopo, &c)
			if err != nil || r.Decisao == nil {
				return retencao.ConfirmacaoExpurgoLegado{}, retencao.ErrRetratoLegado
			}
			return *r.Decisao, nil
		},
	})
	switch {
	case err == nil && ev.Desfecho == execucao.Aplicado:
		fmt.Println("expurgado")
	case errors.Is(err, execucao.ErrOcupado):
		fmt.Println("trava_ocupada")
	case errors.Is(err, execucao.ErrPendente):
		fmt.Println("journal_pendente")
	case errors.Is(err, execucao.ErrIncerta):
		fmt.Println("expurgo_pendente " + motivo)
	case errors.Is(err, execucao.ErrLegado):
		fmt.Println("autoridade_recusada")
	case errors.Is(err, retencao.ErrRetratoLegado):
		fmt.Println("expurgo_recusado " + motivo)
	default:
		return fmt.Errorf("execução inesperada: %+v: %v", ev, err)
	}
	return nil
}

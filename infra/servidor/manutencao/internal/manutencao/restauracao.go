// Restaura um conjunto explícito apenas em destino de laboratório.
package manutencao

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
)

func executarRestaurar(args []string, saida, erros io.Writer) int {
	fs := novoFlagSet("restaurar")
	conjunto := fs.String("conjunto", "", "identificador do conjunto")
	origem := fs.String("origem", "", "local ou remoto")
	destino := fs.String("destino", "", "perfil de destino de laboratório")
	confirmar := fs.Bool("confirmar", false, "confirma a intenção")
	fs.Bool("json", false, "saída JSON")
	jsonSaida := contemJSON(args)
	if fs.Parse(args) != nil || fs.NArg() != 0 {
		return emitir("restaurar", falha(2, "uso_invalido", "Uso: frequenciapp-manutencao-lab restaurar --conjunto ID --origem local|remoto --destino PERFIL --confirmar [--json]"), jsonSaida, saida, erros)
	}
	if !regexpConjuntoValido(*conjunto) || (*origem != "local" && *origem != "remoto") || *destino == "" {
		return emitir("restaurar", falha(2, "uso_invalido", "Restauração exige conjunto válido, origem local ou remoto e destino de laboratório."), jsonSaida, saida, erros)
	}
	if !*confirmar {
		return emitir("restaurar", falha(3, "aprovacao_necessaria", "Restauração exige confirmação explícita da intenção."), jsonSaida, saida, erros)
	}
	p, err := carregarPerfil()
	if err != nil || !perfilEhLaboratorio(p) || p.DestinoPerfil != *destino {
		return emitir("restaurar", falha(3, "perfil_nao_autorizado", "Destino não é o perfil de laboratório provisionado."), jsonSaida, saida, erros)
	}

	ctx, cancelar := contextoOperacao()
	defer cancelar()
	sessao, err := copia.AbrirSessao(p.RaizCopia, p.Trava)
	if err != nil {
		return emitir("restaurar", falha(5, "trava_ocupada", "Não foi possível adquirir a exclusão de manutenção."), jsonSaida, saida, erros)
	}
	defer sessao.Fechar()

	estados, inventario, err := lerEstados(p)
	if err != nil || inventario != estadoConhecido {
		return emitir("restaurar", falha(3, "inventario_desconhecido", "Inventário de backups desconhecido ou inválido."), jsonSaida, saida, erros)
	}
	e, ok := buscarConjunto(estados, *conjunto)
	if !ok {
		return emitir("restaurar", falha(3, "conjunto_ausente", "Conjunto não consta do inventário."), jsonSaida, saida, erros)
	}
	if *origem == "remoto" {
		if e.Remoto != estadoConfirmado || e.Manifesto == nil || e.Manifesto.Base != e.Conjunto {
			return emitir("restaurar", falha(3, "conjunto_divergente", "A cópia remota não está confirmada no estado."), jsonSaida, saida, erros)
		}
	} else if e.Local != estadoConfirmado {
		return emitir("restaurar", falha(3, "conjunto_divergente", "A cópia local não está confirmada."), jsonSaida, saida, erros)
	}
	if pendente := pendenciaRestauracao(estados, *destino, p.DestinoRestauracao.Nome, p.DestinoRestauracao.Cluster); pendente != nil {
		return emitir("restaurar", falha(4, "pendencia_aberta",
			fmt.Sprintf("A tentativa %s precisa de conciliação antes de outra restauração neste destino.", pendente.Tentativa)), jsonSaida, saida, erros)
	}

	tentativa, err := novaTentativa()
	if err != nil {
		return emitir("restaurar", falha(3, "tentativa_indisponivel", "Não foi possível reservar a tentativa."), jsonSaida, saida, erros)
	}
	estado := Estado{Tentativa: tentativa, Operacao: operacaoRestauracao, Conjunto: e.Conjunto,
		ReciboSHA256: e.ReciboSHA256, Formato: e.Formato, CapturaIniciadaEm: time.Now().UTC(),
		Origem: *origem, Destino: *destino, DestinoBanco: p.DestinoRestauracao.Nome,
		DestinoCluster: p.DestinoRestauracao.Cluster, Efeito: efeitoPendente}
	if err := gravarEstado(p, estado); err != nil {
		return emitir("restaurar", falha(3, "estado_indisponivel", "Não foi possível registrar a intenção da restauração."), jsonSaida, saida, erros)
	}
	registrarFalha := func(codigo int, efeito, motivo, mensagem string) resultado {
		estado.Efeito, estado.Erro = efeito, motivo
		_ = gravarEstado(p, estado)
		return falha(codigo, motivo, mensagem)
	}

	motor := copia.Motor{DiretorioPostgres: p.DiretorioPostgres, BinarioGPG: p.GPG.Binario, ChaveiroGPG: p.GPG.Chaveiro}
	conjuntoCopia := copia.Conjunto{Base: e.Conjunto, ReciboSHA256: e.ReciboSHA256}
	autorizar := func(contexto context.Context) error {
		if !*confirmar || !perfilEhLaboratorio(p) || p.DestinoPerfil != *destino {
			return errors.New("restauração não autorizada")
		}
		return contexto.Err()
	}

	diretorio := p.RaizCopia
	if *origem == "remoto" {
		local, err := espelho.AbrirLocal(p.Espelho.Rclone, p.Espelho.Diretorio)
		if err != nil {
			return emitir("restaurar", registrarFalha(6, efeitoRecusado, "espelho_indisponivel", "O espelho não está disponível."), jsonSaida, saida, erros)
		}
		defer local.Close()
		stage, err := local.Baixar(ctx, p.RaizEstagio, *e.Manifesto)
		if err != nil {
			return emitir("restaurar", registrarFalha(6, efeitoRecusado, "conjunto_remoto_indisponivel", "Não foi possível baixar o conjunto remoto."), jsonSaida, saida, erros)
		}
		defer os.RemoveAll(stage)
		stageRoot, err := os.OpenRoot(stage)
		if err != nil {
			return emitir("restaurar", registrarFalha(6, efeitoRecusado, "estagio_indisponivel", "O estágio remoto não pôde ser aberto."), jsonSaida, saida, erros)
		}
		defer stageRoot.Close()
		diretorio = stage
		derivada, err := sessao.Derivar(stageRoot)
		if err != nil {
			return emitir("restaurar", registrarFalha(6, efeitoRecusado, "estagio_indisponivel", "A sessão do estágio remoto não pôde ser derivada."), jsonSaida, saida, erros)
		}
		sessao = derivada
	}

	err = motor.RestaurarAutorizadoSessao(ctx, p.banco(), p.destino(), p.Schema, diretorio,
		conjuntoCopia, p.GPG.Destinatario, autorizar, sessao)
	if err != nil {
		codigo, motivo, mensagem := classificarErroRestauracao(err)
		efeito := efeitoIncerto
		if codigo == 3 {
			efeito = efeitoRecusado
		}
		return emitir("restaurar", registrarFalha(codigo, efeito, motivo, mensagem), jsonSaida, saida, erros)
	}
	estado.Efeito = efeitoConfirmado
	estado.Erro = ""
	if err := gravarEstado(p, estado); err != nil {
		return emitir("restaurar", falha(4, "estado_incerto", "A restauração terminou, mas o estado final não foi confirmado."), jsonSaida, saida, erros)
	}
	r := resultado{Codigo: 0, Motivo: "restauracao_confirmada", Mensagem: "Restauração confirmada em destino de laboratório.",
		Dados: map[string]any{"conjunto": e.Conjunto, "origem": *origem, "destino": *destino,
			"tentativa": tentativa, "efeito": estado.Efeito}}
	return emitir("restaurar", r, jsonSaida, saida, erros)
}

func classificarErroRestauracao(err error) (int, string, string) {
	switch {
	case errors.Is(err, copia.ErrRestauracaoIncerta):
		return 4, "restauracao_incerta", "A restauração não foi confirmada; a pendência deve ser conciliada."
	case errors.Is(err, copia.ErrAntesDoEfeito):
		return 3, "restauracao_recusada", "O conjunto ou o destino foi recusado antes de qualquer escrita."
	default:
		return 4, "restauracao_incerta", "A restauração não foi confirmada; a pendência deve ser conciliada."
	}
}

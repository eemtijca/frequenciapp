// Coordena a seleção durável do motor, sem executá-lo nem alterar o estado operacional.
package geracoes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
)

var (
	ErrOcupado      = errors.New("trava do supervisor ocupada")
	ErrEstado       = errors.New("estado de seleção inválido ou ausente")
	ErrPendente     = errors.New("seleção pendente de recuperação")
	ErrRepeticao    = errors.New("versão não supera o piso de seleção")
	ErrProva        = errors.New("prova independente recusada")
	ErrSemAtiva     = errors.New("nenhuma geração ativa confirmada")
	ErrSemAnterior  = errors.New("nenhuma geração anterior registrada")
	ErrInicializado = errors.New("seleção já inicializada")
	ErrPublicacao   = errors.New("publicação não confirmada; reler sob a trava")
)

// Probador é o observador confiável do supervisor. Cabe a ele isolar a candidata,
// impor prazo e atestar saúde e compatibilidade nos dois sentidos, sem efeitos reais.
// Recebe cópias dos manifestos e os bytes autenticados; não recebe a raiz privada.
// A ativa é nil na inicialização. Na conferência de disparo, ambos os manifestos
// descrevem a ativa. O retorno do executável não é, por si só, uma prova.
type Probador func(ctx context.Context, ativa, candidata *Manifesto, binario io.Reader) error

// Supervisor é a autoridade sobre a seleção, não sobre as operações do motor.
// A raiz e seus ancestrais devem ser protegidos; a trava é provisionada uma vez.
type Supervisor struct {
	raiz     *os.Root
	politica Politica
	provar   Probador
}

// Estado é uma fotografia para diagnóstico, não uma autorização de partida.
type Estado struct {
	Piso     uint64
	Ativa    *Manifesto
	Anterior *Manifesto
	Pendente *Manifesto
}

const formatoSelecao = 1

type selecao struct {
	Formato  int       `json:"formato"`
	Piso     uint64    `json:"piso"`
	Ativa    *registro `json:"ativa"`
	Anterior *registro `json:"anterior"`
	Pendente *registro `json:"pendente"`
}

// Abrir vincula a autoridade a uma raiz local privada e copia a chave de confiança.
func Abrir(diretorio string, politica Politica, provar Probador) (*Supervisor, error) {
	if !politica.valida() || provar == nil {
		return nil, errors.New("política ou probador do supervisor inválido")
	}
	raiz, err := abrirRaiz(diretorio)
	if err != nil {
		return nil, err
	}
	politica.Chave = bytes.Clone(politica.Chave)
	return &Supervisor{raiz: raiz, politica: politica, provar: provar}, nil
}

// Fechar libera o descritor da raiz; não é uma operação de seleção.
func (s *Supervisor) Fechar() error { return s.raiz.Close() }

func (e selecao) valida() bool {
	if e.Formato != formatoSelecao || e.Piso == 0 {
		return false
	}
	var ativa uint64
	if e.Ativa != nil {
		ativa = e.Ativa.Manifesto.Versao
		if ativa == 0 || ativa > e.Piso {
			return false
		}
	}
	if e.Anterior != nil {
		anterior := e.Anterior.Manifesto.Versao
		if anterior == 0 || anterior >= ativa {
			return false
		}
	}
	return e.Pendente == nil || (e.Pendente.Manifesto.Versao == e.Piso && e.Piso > ativa)
}

func (s *Supervisor) carregar() (selecao, error) {
	var e selecao
	b, err := lerPrivado(s.raiz, nomeSelecao, limiteEstado)
	if err != nil {
		return e, fmt.Errorf("%w: %w", ErrEstado, err)
	}
	if !decodificarCanonico(b, &e) || !e.valida() {
		return e, ErrEstado
	}
	return e, nil
}

func (s *Supervisor) salvar(e selecao) error {
	b, err := json.Marshal(e)
	if err != nil {
		return err
	}
	if err := publicar(s.raiz, nomeSelecao, b, 0600); err != nil {
		return fmt.Errorf("%w: %w", ErrPublicacao, err)
	}
	return nil
}

func manifesto(r *registro) *Manifesto {
	if r == nil {
		return nil
	}
	m := r.Manifesto
	return &m
}

// Estado permite ler o registro mesmo com a trava ocupada ou um binário danificado.
func (s *Supervisor) Estado() (Estado, error) {
	e, err := s.carregar()
	if err != nil {
		return Estado{}, err
	}
	return Estado{e.Piso, manifesto(e.Ativa), manifesto(e.Anterior), manifesto(e.Pendente)}, nil
}

// Inicializar autentica e ensaia a primeira geração. Não substitui uma ativa.
func (s *Supervisor) Inicializar(ctx context.Context, p Pacote) error {
	return s.promover(ctx, p, true)
}

// Promover ensaia uma release mais nova. Enquanto a prova está em curso, a candidata
// nunca é ativa. Uma falha de publicação requer recuperação, não repetição cega.
func (s *Supervisor) Promover(ctx context.Context, p Pacote) error {
	return s.promover(ctx, p, false)
}

func (s *Supervisor) promover(ctx context.Context, p Pacote, inicial bool) error {
	return s.trancado(func() error {
		e, err := s.carregar()
		if inicial && errors.Is(err, os.ErrNotExist) {
			e = selecao{Formato: formatoSelecao}
		} else if err != nil {
			return err
		}
		if e.Pendente != nil {
			return ErrPendente
		}
		if inicial && e.Ativa != nil {
			return ErrInicializado
		}
		if !inicial && e.Ativa == nil {
			return ErrSemAtiva
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		r, b, err := s.politica.conferirPacote(p)
		if err != nil {
			return err
		}
		if r.Manifesto.Versao <= e.Piso {
			return ErrRepeticao
		}
		if err := s.conferirAtiva(e); err != nil {
			return err
		}
		if err := s.preservarBinario(r, b); err != nil {
			return fmt.Errorf("preservar candidata: %w", err)
		}
		// Consumir a versão junto da intenção, antes de entregar bytes à prova.
		e.Piso, e.Pendente = r.Manifesto.Versao, r
		if err := s.salvar(e); err != nil {
			return err
		}
		err = s.provar(ctx, manifesto(e.Ativa), manifesto(r), bytes.NewReader(b))
		if err := errors.Join(err, ctx.Err()); err != nil {
			e.Pendente = nil
			return errors.Join(fmt.Errorf("%w: %w", ErrProva, err), s.salvar(e))
		}
		// A prova não dá autoridade nem substitui a conferência da cópia selecionável
		// e da geração que precisa continuar disponível para retorno.
		if _, err := s.conferirRegistro(r); err != nil {
			return fmt.Errorf("candidata após a prova: %w", err)
		}
		if err := s.conferirAtiva(e); err != nil {
			return err
		}
		e.Anterior, e.Ativa, e.Pendente = e.Ativa, r, nil
		return s.salvar(e)
	})
}

func (s *Supervisor) conferirAtiva(e selecao) error {
	if e.Ativa != nil {
		if _, err := s.conferirRegistro(e.Ativa); err != nil {
			return fmt.Errorf("geração ativa não verificada: %w", err)
		}
	}
	return nil
}

// Recuperar descarta a intenção não confirmada sem repetir a prova. Se a troca já
// foi publicada, apenas confere a ativa. Nunca restaura estado da manutenção.
func (s *Supervisor) Recuperar() error {
	return s.trancado(func() error {
		e, err := s.carregar()
		if err != nil {
			return err
		}
		if err := s.conferirAtiva(e); err != nil || e.Pendente == nil {
			return err
		}
		e.Pendente = nil
		return s.salvar(e)
	})
}

// Reverter seleciona somente a anterior autenticada e preserva o piso. A geração
// substituída não se torna anterior e não pode ser selecionada por outro retorno.
func (s *Supervisor) Reverter() error {
	return s.trancado(func() error {
		e, err := s.carregar()
		if err != nil {
			return err
		}
		if e.Anterior == nil {
			return ErrSemAnterior
		}
		if _, err := s.conferirRegistro(e.Anterior); err != nil {
			return fmt.Errorf("geração anterior não verificada: %w", err)
		}
		e.Ativa, e.Anterior, e.Pendente = e.Anterior, nil, nil
		return s.salvar(e)
	})
}

// Selecionada devolve os bytes autenticados da ativa confirmada. É uma leitura sob
// trava, não uma autorização para lançar um processo depois que a trava foi solta.
func (s *Supervisor) Selecionada() (Manifesto, []byte, error) {
	var m Manifesto
	var b []byte
	err := s.trancado(func() error {
		var err error
		m, b, err = s.selecionadaSobTrava()
		return err
	})
	return m, b, err
}

// SobAtivaDiagnosticada reautentica e ensaia a ativa antes de chamar executar.
// Só o probador recebe o binário. O callback confiável é síncrono e não deve
// reentrar no supervisor. A seleção permanece trancada até ele retornar.
// A prova não concede autoridade sobre a operação que o callback executa.
func (s *Supervisor) SobAtivaDiagnosticada(ctx context.Context, executar func(context.Context, Manifesto) error) error {
	if s == nil || s.raiz == nil || ctx == nil || executar == nil {
		return ErrEstado
	}
	return s.trancado(func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		m, b, err := s.selecionadaSobTrava()
		if err != nil {
			return err
		}
		ativa, candidata := m, m
		if err := errors.Join(s.provar(ctx, &ativa, &candidata, bytes.NewReader(b)), ctx.Err()); err != nil {
			return fmt.Errorf("%w: %w", ErrProva, err)
		}
		return executar(ctx, m)
	})
}

func (s *Supervisor) selecionadaSobTrava() (Manifesto, []byte, error) {
	e, err := s.carregar()
	if err != nil {
		return Manifesto{}, nil, err
	}
	if e.Pendente != nil {
		return Manifesto{}, nil, ErrPendente
	}
	if e.Ativa == nil {
		return Manifesto{}, nil, ErrSemAtiva
	}
	b, err := s.conferirRegistro(e.Ativa)
	if err != nil {
		return Manifesto{}, nil, err
	}
	return e.Ativa.Manifesto, b, nil
}

// Processo falso da sessão SQL para exercitar o backup pré-atualização.
package main

import (
	"bufio"
	"io"
	"strings"
)

type processoSessaoFalsa struct {
	entrada   *io.PipeWriter
	saida     *io.PipeReader
	concluido chan struct{}
}

func novoProcessoSessaoFalsa() *processoSessaoFalsa {
	leituraEntrada, escritaEntrada := io.Pipe()
	leituraSaida, escritaSaida := io.Pipe()
	p := &processoSessaoFalsa{entrada: escritaEntrada, saida: leituraSaida, concluido: make(chan struct{})}
	go func() {
		defer close(p.concluido)
		defer escritaSaida.Close()
		respostas := make(chan string, 32)
		go func() {
			defer close(respostas)
			leitor := bufio.NewReader(leituraEntrada)
			for {
				linha, err := leitor.ReadString('\n')
				if strings.TrimSpace(linha) != "" {
					respostas <- "[]\n"
				}
				if err != nil {
					return
				}
			}
		}()
		_, _ = escritaSaida.Write([]byte("00000003-00000001-1\n"))
		for resposta := range respostas {
			if _, err := escritaSaida.Write([]byte(resposta)); err != nil {
				return
			}
		}
	}()
	return p
}

func (p *processoSessaoFalsa) Stdin() io.WriteCloser { return p.entrada }
func (p *processoSessaoFalsa) Stdout() io.ReadCloser { return p.saida }
func (p *processoSessaoFalsa) Stderr() io.Reader     { return strings.NewReader("") }
func (p *processoSessaoFalsa) Wait() error {
	<-p.concluido
	return nil
}

package guardiao

import "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/sdnotify"

func sdArmazenar(n *sdnotify.Notificador, fd uintptr, nome, estado string) error {
	return n.Armazenar(fd, nome, estado)
}

func sdReady(n *sdnotify.Notificador) error {
	return n.Pronto()
}

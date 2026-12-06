package guardiao

import "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/sdnotify"

func sdArmazenar(fd uintptr, nome, estado string) error {
	return sdnotify.Armazenar(fd, nome, estado)
}

func sdReady() error {
	return sdnotify.Pronto()
}

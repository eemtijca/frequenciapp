// Permite ao cron iniciar tarefas na raiz sem privilégios com um único UID mapeado.
// Só aceita o grupo 0 já ativo; qualquer outro conjunto continua recusado.
#define _GNU_SOURCE
#include <errno.h>
#include <grp.h>
#include <sys/types.h>
#include <unistd.h>

int setgroups(size_t tamanho, const gid_t *lista) {
  if (geteuid() == 0 && (tamanho == 0 || (tamanho == 1 && lista != NULL && lista[0] == 0))) {
    return 0;
  }
  errno = EPERM;
  return -1;
}

int initgroups(const char *usuario, gid_t grupo) {
  (void)usuario;
  if (geteuid() == 0 && grupo == 0) {
    return 0;
  }
  errno = EPERM;
  return -1;
}

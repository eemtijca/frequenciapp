# Lê evidências sintéticas sem seguir nomes controlados pelos atores.
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import stat

DIRETORIO = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
MAX_BYTES = 1024 * 1024
MAX_ENTRADAS = 1024


def exigir(condicao):
    if not condicao:
        raise OSError('entrada não confinada ou retrato instável')


@contextmanager
def diretorio(pasta):
    p = Path(pasta)
    exigir(p.is_absolute() and '..' not in p.parts)
    fd = os.open('/', DIRETORIO)
    try:
        for nome in p.parts[1:]:
            filho = os.open(nome, DIRETORIO, dir_fd=fd)
            os.close(fd)
            fd = filho
        yield fd
    finally:
        os.close(fd)


def versao(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def ler_entrada(pai, nome, esperado=None):
    exigir(nome not in ('', '.', '..') and '/' not in nome)
    pin = os.open(nome, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=pai)
    try:
        s = os.fstat(pin)
        exigir(stat.S_ISREG(s.st_mode) and s.st_uid == os.geteuid() and s.st_nlink == 1
               and s.st_mode & 0o777 == 0o600 and s.st_size <= MAX_BYTES)
        exigir(esperado is None or versao(s) == versao(esperado))
        # Só reabre o objeto regular fixado, nunca o caminho recebido.
        with open(f'/proc/self/fd/{pin}', 'rb', opener=lambda p, f: os.open(p, f | os.O_NONBLOCK)) as arq:
            exigir(versao(os.fstat(arq.fileno())) == versao(s))
            dados = arq.read(MAX_BYTES + 1)
            exigir(len(dados) == s.st_size and versao(os.fstat(arq.fileno())) == versao(s))
        exigir(versao(os.stat(nome, dir_fd=pai, follow_symlinks=False)) == versao(s))
        return dados
    finally:
        os.close(pin)


def ler(caminho):
    with diretorio(caminho.parent) as pai:
        return ler_entrada(pai, caminho.name)


def identidade(caminho):
    with diretorio(caminho.parent) as pai:
        fd = os.open(caminho.name, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=pai)
        try:
            s = os.fstat(fd)
            exigir(s.st_uid == os.geteuid())
            exigir((stat.S_ISDIR(s.st_mode) and s.st_mode & 0o777 == 0o700)
                   or (stat.S_ISREG(s.st_mode) and s.st_mode & 0o777 == 0o600 and s.st_nlink == 1))
            exigir(versao(s) == versao(os.stat(caminho.name, dir_fd=pai, follow_symlinks=False)))
            return s.st_dev, s.st_ino
        finally:
            os.close(fd)


def foto(pasta):
    resultado = {}

    def visitar(pai, prefixo, nivel):
        antes = os.fstat(pai)
        exigir(nivel <= 8 and antes.st_uid == os.geteuid() and antes.st_mode & 0o777 == 0o700)
        with os.scandir(pai) as entradas:
            for entrada in entradas:
                nome = entrada.name
                s = os.stat(nome, dir_fd=pai, follow_symlinks=False)
                relativo = prefixo + nome
                exigir(len(resultado) < MAX_ENTRADAS)
                if stat.S_ISDIR(s.st_mode):
                    filho = os.open(nome, DIRETORIO, dir_fd=pai)
                    try:
                        exigir(versao(os.fstat(filho)) == versao(s))
                        resultado[relativo] = (s.st_dev, s.st_ino, s.st_mode, None)
                        visitar(filho, relativo + '/', nivel + 1)
                    finally:
                        os.close(filho)
                else:
                    dados = ler_entrada(pai, nome, s)
                    resultado[relativo] = (s.st_dev, s.st_ino, s.st_mode, hashlib.sha256(dados).hexdigest())
                exigir(versao(os.stat(nome, dir_fd=pai, follow_symlinks=False)) == versao(s))
        exigir(versao(os.fstat(pai)) == versao(antes))

    with diretorio(pasta) as fd:
        s = os.fstat(fd)
        visitar(fd, '', 0)
        with diretorio(pasta) as atual:
            exigir(versao(os.fstat(atual)) == versao(s))
    return resultado

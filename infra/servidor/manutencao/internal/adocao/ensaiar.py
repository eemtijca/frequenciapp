#!/usr/bin/python3
# Orquestra o corte sintético; todo ator com efeitos roda em namespace próprio.
import hashlib
from contextlib import contextmanager
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import time


def sha(data):
    return hashlib.sha256(data).hexdigest()


@contextmanager
def ao_sair(acao):
    try:
        yield
    finally:
        original = sys.exception()
        try:
            acao()
        except Exception as erro:
            if original is None:
                raise
            original.add_note(f'Falha na limpeza da fixture: {erro!r}')


class Rodada:
    def __init__(self, raiz, rootfs):
        self.raiz = raiz
        self.rootfs = rootfs
        self.atores = []
        for nome in ('estado', 'antigo', 'novo', 'admin', 'sinais', 'trava', 'journal'):
            (raiz / nome).mkdir(mode=0o700)
        self.alvo = sha(os.urandom(32))
        self.lock = raiz / 'trava' / f'operacoes-{self.alvo}.lock'
        self.lock.touch(mode=0o600)
        self.fisica = self.identidade(self.lock)
        self.journal = raiz / 'journal'
        self.fisica_journal = self.identidade(self.journal)
        self.ancora = os.urandom(32)
        self.escrever(self.journal / 'ancora-qualificacao', self.ancora)
        if rootfs:
            for nome in ('perfil', 'registro', 'backup', 'chaveiro', 'db-socket', 'backup-canal',
                         'geracoes', 'assinatura'):
                (raiz / nome).mkdir(mode=0o700)

    @staticmethod
    def namespace():
        return ['/usr/bin/setpriv', '--no-new-privs', '/usr/bin/bwrap', '--unshare-all',
                '--unshare-user', '--disable-userns', '--cap-drop', 'ALL', '--clearenv',
                '--die-with-parent', '--new-session']

    def comando_pg(self, origem, *args, geracao='adotada'):
        cmd = self.namespace() + ['--ro-bind', str(self.rootfs / 'usr'), '/usr', '--ro-bind',
                                  str(self.rootfs / 'etc'), '/etc', '--symlink', 'usr/bin', '/bin',
                                  '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
                                  '--proc', '/proc', '--dev', '/dev',
                                  '--size', '67108864', '--tmpfs', '/dev/shm', '--size', '268435456',
                                  '--tmpfs', '/tmp', '--size', '1048576', '--tmpfs', '/run', '--chdir', '/']
        if (self.rootfs / 'gpg-projetado').is_dir():
            cmd += ['--ro-bind', str(self.rootfs / 'gpg-projetado'), '/gpg-projetado']
        gravaveis = ('perfil', 'chaveiro', 'db-socket') if origem else ('journal', 'backup', 'chaveiro')
        for pasta in ('trava', 'journal', 'perfil', 'backup', 'chaveiro', 'db-socket'):
            cmd += ['--bind' if pasta in gravaveis else '--ro-bind', str(self.raiz / pasta), '/' + pasta]
        if origem:
            for pasta in ('registro', 'geracoes', 'assinatura'):
                cmd += ['--bind', str(self.raiz / pasta), '/' + pasta]
            teste, flag = 'TestOrigemCorteQA', 'FREQUENCIAPP_CORTE_ORIGEM_QA'
            args = (self.alvo, sha(self.ancora))
        else:
            cmd += ['--ro-bind', str(self.raiz / 'backup-canal'), '/canal-pasta',
                    '--ro-bind', str(self.raiz / 'geracoes' / geracao), '/geracao']
            teste, flag = 'TestSupervisorCorteQA', 'FREQUENCIAPP_CORTE_SUPERVISOR_QA'
        return cmd + ['--ro-bind', str(self.raiz / 'lancador.test'), '/runtime/lancador.test',
                      '--setenv', 'HOME', '/tmp', '--setenv', 'TMPDIR', '/tmp', '--setenv', flag, '1',
                      '/runtime/lancador.test', f'-test.run=^{teste}$', '--', *args]

    def supervisor(self, codigo, esperado, *args, geracao='adotada'):
        resp = subprocess.run(self.comando_pg(False, *args, geracao=geracao), stdin=subprocess.DEVNULL,
                              capture_output=True, env={}, cwd='/', timeout=15)
        assert resp.returncode == codigo and not resp.stderr, (args, resp.returncode, resp.stdout, resp.stderr)
        saida = json.loads(resp.stdout)
        assert saida['versao'] == 1 and saida['resultado'] == esperado, (args, esperado, saida)
        return saida

    def recusar_revisao_divergente(self):
        perfil = self.raiz / 'perfil' / 'perfil.json'
        pinos = self.raiz / 'perfil' / 'pinos.json'
        perfil_original, pinos_originais = perfil.read_bytes(), pinos.read_bytes()
        variante = perfil_original + b'\n'
        novas_ancoras = json.loads(pinos_originais)
        novas_ancoras['perfilSha256'] = sha(variante)
        try:
            perfil.write_bytes(variante)
            pinos.write_bytes(json.dumps(novas_ancoras).encode())
            self.supervisor(0, 'retrato_sem_autoridade', 'status')
            self.recusar_backup()
        finally:
            pinos.write_bytes(pinos_originais)
            perfil.write_bytes(perfil_original)

    def recusar_backup(self, esperado='autoridade_nao_comprovada', *, geracao='adotada', modo='agendado'):
        antes = self.inventario()
        self.supervisor(3, esperado, 'backup', modo, geracao=geracao)
        assert self.inventario() == antes and not any((self.raiz / 'backup').iterdir())

    @staticmethod
    def identidade(p):
        s = p.stat()
        return s.st_dev, s.st_ino

    @staticmethod
    def escrever(p, dados):
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'wb') as f:
            f.write(dados)
            f.flush()
            os.fsync(f.fileno())

    def estado(self):
        return json.loads((self.raiz / 'estado' / 'autoridade.json').read_bytes())

    def inventario(self):
        return {p.relative_to(self.journal).as_posix(): sha(p.read_bytes())
                for p in self.journal.rglob('*') if p.is_file()}

    def comando(self, papel, *args, alvo=None):
        cmd = self.namespace() + ['--proc', '/proc', '--dev', '/dev',
               '--ro-bind', str(self.raiz / 'ator'), '/ator', '--chdir', '/']
        montar = lambda src, dst, gravavel=False: cmd.extend((
            '--bind' if gravavel else '--ro-bind', str(self.raiz / src), dst))
        if papel in ('autoridade', 'novo', 'arvore', 'sondar'):
            montar('trava', '/trava')
        if papel in ('autoridade', 'novo', 'retrato'):
            montar('journal', '/journal', papel == 'novo')
        if papel == 'autoridade':
            for pasta in ('estado', 'antigo', 'novo', 'admin'):
                montar(pasta, '/' + pasta, True)
            if self.rootfs:
                montar('backup-canal', '/backup-canal', True)
                for pasta in ('registro', 'db-socket', 'backup', 'assinatura'):
                    montar(pasta, '/' + pasta)
        elif papel not in ('sondar', 'retrato'):
            canal = 'antigo' if papel in ('legado', 'arvore') else papel
            montar(canal, '/canal-pasta')
            cmd.extend(('--symlink', '/canal-pasta/socket', '/canal'))
        if papel == 'arvore':
            montar('sinais', '/sinais')
        return cmd + ['/ator', papel, alvo or self.alvo, sha(self.ancora), *args]

    def iniciar(self, papel, *args):
        comando = self.comando_pg(True) if papel == 'origem' else self.comando(papel, *args)
        proc = subprocess.Popen(comando, stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, env={}, cwd='/', bufsize=0)
        self.atores.append(proc)
        return proc

    @staticmethod
    def linha(proc, valor):
        assert proc.stdout is not None
        limite = time.monotonic() + 8
        recebido = bytearray()
        while not recebido.endswith(b'\n'):
            if not select.select([proc.stdout], [], [], max(0, limite - time.monotonic()))[0]:
                break
            b = proc.stdout.read(1)
            if not b or len(recebido) > 4096:
                break
            recebido.extend(b)
        if recebido.startswith(b'--- FAIL:'):
            recebido.extend(proc.stdout.read(4096))
        assert recebido == (valor + '\n').encode(), (valor, recebido, proc.poll())

    @staticmethod
    def terminar(proc, codigo=0):
        assert proc.stdin is not None and proc.stdout is not None
        assert proc.wait(timeout=8) == codigo, proc.returncode
        assert not proc.stdout.read(), 'saída inesperada após a última confirmação'
        proc.stdin.close()
        proc.stdout.close()
        if getattr(proc, 'pidfd', None) is not None:
            os.close(proc.pidfd)
            proc.pidfd = None

    def verificar(self, esperado, papel, *args, alvo=None):
        resp = subprocess.run(self.comando(papel, *args, alvo=alvo), stdin=subprocess.DEVNULL,
                              capture_output=True, env={}, cwd='/', timeout=8, check=True)
        assert not resp.stderr, resp.stderr
        saida = resp.stdout.decode().rstrip('\n')
        if papel in ('admin', 'legado'):
            saida = json.loads(saida)['Estado']
        assert saida == esperado, (papel, args, esperado, saida)

    def fechar(self):
        original = sys.exception()
        erros = []
        for p in reversed(self.atores):
            try:
                if p.poll() is None:
                    p.kill()
            except Exception as erro:
                erros.append(erro)
            try:
                p.wait(timeout=3)
            except Exception as erro:
                erros.append(erro)
            for fluxo in (p.stdin, p.stdout):
                if fluxo is not None:
                    try:
                        fluxo.close()
                    except Exception as erro:
                        erros.append(erro)
            if getattr(p, 'pidfd', None) is not None:
                try:
                    os.close(p.pidfd)
                except OSError as erro:
                    erros.append(erro)
                p.pidfd = None
        if erros:
            if original is not None:
                original.add_note(f'Falhas durante a coleta de atores: {erros!r}')
            else:
                raise ExceptionGroup('Falhas durante a coleta de atores', erros)

    def ensaiar(self):
        origem = None
        if self.rootfs:
            origem = self.iniciar('origem')
            self.linha(origem, 'origem_pronta')
        admin = self.iniciar('autoridade', 'inicializar')
        self.linha(admin, 'pronta')
        original = self.inventario()
        self.verificar('autoridade_recusada', 'novo', 'aplicar')
        self.verificar('recusado', 'legado', 'escrever', alvo='0' * 64)
        self.verificar('escrito', 'legado', 'escrever')
        # O socket legado não pode pedir as operações dos outros dois papéis.
        self.verificar('recusado', 'legado', 'revogar')
        self.verificar('recusado', 'legado', 'aplicar')
        assert self.inventario() == original and self.estado()['Legados'] == 1
        if origem:
            self.supervisor(0, 'retrato_sem_autoridade', 'status')
            self.recusar_backup()
        print('controle: legado escreve antes do corte; Go e comandos de outro papel não escrevem', flush=True)

        antigo = self.iniciar('arvore')
        self.linha(antigo, 'pai_trancado')
        self.linha(antigo, 'filho_em_curso')
        self.verificar('trava_ocupada', 'novo', 'aplicar')
        if origem:
            self.recusar_backup('trava_ocupada')
        self.verificar('revogado', 'admin', 'revogar')
        self.verificar('recusado', 'admin', 'resolver-legado')
        (self.raiz / 'sinais' / 'pai_sai').touch()
        self.linha(antigo, 'pai_saiu')
        self.verificar('trava_livre', 'sondar')
        self.verificar('em_curso', 'admin', 'estado')
        self.verificar('autoridade_recusada', 'novo', 'aplicar')
        if origem:
            self.recusar_backup()
        self.verificar('revogado', 'legado', 'escrever')
        (self.raiz / 'sinais' / 'filho_escreve').touch()
        self.linha(antigo, 'filho_revogado')
        limite = time.monotonic() + 3
        while self.estado()['EmCurso'] and time.monotonic() < limite:
            time.sleep(0.01)
        self.verificar('drenado', 'admin', 'estado')
        (self.raiz / 'sinais' / 'filho_colhido').touch()
        self.terminar(antigo)
        assert self.estado()['Marcador'] and self.inventario() == original
        self.verificar('autoridade_recusada', 'novo', 'aplicar')
        if origem:
            self.recusar_backup()
        self.verificar('resolvido', 'admin', 'resolver-legado')
        print('corte: flock livre não bastou; filho recusado na mesma conexão e marcador bloqueou após drenagem', flush=True)

        novo = self.iniciar('novo', 'interromper')
        self.linha(novo, 'efeito_duravel')
        self.verificar('trava_ocupada', 'sondar')
        self.verificar('revogado', 'legado', 'escrever')
        (tentativa,) = [p for p in self.journal.iterdir() if p.is_dir()]
        intencao = (tentativa / 'intencao.json').read_bytes()
        fim = tentativa / 'desfecho.json'
        s = self.estado()
        assert not fim.exists() and s['Intencao'] == sha(intencao) and s['EfeitosGo'] == 1
        assert novo.stdin is not None
        novo.stdin.write(b'!')
        novo.stdin.flush()
        self.terminar(novo, 137)
        self.verificar('trava_livre', 'sondar')
        assert not fim.exists()
        self.verificar('revogado', 'legado', 'escrever')
        print('exclusão no mesmo inode: comprovada nos dois sentidos; SIGKILL após intenção e efeito, antes do desfecho', flush=True)

        assert admin.stdin is not None
        admin.stdin.close()
        self.terminar(admin)
        self.verificar('autoridade_recusada', 'novo', 'aplicar')
        assert not fim.exists() and self.estado() == s
        admin = self.iniciar('autoridade')
        self.linha(admin, 'pronta')
        assert self.estado() == s
        self.verificar('revogado', 'legado', 'escrever')
        self.verificar('journal_pendente', 'novo', 'aplicar')
        self.verificar('operacao_incerta', 'novo', 'retomar-divergente')
        self.verificar('recusado', 'admin', 'selar')
        assert not fim.exists() and self.estado() == s
        self.verificar('confirmado', 'novo', 'retomar')
        evidencia = json.loads(fim.read_bytes())['evidencia']
        assert evidencia == {'intencaoSha256': sha(intencao), 'desfecho': 'aplicado',
                             'provaSha256': sha(f'{self.alvo}:efeito-concluido:{sha(intencao)}'.encode())}
        self.verificar('selado', 'admin', 'selar')
        self.verificar('1 false', 'retrato')
        print('reinício: revogação persistiu; retomada recusou prova divergente e encerrou sem reaplicar', flush=True)

        # Repõe um prefixo válido no mesmo journal: sem trocar o inode nem a âncora.
        completa = self.inventario()
        s = self.estado()
        desfecho = fim.read_bytes()
        assert s['Piso'] == completa
        fim.rename(self.raiz / 'desfecho-preservado.json')
        try:
            assert self.identidade(self.journal) == self.fisica_journal
            assert (tentativa / 'intencao.json').read_bytes() == intencao
            assert self.inventario() != completa
            self.verificar('0 true', 'retrato')
            self.verificar('autoridade_recusada', 'novo', 'retomar')
            self.verificar('autoridade_recusada', 'novo', 'aplicar')
            assert not fim.exists() and self.estado() == s
        finally:
            (self.raiz / 'desfecho-preservado.json').rename(fim)
        self.verificar('revogado', 'legado', 'escrever')
        assert fim.read_bytes() == desfecho and self.inventario() == completa
        assert self.identidade(self.lock) == self.fisica and self.lock.read_bytes() == b''
        assert self.estado()['Legados'] == self.estado()['EfeitosGo'] == 1
        if origem:
            assert admin.stdin is not None
            admin.stdin.close()
            self.terminar(admin)
            self.recusar_backup()
            admin = self.iniciar('autoridade')
            self.linha(admin, 'pronta')
            self.recusar_revisao_divergente()
            self.recusar_backup(geracao='outra')
            self.recusar_backup(modo='manual')
            print('backup recusado sem autoridade, com revisão ou geração não cadastrada e em modo manual; sem intenção nem artefatos', flush=True)
            admin = self.ensaiar_backup(origem, admin, completa)
        print(f"continuidade: prefixo válido recusado no mesmo inode; 1 efeito Go, 1 escrita legada (antes do corte); intenção {sha(intencao)}", flush=True)
        assert admin.stdin is not None
        admin.stdin.close()
        self.terminar(admin)


    def ensaiar_backup(self, origem, admin, prefixo):
        resultado = self.supervisor(0, 'backup_confirmado', 'backup', 'agendado')['conjunto']
        base, recibo = resultado['base'], resultado['reciboSha256']
        (nova,) = {p.split('/')[0] for p in self.inventario().keys() - prefixo.keys()}
        tentativa = self.journal / nova
        intencao = sha((tentativa / 'intencao.json').read_bytes())
        evidencia = json.loads((tentativa / 'desfecho.json').read_bytes())['evidencia']
        assert evidencia == {'intencaoSha256': intencao, 'desfecho': 'aplicado', 'provaSha256': recibo}
        assert sha((self.raiz / 'backup' / base / f'{base}.confirmado.json').read_bytes()) == recibo
        self.verificar('backup_selado', 'admin', 'selar-backup')
        assert self.estado()['Piso'] == self.inventario()
        assert admin.stdin is not None
        admin.stdin.close()
        self.terminar(admin)
        admin = self.iniciar('autoridade')
        self.linha(admin, 'pronta')
        assert origem.stdin is not None
        origem.stdin.write((base + '\n').encode())
        origem.stdin.flush()
        self.linha(origem, 'testemunha_confirmada')
        backup = self.inventario_backup()
        completa = self.inventario()
        self.supervisor(0, 'encerrada_no_dia', 'backup', 'agendado')
        assert self.inventario() == completa and self.inventario_backup() == backup
        tentativa.rename(self.raiz / 'tentativa-preservada')
        try:
            assert self.inventario() == prefixo and self.identidade(self.journal) == self.fisica_journal
            status = self.supervisor(0, 'retrato_sem_autoridade', 'status')
            assert status['journal'] == {'encerradas': 1, 'pendente': False}
            self.supervisor(3, 'autoridade_nao_comprovada', 'backup', 'agendado')
            assert self.inventario() == prefixo and self.estado()['Piso'] == completa
            assert backup == self.inventario_backup()
        finally:
            (self.raiz / 'tentativa-preservada').rename(tentativa)
        status = self.supervisor(0, 'retrato_sem_autoridade', 'status')
        assert status['journal'] == {'encerradas': 2, 'pendente': False}
        origem.stdin.close()
        self.linha(origem, 'PASS')
        self.terminar(origem)
        print('backup one-shot: recibo e testemunha PG17/GPG confirmados; prefixo anterior recusado sem novo efeito', flush=True)
        return admin

    def inventario_backup(self):
        return {p.relative_to(self.raiz).as_posix(): sha(p.read_bytes())
                for p in (self.raiz / 'backup').rglob('*') if p.is_file()}


if __name__ == '__main__':
    os.umask(0o077)
    raiz = Path(sys.argv[1]).resolve(strict=True)
    assert os.getuid() == os.geteuid() != 0 and raiz.stat().st_uid == os.geteuid()
    assert (raiz.stat().st_mode & 0o777) == 0o700
    assert len(sys.argv) in (2, 3)
    rootfs = Path(sys.argv[2]).resolve(strict=True) if len(sys.argv) == 3 else None
    if rootfs:
        assert raiz.parent in rootfs.parents and not rootfs.is_relative_to(raiz)
        assert rootfs.stat().st_uid == os.geteuid()
        for pasta in ('usr', 'etc', 'gpg-projetado'):
            projetada = rootfs / pasta
            if pasta != 'gpg-projetado' or projetada.exists() or projetada.is_symlink():
                assert projetada.is_dir() and not projetada.is_symlink()
        assert not (rootfs / 'etc' / 'frequenciapp').exists()
    rodada = Rodada(raiz, rootfs)
    try:
        rodada.ensaiar()
    finally:
        rodada.fechar()

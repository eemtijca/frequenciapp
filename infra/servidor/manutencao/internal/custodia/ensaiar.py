#!/usr/bin/python3
# Verifica isolamento, durabilidade e vínculo do pin com atores em processos distintos.
import copy
import fcntl
import hashlib
import json
import os
from pathlib import Path
import select
import socket
import subprocess
import sys


def sha(dados):
    return hashlib.sha256(dados).hexdigest()


def json_bytes(objeto):
    return json.dumps(objeto, sort_keys=True, separators=(',', ':')).encode()


class Rodada:
    def __init__(self, raiz, ensaio_retido=None):
        self.raiz = raiz
        self.ensaio_retido = ensaio_retido
        self.cofre = raiz / 'cofre'
        self.origem = raiz / 'origem'
        self.journal = raiz / 'journal'
        self.trava = raiz / 'trava'
        self.fonte = raiz / 'fonte-confiavel.json'
        self.cofre.mkdir(mode=0o700)
        self.origem.mkdir(mode=0o700)

    def comando(self, papel, acao):
        assert papel in ('executor', 'custodiante')
        custodiante = papel == 'custodiante'
        projecao = []
        if acao.startswith('confirmar'):
            projecao = ['--ro-bind', str(self.trava), '/trava',
                        '--ro-bind', str(self.fonte), '/fonte-confiavel.json',
                        '--bind' if acao == 'confirmar-journal-gravavel' else '--ro-bind', str(self.journal), '/journal']
        return ['/usr/bin/setpriv', '--no-new-privs', '/usr/bin/bwrap', '--unshare-all',
                '--unshare-user', '--disable-userns', '--cap-drop', 'ALL', '--clearenv',
                '--die-with-parent', '--new-session', '--proc', '/proc', '--dev', '/dev',
                '--ro-bind', str(self.raiz / 'ator'), '/ator',
                '--bind' if custodiante else '--ro-bind', str(self.cofre), '/cofre',
                '--ro-bind' if custodiante else '--bind', str(self.origem), '/origem',
                *projecao, '--chdir', '/', '/ator', acao]

    def chamar(self, papel, acao, pedido, esperado):
        p = subprocess.run(self.comando(papel, acao), input=json_bytes(pedido),
                           capture_output=True, env={}, cwd='/', timeout=6)
        if esperado is None:
            assert p.returncode == 1 and not p.stdout and p.stderr.strip() in (
                'Vínculo de custódia inválido.'.encode(),
                'Custódia ausente, divergente ou indisponível.'.encode(),
                'journal do motor inválido ou indisponível'.encode(),
                'trava operacional inválida'.encode(),
                'outra operação detém a trava operacional'.encode(),
            ), (papel, acao, p.returncode, p.stdout, p.stderr)
        else:
            assert (p.returncode, p.stdout, p.stderr) == (0, (esperado + '\n').encode(), b''), (
                papel, acao, p.returncode, p.stdout, p.stderr)

    def interromper(self, papel, acao, pedido, marco):
        p = subprocess.Popen(self.comando(papel, acao), stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE, env={}, cwd='/', bufsize=0)
        entrada, saida = p.stdin, p.stdout
        assert entrada is not None and saida is not None
        try:
            entrada.write(json_bytes(pedido) + b'\n')
            assert select.select([saida], [], [], 6)[0], 'marco de interrupção ausente'
            assert saida.readline() == (marco + '\n').encode()
            resto, _ = p.communicate(input=b'!', timeout=6)
            assert p.returncode == 137 and resto == b'', (p.returncode, resto)
        finally:
            if p.poll() is None:
                p.kill()
                p.wait(timeout=3)
            entrada.close()
            saida.close()

    @staticmethod
    def inventario(pasta):
        return {p.name: (p.stat().st_dev, p.stat().st_ino, sha(p.read_bytes()))
                for p in pasta.iterdir()}

    def descritor_projetado(self, trava, travar):
        codigo = """
import fcntl, os, socket, sys
f = os.open('/trava/' + sys.argv[2], os.O_RDONLY)
if sys.argv[3] == '1':
    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
with socket.socket(fileno=int(sys.argv[1])) as c:
    socket.send_fds(c, [b'T'], [f])
"""
        pai, filho = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        with pai, filho:
            subprocess.run(['/usr/bin/bwrap', '--unshare-all', '--clearenv', '--die-with-parent',
                            '--cap-drop', 'ALL', '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib',
                            '--symlink', 'usr/lib64', '/lib64', '--ro-bind', str(self.trava), '/trava',
                            '/usr/bin/python3', '-I', '-c', codigo, str(filho.fileno()), trava.name, str(int(travar))],
                           pass_fds=(filho.fileno(),), check=True, timeout=6, env={})
            pai.settimeout(2)
            mensagem, fds, flags, _ = socket.recv_fds(pai, 1, 1, socket.MSG_CMSG_CLOEXEC)
            assert mensagem == b'T' and len(fds) == 1 and not flags & socket.MSG_CTRUNC
            return fds[0]

    def confirmar_retido(self, fd, fonte, p):
        v = dict(p['Vinculo'], IntencaoSHA256='')
        quadro = dict(Acao='terminal', Vinculo=v, Origem=dict(Socket='', Porta=0, Usuario='', Nome='', Cluster='', Senha=''),
                      Conjunto=dict(base='', reciboSha256=''), Alvo='', Destinatario='', Destino='', Catalogo='',
                      Fonte=dict(Alvo=fonte['Alvo'], RaizTrava='', RaizJournal='', AncoraSHA256=fonte['AncoraSHA256'],
                                 Journal=fonte['Journal'], Trava=fonte['Trava']),
                      Operacao=p['Operacao'], Plano=p['Plano'], Intencao=p['Vinculo']['IntencaoSHA256'])
        cmd = self.comando('custodiante', 'confirmar')[:-2]
        cmd += ['--ro-bind', str(self.ensaio_retido), '/ensaio', '--ro-bind', '/usr', '/usr',
                '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
                '--setenv', 'FA_QA_CUSTODIA_PRIMEIRO_PAI', '1', '--remount-ro', '/',
                '/usr/bin/bash', '-ec', 'exec 3<&"$1"; exec /ensaio -test.run=^TestCustodianteRodadaPrimeiroPai$',
                'bash', str(fd)]
        return subprocess.run(cmd, input=json.dumps(quadro, separators=(',', ':')).encode(), pass_fds=(fd,), capture_output=True, timeout=6, env={})

    def provar_recibo_retido(self, trava, fonte, p, slot, esperado):
        f = self.descritor_projetado(trava, True)
        outro = self.descritor_projetado(trava, False)
        try:
            antes = self.inventario(slot)
            self.chamar('custodiante', 'confirmar', p, None)  # Outra abertura disputa e perde.
            r = self.confirmar_retido(outro, fonte, p)
            assert r.returncode == 1 and b'descritor operacional recusado' in r.stdout, (r.returncode, r.stdout, r.stderr)
            divergente = dict(p, Plano=sha(b'plano divergente'))
            r = self.confirmar_retido(f, fonte, divergente)
            assert r.returncode == 1 and b'journal do terminal recusado' in r.stdout, (r.returncode, r.stdout, r.stderr)
            assert self.inventario(slot) == antes
            r = self.confirmar_retido(f, fonte, p)
            corpo, separador, fim = r.stdout.partition(b'\nPASS\n')
            assert (r.returncode, separador, fim, r.stderr) == (0, b'\nPASS\n', b'', b''), (r.returncode, r.stdout, r.stderr)
            assert json.loads(corpo) == esperado
            final = self.inventario(slot)
            assert set(final) == {*antes, 'conclusao.json'} and all(final[n] == antes[n] for n in antes)
            self.chamar('custodiante', 'confirmar', p, None)  # O recibo não libera o flock.
            r2 = self.confirmar_retido(f, fonte, p)
            assert (r2.returncode, r2.stdout, r2.stderr) == (0, r.stdout, b'')
            assert self.inventario(slot) == final
        finally:
            os.close(outro)
            os.close(f)
        self.chamar('custodiante', 'confirmar', p, json.dumps(esperado, separators=(',', ':')))
        print('recibo sob flock retido: descrição exata aceita, outra abertura e plano divergente recusados', flush=True)

    def confirmar_terminal(self, vinculo, fonte_original):
        self.trava.mkdir(mode=0o700)
        self.journal.mkdir(mode=0o700)
        v = copy.deepcopy(vinculo)
        trava = self.trava / ('operacoes-' + v['Alvo'] + '.lock')
        trava.touch(mode=0o600)
        ancora = b'a' * 32
        (self.journal / 'ancora-qualificacao').write_bytes(ancora)
        operacao = '929e0621-f6b0-46c2-9df8-5a95a6d62141'
        pasta = self.journal / operacao
        pasta.mkdir(mode=0o700)
        plano = sha(b'plano de ensaio')
        em = '2026-01-01T03:00:00Z'

        def canonico(valor):
            return json.dumps(valor, separators=(',', ':')).encode() + b'\n'

        backup = dict(base=v['Manifesto']['Base'], reciboSha256=v['ReciboSHA256'],
                      dumpSha256=v['Manifesto']['Membros'][0]['SHA256'], testemunhoSha256=sha(b'testemunho'))
        dados = dict(versao=1, operacao=operacao, alvo=v['Alvo'],
                     pedido=dict(acao='atualizar-com-migracao', planoSha256=plano), em=em,
                     qualificacao=dict(epoca=1, sequencia=1, manifestoSha256=sha(b'qualificacao'), anteriorSha256=sha(ancora)),
                     backup=backup)
        intencao = canonico(dados)
        (pasta / 'intencao.json').write_bytes(intencao)
        v['IntencaoSHA256'] = sha(intencao)
        d = dict(IntencaoSHA256=v['IntencaoSHA256'], Situacao='aplicado', ProvaSHA256=sha(b'prova no journal'))

        def identidade(caminho):
            s = caminho.stat()
            return dict(Dev=s.st_dev, Ino=s.st_ino)

        p = dict(Vinculo=v, Desfecho=d, Operacao=operacao, Plano=plano)
        fonte = dict(Alvo=v['Alvo'], AncoraSHA256=sha(ancora), Journal=identidade(self.journal), Trava=identidade(trava))
        self.fonte.write_bytes(json_bytes(fonte))
        for nome, conteudo in fonte_original.items():
            (self.origem / nome).write_bytes(conteudo)
        self.chamar('custodiante', 'fixar', p, 'fixado')
        slot = self.cofre / v['IntencaoSHA256']
        fixado = self.inventario(slot)
        self.chamar('custodiante', 'confirmar', p, None)  # Pendente, mesmo com desfecho no pedido.
        fim = pasta / 'desfecho.json'
        fim.write_bytes(b'{"versao":1')
        self.chamar('custodiante', 'confirmar', p, None)
        evidencia = dict(intencaoSha256=v['IntencaoSHA256'], desfecho='sem-efeito', provaSha256=d['ProvaSHA256'])
        conclusao = dict(versao=1, evidencia=evidencia, em=em)
        fim.write_bytes(canonico(conclusao))
        self.chamar('custodiante', 'confirmar', p, None)
        evidencia['desfecho'] = 'aplicado'
        fim.write_bytes(canonico(conclusao))
        for alterar in (lambda x: x.update(Plano=sha(b'outro plano')),
                        lambda x: x.update(Operacao='7c0793c8-0c0e-4cfd-b422-460c8e6b39b2'),
                        lambda x: x['Vinculo'].update(IntencaoSHA256=sha(b'outra intencao'))):
            outro = copy.deepcopy(p)
            alterar(outro)
            self.chamar('custodiante', 'confirmar', outro, None)
        for campo, valor in [('AncoraSHA256', sha(b'outra ancora')), ('Journal', {'Ino': 1}), ('Trava', {'Ino': 1})]:
            self.fonte.write_bytes(json_bytes(dict(fonte, **{campo: valor})))
            self.chamar('custodiante', 'confirmar', p, None)
        self.fonte.write_bytes(json_bytes(fonte))
        with trava.open('rb') as f:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.chamar('custodiante', 'confirmar', p, None)
        self.chamar('custodiante', 'confirmar-journal-gravavel', p, None)
        self.chamar('executor', 'confirmar', p, None)
        # Controle com registros completos e pin no slot exato, divergentes
        # somente na ação ou na identidade do backup persistido no journal.
        for outra_intencao in (dict(dados, pedido=dict(acao='migrar', planoSha256=plano)),
                               dict(dados, backup=dict(backup, dumpSha256=sha(b'outro dump')))):
            b = canonico(outra_intencao)
            (pasta / 'intencao.json').write_bytes(b)
            fim.write_bytes(canonico(dict(conclusao, evidencia=dict(evidencia, intencaoSha256=sha(b)))))
            outro = dict(p, Vinculo=dict(v, IntencaoSHA256=sha(b)))
            self.chamar('custodiante', 'fixar', outro, 'fixado')
            outro_slot = self.cofre / sha(b)
            anterior = self.inventario(outro_slot)
            self.chamar('custodiante', 'confirmar', outro, None)
            assert self.inventario(outro_slot) == anterior
        (pasta / 'intencao.json').write_bytes(intencao)
        fim.write_bytes(canonico(conclusao))
        residuo = slot / '.conclusao.json'
        residuo.write_bytes(b'parcial')
        self.chamar('custodiante', 'confirmar', p, None)
        assert residuo.read_bytes() == b'parcial'
        residuo.unlink()  # Retira apenas a corrupção criada pela própria fixture.
        assert self.inventario(slot) == fixado
        journal = self.inventario(pasta)
        outro = dict(p, Desfecho=dict(d, ProvaSHA256=sha(b'campo nao confiavel entregue pelo executor')),
                     Fonte={'AncoraSHA256': sha(b'outro campo nao confiavel')})
        if self.ensaio_retido is not None:
            self.provar_recibo_retido(trava, fonte, p, slot, dict(Operacao=operacao, PlanoSHA256=plano,
                                                                RegistroSHA256=sha(fim.read_bytes()), Desfecho=d))
        else:
            self.interromper('custodiante', 'confirmar-interromper', outro, 'confirmado')
        final = self.inventario(slot)
        assert set(final) == {*fixado, 'conclusao.json'} and all(final[n] == fixado[n] for n in fixado)
        recibo = json.loads((slot / 'conclusao.json').read_bytes())
        assert recibo == dict(Versao=2, Vinculo=v, Terminal=dict(Operacao=operacao, PlanoSHA256=plano,
                                                                 RegistroSHA256=sha(fim.read_bytes()), Desfecho=d))
        self.chamar('custodiante', 'confirmar', p, canonico(recibo['Terminal']).decode().rstrip('\n'))
        self.chamar('executor', 'consultar', p, 'encerrado')
        assert self.inventario(pasta) == journal
        evidencia['provaSha256'] = sha(b'desfecho divergente')
        fim.write_bytes(canonico(conclusao))
        self.chamar('custodiante', 'confirmar', p, None)
        assert self.inventario(slot) == final
        print('recibo terminal: repetição sem escrita, fonte protegida e backup preservado', flush=True)

    def ensaiar(self):
        base = 'frequenciapp-20260101T030000Z-a102beef'
        arquivos = {}
        for nome, dados in ((base + '.dump.age', os.urandom(384 << 10)),
                            (base + '-ambiente.env.age', os.urandom(512))):
            arquivos[nome] = dados
            arquivos[nome + '.sha256'] = f'{sha(dados)}  {nome}\n'.encode()
        recibo = base + '.confirmado.json'
        arquivos[recibo] = json_bytes({'versao': 1, 'base': base, 'artefatos': [
            {'nome': nome, 'sha256': sha(dados)} for nome, dados in arquivos.items()]})
        for nome, dados in arquivos.items():
            (self.origem / nome).write_bytes(dados)
        membros = [{'Nome': nome, 'SHA256': sha(dados), 'Bytes': len(dados)}
                   for nome, dados in arquivos.items()]
        intencao = sha(b'intencao original de ensaio')
        v = {'Alvo': sha(b'alvo de ensaio'), 'IntencaoSHA256': intencao,
             'ReciboSHA256': sha(arquivos[recibo]),
             'Manifesto': {'Base': base, 'Destino': 'qa:custodia', 'Membros': membros}}
        d = {'IntencaoSHA256': intencao, 'Situacao': 'aplicado',
             'ProvaSHA256': sha(b'prova sintetica vinculada:' + intencao.encode())}
        pedido = {'Vinculo': v, 'Desfecho': d}
        pasta = self.cofre / intencao
        self.chamar('executor', 'consultar', pedido, None)
        self.chamar('executor', 'fixar', pedido, None)
        assert not pasta.exists()
        self.interromper('custodiante', 'fixar-interromper', pedido, 'fixado')
        fixa = self.inventario(pasta)
        fonte = self.inventario(self.origem)
        assert set(fixa) == {*arquivos, 'fixacao.json'}
        assert all(fixa[m][2] == fonte[m][2] and fixa[m][:2] != fonte[m][:2] for m in arquivos)
        self.chamar('custodiante', 'fixar', pedido, None)
        self.interromper('executor', 'consultar-interromper', pedido, 'pendente')
        self.chamar('executor', 'sondar-escrita', pedido, 'somente-leitura')
        assert self.inventario(self.origem) != fonte
        self.chamar('executor', 'concluir', pedido, None)
        assert self.inventario(pasta) == fixa
        self.chamar('executor', 'consultar', pedido, 'pendente')
        print('cópia independente: cinco membros e pin sobreviveram a SIGKILL; origem alterável, custódia sem escrita', flush=True)

        for campo in ('Alvo', 'IntencaoSHA256', 'ReciboSHA256', 'Destino'):
            outro = copy.deepcopy(pedido)
            if campo == 'Destino':
                outro['Vinculo']['Manifesto'][campo] = 'qa:outro'
            else:
                outro['Vinculo'][campo] = sha(campo.encode())
                if campo == 'ReciboSHA256':
                    outro['Vinculo']['Manifesto']['Membros'][-1]['SHA256'] = outro['Vinculo'][campo]
            self.chamar('executor', 'consultar', outro, None)
        outro = copy.deepcopy(pedido)
        outro['Desfecho']['IntencaoSHA256'] = sha(b'outra intencao')
        self.chamar('custodiante', 'concluir', outro, None)
        outro['Desfecho']['IntencaoSHA256'] = intencao
        outro['Desfecho']['Situacao'] = 'incerto'
        self.chamar('custodiante', 'concluir', outro, None)
        self.chamar('executor', 'consultar', pedido, 'pendente')

        # Controles de falha deliberada do armazenamento, fora dos atores: use
        # troca de nome para preservar o inode válido e injete um membro por vez.
        for nome in arquivos:
            membro = pasta / nome
            temporario = self.raiz / 'membro-preservado'
            membro.rename(temporario)
            try:
                self.chamar('executor', 'consultar', pedido, None)
                membro.write_bytes(b'x' * len(arquivos[nome]))
                self.chamar('executor', 'consultar', pedido, None)
                self.chamar('custodiante', 'concluir', pedido, None)
                assert not (pasta / 'conclusao.json').exists()
            finally:
                temporario.replace(membro)
        self.chamar('executor', 'consultar', pedido, 'pendente')
        self.chamar('custodiante', 'concluir', pedido, 'encerrado')
        final = self.inventario(pasta)
        assert set(final) == {*fixa, 'conclusao.json'} and all(final[n] == fixa[n] for n in fixa)
        self.chamar('custodiante', 'concluir', pedido, None)
        outro = copy.deepcopy(pedido)
        outro['Desfecho']['ProvaSHA256'] = sha(b'substituicao')
        self.chamar('custodiante', 'concluir', outro, None)
        self.chamar('executor', 'consultar', pedido, 'encerrado')
        assert self.inventario(pasta) == final
        print('vínculo: recusados alvo, destino, recibo e intenção trocados, estado incerto e falta ou alteração de cada membro', flush=True)
        print('desfecho: publicado uma só vez, relido por outro processo, com membros e pin preservados', flush=True)

        parcial = copy.deepcopy(pedido)
        parcial['Vinculo']['IntencaoSHA256'] = sha(b'intencao com origem corrompida')
        parcial['Desfecho']['IntencaoSHA256'] = parcial['Vinculo']['IntencaoSHA256']
        # A origem gravável permanece alterada pelo executor. O custodiante não
        # aceita seus bytes e uma nova tentativa não pode reaproveitar o slot.
        self.chamar('custodiante', 'fixar', parcial, None)
        incompleta = self.cofre / parcial['Vinculo']['IntencaoSHA256']
        assert incompleta.is_dir() and not (incompleta / 'fixacao.json').exists()
        self.chamar('executor', 'consultar', parcial, None)
        self.chamar('custodiante', 'concluir', parcial, None)
        (self.origem / membros[0]['Nome']).write_bytes(arquivos[membros[0]['Nome']])
        self.chamar('custodiante', 'fixar', parcial, None)
        self.chamar('executor', 'consultar', parcial, None)
        print('falha parcial: não publica pin, não encerra e não permite reparar ou repetir no mesmo slot', flush=True)
        self.confirmar_terminal(v, arquivos)


if __name__ == '__main__':
    os.umask(0o077)
    raiz = Path(sys.argv[1]).resolve(strict=True)
    assert os.getuid() == os.geteuid() != 0 and raiz.stat().st_uid == os.geteuid()
    assert (raiz.stat().st_mode & 0o777) == 0o700
    assert len(sys.argv) in (2, 3)
    ensaio = Path(sys.argv[2]).resolve(strict=True) if len(sys.argv) == 3 else None
    Rodada(raiz, ensaio).ensaiar()

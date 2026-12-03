#!/usr/bin/python3
# Reutiliza o corte de escritor para qualificar o expurgo apenas em discos sintéticos.
import ctypes
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import time

corte = runpy.run_path(str(Path(__file__).with_name('ensaiar.py')))
Rodada, sha, ao_sair = (corte[nome] for nome in ('Rodada', 'sha', 'ao_sair'))
observacao = runpy.run_path(str(Path(__file__).with_name('observacao-expurgo.py')))
foto, ler, diretorio = (observacao[nome] for nome in ('foto', 'ler', 'diretorio'))
OPERACAO = '00000000-0000-4000-8000-000000000001'
PID_FS_MAGIC = 0x50494446


def identidade_pidfd(fd):
    # Na ABI Linux nativa de fstatfs, f_type é a primeira palavra de struct statfs.
    buf = (ctypes.c_long * 64)()
    libc = ctypes.CDLL(None, use_errno=True)
    libc.fstatfs.argtypes = (ctypes.c_int, ctypes.c_void_p)
    if libc.fstatfs(fd, ctypes.byref(buf)) != 0:
        codigo = ctypes.get_errno()
        raise OSError(codigo, os.strerror(codigo))
    if buf[0] != PID_FS_MAGIC:
        raise RuntimeError('modo --expurgo exige pidfs para identificar o solicitante')
    st = os.fstat(fd)
    return dict(Dispositivo=st.st_dev, Inode=st.st_ino)


def gravar(rodada, destino, valor):
    dados = json.dumps(valor, separators=(',', ':')).encode('ascii') + b'\n'
    rodada.escrever(destino, dados)
    return sha(dados)


def conferir_observacao(raiz):
    pasta = tempfile.TemporaryDirectory(prefix='observacao-', dir=raiz)
    with ao_sair(pasta.cleanup):
        limite = Path(pasta.name)
        fora, alvo = limite / 'fora', limite / 'observada'
        fora.mkdir(mode=0o700)
        alvo.mkdir(mode=0o700)
        canario = fora / 'somente-sintetico'
        Rodada.escrever(canario, b'canario descartavel')
        vinculo = alvo / 'entrada'
        for destino, observar in ((canario, lambda: foto(alvo)), (fora, lambda: foto(vinculo)),
                                  (fora, lambda: ler(vinculo / canario.name))):
            vinculo.symlink_to(destino)
            with ao_sair(vinculo.unlink):
                os.utime(canario, ns=(1, canario.stat().st_mtime_ns))
                try:
                    observar()
                except OSError:
                    assert canario.stat().st_atime_ns == 1, 'leitura do canário fora do perímetro'
                else:
                    raise AssertionError('observacao aceitou vínculo')

        os.mkfifo(vinculo, 0o600)
        try:
            foto(alvo)
        except OSError:
            pass
        else:
            raise AssertionError('observacao aceitou FIFO')
        print('controle verificado: observacao recusou links e FIFO sem leitura externa', flush=True)


class Expurgo(Rodada):
    identidade = staticmethod(observacao['identidade'])

    def __init__(self, raiz, binario):
        raiz.mkdir(mode=0o700)
        super().__init__(raiz, None)
        self.binario = binario
        self.banco = raiz / 'banco'
        self.ref = raiz / 'referencias'
        self.dados = raiz / 'dados'
        self.registro = raiz / 'registro-expurgo'
        self.canal = raiz / 'expurgo-canal'
        pin = self.dados / 'pins' / OPERACAO
        passado = self.dados / 'journal' / OPERACAO
        for pasta in (self.banco, self.registro, self.canal, self.ref / 'recibos', pin, passado):
            pasta.mkdir(mode=0o700, parents=True)
        self.origem = dict(Travas='/trava', Estado='/referencias', Dados='/dados', Banco='/banco',
                           JournalGo='/journal', AncoraGo=sha(self.ancora),
                           Trava=dict(Dev=self.fisica[0], Ino=self.fisica[1]))
        gravar(self, raiz / 'adocao.json', self.origem)
        self.escopo = dict(Alvo=self.alvo, Banco='banco_sintetico', Schema='public', Destino='')
        self.prova = dict(Escopo=self.escopo, SomenteLegado=True, SemPendencias=True,
                          Recibos={}, Pins={}, Journal={}, JournalGo={})
        for dia in range(1, 7):
            base = f'frequenciapp-2020010{dia}T000000Z-00000001'
            em = f'2020-01-0{dia}T00:00:00.000Z'
            nomes = [base + '.dump.age']
            if dia == 4:
                nomes.append(base + '-ambiente.env.age')
            membros = {}
            for nome in nomes:
                dados = ('dados-de-ensaio:' + nome).encode('ascii')
                membros[nome] = dados
                membros[nome + '.sha256'] = f'{sha(dados)}  {nome}\n'.encode('ascii')
            recibo = base + '.confirmado.json'
            objeto = dict(versao=1, base=base, em=em, criptografia='age', destinatario='somente-qa', remoto='',
                          escopo=dict(tipo='schema', alvo=self.alvo, banco=self.escopo['Banco'], schema='public'),
                          etapas=dict(local=True, remotoVerificado=False, recuperacaoExercitada=False),
                          artefatos=[dict(nome=k, sha256=sha(v)) for k, v in membros.items()])
            self.prova['Recibos'][recibo] = gravar(self, self.ref / 'recibos' / recibo, objeto)
            membros[recibo] = ler(self.ref / 'recibos' / recibo)
            for nome, dados in membros.items():
                self.escrever(self.banco / nome, dados)
            ponteiro = dict(em=em, modo='full', criptografia='age', arquivo=nomes[0], sha256=sha(membros[nomes[0]]),
                            schema='public', ambiente='', ambienteSha256='', remoto='', verificadoRemoto=False, recibo=recibo)
            if dia == 1:
                for nome, dados in membros.items():
                    self.escrever(pin / nome, dados)
                gravar(self, pin / 'ponteiro.json', ponteiro)
                membros['ponteiro.json'] = ler(pin / 'ponteiro.json')
                self.prova['Pins'][OPERACAO] = gravar(self, pin / 'pin.json', dict(
                    versao=1, operacao=OPERACAO, alvo=self.alvo,
                    arquivos=[dict(nome=k, sha256=sha(v)) for k, v in membros.items()]))
            elif dia == 2:
                self.prova['PonteiroSHA256'] = gravar(self, self.ref / 'ultimo-backup.json', ponteiro)
            elif dia == 4:
                # Seleção conhecida antes de iniciar o motor: 1 pin, 2 vigente,
                # 5 e 6 no piso, 3 candidato mais antigo. Só 4 pode sair.
                self.conjunto = dict(Base=base, Membros=[dict(Nome=k, SHA256=sha(v)) for k, v in membros.items()])
        self.escrever(self.banco / 'alheio.txt', b'fora do cadastro\n')
        campos = dict(versao=1, operacao=OPERACAO, alvo=self.alvo)
        intencao = gravar(self, passado / 'intencao.json', dict(**campos, acao='atualizar'))
        fim = gravar(self, passado / 'concluida.json', dict(**campos, intencaoSha256=intencao, status=0))
        self.prova['Journal'][OPERACAO] = {'intencao.json': intencao, 'concluida.json': fim}
        self.antes = self.retrato()

    def estado(self):
        return json.loads(ler(self.raiz / 'estado' / 'autoridade.json'))

    def retrato(self):
        return foto(self.banco), foto(self.ref), foto(self.dados), foto(self.journal), foto(self.raiz / 'trava')

    def comando(self, papel, *args, alvo=None):
        cmd = super().comando(papel, *args, alvo=alvo)
        ponto = cmd.index('/ator', cmd.index('--chdir'))
        cmd[cmd.index('--ro-bind') + 1] = str(self.binario)
        extras = []
        if papel in ('autoridade', 'expurgo'):
            for pasta in ('banco', 'referencias', 'dados'):
                modo = '--bind' if papel == 'expurgo' and pasta == 'banco' else '--ro-bind'
                extras += [modo, str(self.raiz / pasta), '/' + pasta]
        if papel == 'autoridade':
            extras += ['--ro-bind', str(self.registro), '/registro-expurgo',
                       '--bind', str(self.canal), '/expurgo-canal']
        if papel == 'expurgo':
            extras += ['--ro-bind', str(self.raiz / 'adocao.json'), '/adocao.json',
                       '--ro-bind', str(self.raiz / 'trava'), '/trava',
                       '--bind', str(self.journal), '/journal']
            # Canal próprio, sem as ações mutantes do broker sintético original.
            cmd[cmd.index(str(self.raiz / 'expurgo'))] = str(self.canal)
        return cmd[:ponto] + extras + cmd[ponto:]

    @staticmethod
    def liberar(proc):
        proc.stdin.write(b'!')
        proc.stdin.flush()

    def executor(self, modo='normal', cadastrar=False, adotar=True, liberar=True):
        r, w = os.pipe()
        with os.fdopen(r) as info:
            with ao_sair(lambda: os.close(w)):
                cmd = self.comando('expurgo', modo)
                cmd[3:3] = ['--info-fd', str(w), '--as-pid-1']
                proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        env={}, cwd='/', bufsize=0, pass_fds=(w,))
                self.atores.append(proc)
            pid = json.load(info)['child-pid']
        self.linha(proc, 'executor_pronto')
        proc.pidfd = os.pidfd_open(pid)
        proc.identidade_pidfd = identidade_pidfd(proc.pidfd)
        if adotar:
            with diretorio(self.registro) as registro:
                temporario = 'solicitante-temporario.json'
                fd = os.open(temporario, os.O_WRONLY | os.O_EXCL | os.O_CREAT | os.O_NOFOLLOW, 0o600, dir_fd=registro)
                with os.fdopen(fd, 'w') as arq:
                    json.dump(proc.identidade_pidfd, arq)
                os.replace(temporario, 'solicitante.json', src_dir_fd=registro, dst_dir_fd=registro)
        if cadastrar:
            # Leitura no host pelo provisionador, não por resposta do executor.
            linhas = Path(f'/proc/{pid}/mountinfo').read_text().splitlines()
            (entrada,) = [linha.split() for linha in linhas if linha.split()[4] == '/banco']
            assert 'rw' in entrada[5].split(',')
            montagem = int(entrada[0])

            def id_plano(p):
                dev, ino = self.identidade(p)
                assert f'{os.major(dev)}:{os.minor(dev)}' == entrada[2]
                return dict(Dev=dev, Inode=ino, Montagem=montagem)

            gravar(self, self.registro / 'adocao.json', dict(
                Origem=self.origem, Prova=self.prova, Raiz=id_plano(self.banco), Conjunto=self.conjunto,
                Inodes=[id_plano(self.banco / m['Nome']) for m in self.conjunto['Membros']]))
            self.verificar('registrado', 'admin', 'registrar-expurgo')
        if liberar:
            self.liberar(proc)
        return proc

    def executar(self, resultado, modo='normal', cadastrar=False):
        p = self.executor(modo, cadastrar)
        self.linha(p, resultado)
        self.terminar(p)

    def cortar(self, completo):
        if completo:
            self.executar('autoridade_recusada')  # socket ausente
        admin = self.iniciar('autoridade', 'inicializar')
        self.linha(admin, 'pronta')
        if completo:
            self.verificar('escrito', 'legado', 'escrever')
            self.verificar('recusado', 'legado', 'registrar-expurgo')
            self.executar('autoridade_recusada')
            legado = self.iniciar('arvore')
            self.linha(legado, 'pai_trancado')
            self.linha(legado, 'filho_em_curso')
            self.executar('trava_ocupada')
        self.verificar('revogado', 'admin', 'revogar')
        if completo:
            (self.raiz / 'sinais' / 'pai_sai').touch()
            self.linha(legado, 'pai_saiu')
            self.verificar('trava_livre', 'sondar')
            self.verificar('em_curso', 'admin', 'estado')
            self.executar('autoridade_recusada')
            self.verificar('revogado', 'legado', 'escrever')
            (self.raiz / 'sinais' / 'filho_escreve').touch()
            self.linha(legado, 'filho_revogado')
            limite = time.monotonic() + 3
            while self.estado()['EmCurso'] and time.monotonic() < limite:
                time.sleep(0.01)
            self.verificar('drenado', 'admin', 'estado')
            (self.raiz / 'sinais' / 'filho_colhido').touch()
            self.terminar(legado)
            self.executar('autoridade_recusada')
            assert self.estado()['Legados'] == 1
        self.verificar('resolvido', 'admin', 'resolver-legado')
        assert self.retrato() == self.antes
        return admin

    def validar_resultado(self, modo):
        banco, ref, dados, _, trava = self.antes
        assert foto(self.ref) == ref and foto(self.dados) == dados and foto(self.raiz / 'trava') == trava
        nomes = [m['Nome'] for m in self.conjunto['Membros']]
        historico = self.prova['JournalGo']
        journal_atual = foto(self.journal)
        tentativas = [self.journal / n for n, meta in journal_atual.items()
                      if '/' not in n and meta[3] is None and n not in historico]
        for nome, arquivos in historico.items():
            assert foto(self.journal / nome) == {
                n.split('/')[1]: meta for n, meta in self.antes[3].items() if n.startswith(nome + '/')}
            assert {n: meta[3] for n, meta in foto(self.journal / nome).items()} == arquivos
        if modo in ('plano', 'etapa', 'escopo', 'pausa-intencao') or modo.startswith('extra-'):
            assert self.retrato() == self.antes
            return
        (t,) = tentativas
        fim = t / 'desfecho.json'
        esperado = dict(banco)
        if modo in ('normal', 'pausa-desfecho', 'pausa-parcial'):
            for nome in nomes:
                esperado.pop(nome)
        atual = foto(self.banco)
        if modo in ('membro', 'pausa-parcial'):
            q = f'.retencao-{t.name}'
            assert atual.pop(q)[3] is None
            if modo == 'pausa-parcial':
                for nome in nomes[1:]:
                    assert atual.pop(f'{q}/{nome}') == banco[nome]
        assert atual == esperado
        if modo == 'normal':
            self.verificar(f'{len(historico) + 1} false', 'retrato')
            e = json.loads(ler(fim))['evidencia']
            b = ler(t / 'intencao.json')
            plano = json.loads(b)['pedido']['planoSha256']
            assert e == dict(intencaoSha256=sha(b), desfecho='aplicado',
                             provaSha256=sha(f'{sha(b)}:{plano}:plano-ausente-da-raiz-e-da-quarentena'.encode()))
        else:
            self.verificar('0 true', 'retrato')
            assert f'{t.name}/desfecho.json' not in journal_atual
            antes = self.retrato()
            self.executar('autoridade_recusada')  # Piso externo não incluiu a pendência.
            assert self.retrato() == antes

    def ensaiar_expurgo(self, modo):
        extras = {'extra-recibo': self.ref / 'recibos', 'extra-pin': self.dados / 'pins' / OPERACAO,
                  'extra-journal': self.dados / 'journal' / OPERACAO}
        admin = self.cortar(modo == 'normal')
        if modo == 'normal':
            # Gera um desfecho válido fora do expurgo pelo broker original.
            self.executar('expurgo_recusado registro_indisponivel')
            assert self.retrato() == self.antes
            self.verificar('confirmado', 'novo', 'aplicar')
            self.verificar('selado', 'admin', 'selar')
            (historico,) = [self.journal / n for n, meta in foto(self.journal).items()
                            if '/' not in n and meta[3] is None]
            self.prova['JournalGo'][historico.name] = foto_hashes = {
                n: meta[3] for n, meta in foto(historico).items()}
            assert self.estado()['Piso'] == {
                'ancora-qualificacao': sha(self.ancora),
                **{f'{historico.name}/{n}': h for n, h in foto_hashes.items()}}
            self.antes = self.retrato()
            id_journal = self.identidade(self.journal)
            fora = self.raiz / 'historico-preservado'
            with diretorio(self.journal) as journal_fd, diretorio(self.raiz) as raiz_fd:
                os.rename(historico.name, fora.name, src_dir_fd=journal_fd, dst_dir_fd=raiz_fd)

            def restaurar():
                with diretorio(self.journal) as journal_fd, diretorio(self.raiz) as raiz_fd:
                    os.rename(fora.name, historico.name, src_dir_fd=raiz_fd, dst_dir_fd=journal_fd)

            with ao_sair(restaurar):
                self.verificar('0 false', 'retrato')
                prefixo = self.retrato()
                self.executar('recusado piso', 'provar-posse')
                assert self.retrato() == prefixo and self.identidade(self.journal) == id_journal
            assert self.retrato() == self.antes
            print('controle verificado: prefixo Go válido recusado no mesmo inode', flush=True)
        if modo == 'normal':
            antes = self.retrato()
            outro = self.iniciar('sondar', 'reter-expurgo')
            self.linha(outro, 'trava_retida')
            self.verificar('trava_ocupada', 'sondar')
            self.executar('recusado posse_trava', 'posse-ausente')
            self.executar('recusado posse_trava', 'posse-divergente')
            self.liberar(outro)
            self.terminar(outro)
            self.verificar('trava_livre', 'sondar')
            adotado = self.executor('provar-posse', liberar=False)
            estranho = self.executor('provar-posse', adotar=False, liberar=False)
            assert adotado.poll() is None and estranho.poll() is None
            assert adotado.identidade_pidfd != estranho.identidade_pidfd
            self.liberar(estranho)
            self.linha(estranho, 'recusado solicitante')
            self.terminar(estranho)
            self.verificar('trava_livre', 'sondar')
            self.liberar(adotado)
            self.linha(adotado, 'autorizado')
            self.terminar(adotado)
            print('controle verificado: pares vivos distintos em pidfs, só o cadastrado foi aceito', flush=True)
            assert self.retrato() == antes
            print('controle verificado: ocupação por terceiro não comprova posse do solicitante', flush=True)
            piso = self.estado()['Piso']
            with diretorio(self.journal) as fd:
                os.mkdir(OPERACAO, mode=0o700, dir_fd=fd)
                with ao_sair(lambda: os.rmdir(OPERACAO, dir_fd=fd)):
                    com_tentativa_vazia = self.retrato()
                    self.executar('recusado journal_ilegivel', 'provar-posse')
                    assert self.retrato() == com_tentativa_vazia and self.estado()['Piso'] == piso
            assert self.retrato() == antes
            print('controle verificado: tentativa vazia recusada pelo guardião sem alterar o piso', flush=True)
        if modo in extras:
            p = self.executor(cadastrar=True, liberar=False)
            extra = extras[modo] / 'entrada-extra.json'
            self.escrever(extra, b'{}\n')
            with ao_sair(extra.unlink):
                antes = self.retrato()
                self.liberar(p)
                self.linha(p, 'expurgo_recusado inventario_ou_piso')
                self.terminar(p)
                assert self.retrato() == antes
        elif modo.startswith('pausa-'):
            p = self.executor(modo, cadastrar=True)
            self.linha(p, 'fronteira_suspensa')
            self.verificar('trava_ocupada', 'sondar')
            self.verificar('trava_ocupada', 'novo', 'aplicar')
            self.verificar('revogado', 'legado', 'escrever')
            acao = 'suspender-manutencao' if modo == 'pausa-parcial' else 'suspender-expurgo'
            self.verificar('suspenso', 'admin', acao)
            self.liberar(p)
            self.linha(p, ('expurgo_recusado' if modo == 'pausa-intencao' else 'expurgo_pendente') + ' vigencia_conjunta')
            self.terminar(p)
        else:
            resultado = 'expurgado' if modo == 'normal' else (
                'expurgo_pendente' if modo in ('intencao', 'membro') else 'expurgo_recusado')
            motivos = dict(plano='plano_ou_escopo', escopo='adocao_ou_escopo', etapa='etapa_ou_membro',
                           membro='etapa_ou_membro', intencao='vinculo_intencao')
            motivo = motivos.get(modo)
            self.executar(resultado if motivo is None else f'{resultado} {motivo}', modo, cadastrar=True)
        self.validar_resultado(modo)
        admin.stdin.close()
        self.terminar(admin)
        print(f'controle verificado: {modo}', flush=True)


if __name__ == '__main__':
    os.umask(0o077)
    assert len(sys.argv) == 2 and __debug__ and os.getuid() == os.geteuid() != 0
    raiz = Path(sys.argv[1]).resolve(strict=True)
    assert raiz.stat().st_uid == os.geteuid() and raiz.stat().st_mode & 0o777 == 0o700
    fd = os.pidfd_open(os.getpid())
    with ao_sair(lambda: os.close(fd)):
        identidade_pidfd(fd)
    conferir_observacao(raiz)
    for modo in ('normal', 'plano', 'etapa', 'membro', 'intencao', 'escopo', 'pausa-intencao', 'pausa-parcial',
                 'pausa-desfecho', 'extra-recibo', 'extra-pin', 'extra-journal'):
        rodada = Expurgo(raiz / modo, raiz / 'ator')
        try:
            rodada.ensaiar_expurgo(modo)
        finally:
            rodada.fechar()

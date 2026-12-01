# Compila e executa a prova offline da origem da cópia com massa descartável.
import argparse
from contextlib import ExitStack, chdir
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory


BWRAP = ["/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--disable-userns",
         "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--proc", "/proc", "--dev", "/dev",
         "--perms", "0700", "--tmpfs", "/tmp", "--clearenv", "--uid", "1000", "--gid", "1000"]
TESTE = "TestDDLPrimeiroPaiOrigemProjetada"
CUSTODIANTE = "TestDDLPrimeiroPaiOrigemCustodianteRO"
ANTIGO = "/rodada-qa/copias"
NOVA = "/tmp/copias-rodada"
BASE = "frequenciapp-20261130T000000Z-aaaaaaaa"


def exigir(condicao, motivo):
    if not condicao:
        raise ValueError(motivo)


def sha(dados):
    return hashlib.sha256(dados).hexdigest()


def compilar(sdk, saida):
    receita = Path(__file__).resolve().with_name("compilar-ciclo.sh")
    modulo = receita.parents[3] / "infra/servidor/manutencao"
    subprocess.run(BWRAP + [
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--ro-bind", str(receita), "/compilar-ciclo.sh", "--ro-bind", str(modulo / "go.mod"), "/modulo/go.mod",
        "--ro-bind", str(modulo / "internal"), "/modulo/internal", "--ro-bind", str(sdk), "/sdk",
        "--bind", str(saida), "/build", "--setenv", "PATH", "/sdk/bin:/usr/bin:/bin",
        "--setenv", "HOME", "/tmp", "--setenv", "TMPDIR", "/tmp", "--setenv", "GOCACHE", "/tmp/go-cache",
        "--setenv", "GOPROXY", "off", "--setenv", "GOSUMDB", "off", "--setenv", "GOTOOLCHAIN", "local",
        "--setenv", "CGO_ENABLED", "0", "--setenv", "GOMAXPROCS", "4", "--remount-ro", "/",
        "/bin/bash", "/compilar-ciclo.sh", "/modulo", "/build",
    ], check=True, timeout=240, env={})
    exe = saida / "ensaio"
    print("binário fa_qa_ciclo SHA-256:", sha(exe.read_bytes()), flush=True)
    return exe


def massa():
    cifra = b"artefato inerte de QA\n"
    nome = BASE + ".dump.gpg"
    sidecar = f"{sha(cifra)}  {nome}\n".encode()
    recibo = json.dumps(dict(versao=1, base=BASE, em="2026-11-30T00:00:00Z",
        escopo=dict(tipo="schema", schema="public", alvo="url-cluster-100", banco="qa_primeiro_pai"),
        criptografia="gpg", destinatario="A" * 40, remoto="", etapas=dict(local=True),
        artefatos=[dict(nome=nome, sha256=sha(cifra)), dict(nome=nome + ".sha256", sha256=sha(sidecar))])).encode()
    return {nome: cifra, nome + ".sha256": sidecar, BASE + ".confirmado.json": recibo}, sha(recibo)


def rodar(exe, modo, args, ambiente, seletor=TESTE, fds=(), sucesso=True, motivo="", entrada=""):
    env = dict(ambiente, FA_QA_ORIGEM_RODADA_OFFLINE=modo)
    cmd = BWRAP + ["--ro-bind", str(exe), "/ator"] + args
    for nome, valor in env.items():
        cmd += ["--setenv", nome, valor]
    cmd += ["--remount-ro", "/", "/ator", "-test.v", f"-test.run=^{seletor}$", "-test.timeout=10s"]
    p = subprocess.run(cmd, input=entrada, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=20,
                       env={}, pass_fds=fds)
    print(p.stdout, end="")
    print(f"status {modo}/{seletor}={p.returncode}", flush=True)
    status, codigo = ("PASS", 0) if sucesso else ("FAIL", 1)
    exigir(p.returncode == codigo and re.search(rf"^--- {status}: {seletor} \(", p.stdout, re.M)
           and motivo in p.stdout, f"{modo}: resultado nominal esperado não encontrado")
    return p.stdout


def receita_montagens(exe, raiz, ambiente):
    texto = rodar(exe, "montagens", [], dict(ambiente, FA_QA_FONTE_RODADA_OFFLINE=str(raiz)))
    linhas = [linha for linha in texto.splitlines() if linha.startswith('{"Origem":')]
    exigir(len(linhas) == 1, "receita de montagem ausente ou ambígua")
    receita = json.loads(linhas[0])
    origem, args = receita["Origem"], receita["Args"]
    exigir(origem in {NOVA, ANTIGO} and len(args) % 3 == 0, "receita fora da projeção offline")
    fontes = {str(raiz / d) for d in ("estado", "estado/copias", "estado/trava", "autorizacao")}
    alvos = {NOVA, ANTIGO, "/rodada-qa", "/rodada-qa/trava", "/tmp/autorizar-adocao"}
    for opcao, fonte, alvo in zip(args[::3], args[1::3], args[2::3]):
        exigir(opcao in {"--bind", "--ro-bind"} and fonte in fontes and alvo in alvos,
               "montagem fora da massa descartável")
    print("origem do coordenador:", origem, flush=True)
    return origem, args


def ensaiar_guarda(exe, raiz, local, amostra, arquivos, ambiente):
    args = []
    for d in dict.fromkeys((local, ANTIGO, "/rodada-qa/trava", "/tmp/autorizar-adocao",
                            "/tmp/pg-socket", "/tmp/controle-pin")):
        args += ["--perms", "0700", "--tmpfs", d]
    args += ["--perms", "0750", "--tmpfs", "/tmp/controle-modo", "--perms", "0700", "--dir", local + "/" + BASE]
    pin = "/.s.PGSQL.5432"
    vazio = raiz / "vazio"
    vazio.touch(mode=0o600, exist_ok=False)
    arquivos_projetados = [(vazio, "/tmp/controle-pin" + pin)]
    arquivos_projetados += [(amostra / nome, local + "/" + BASE + "/" + nome) for nome in arquivos]
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as servidor, ExitStack() as abertos:
        # O caminho relativo evita exceder o limite de sun_path no scratch.
        with chdir(raiz):
            servidor.bind("pg.sock")
        servidor.listen(1)
        args += ["--ro-bind", str(raiz / "pg.sock"), "/tmp/pg-socket" + pin,
                 "--remount-ro", "/tmp/pg-socket", "--remount-ro", "/rodada-qa/trava"]
        fds = []
        for fonte, alvo in arquivos_projetados:
            fd = abertos.enter_context(fonte.open("rb")).fileno()
            args += ["--perms", "0600", "--file", str(fd), alvo]
            fds.append(fd)
        texto = rodar(exe, "guarda", args, ambiente, fds=fds)
        for caso in ("prefixo_antigo", "modo_não_privado", "pin_sem_inode_de_socket"):
            exigir(re.search(rf"^\s+--- PASS: {TESTE}/{caso} \(", texto, re.M), f"controle ausente: {caso}")


def retrato(pasta):
    itens = {}
    for p in sorted(pasta.rglob("*")):
        st = p.lstat()
        itens[p.relative_to(pasta)] = (st.st_dev, st.st_ino, st.st_mode, st.st_mtime_ns, st.st_ctime_ns,
                                       sha(p.read_bytes()) if stat.S_ISREG(st.st_mode) else None)
    return itens


def ensaiar_fixacao(exe, raiz, origem, arquivos, recibo_sha):
    seletor = "TestCustodianteRodadaPrimeiroPai"
    ambiente = {"FA_QA_CUSTODIA_PRIMEIRO_PAI": "1"}
    intencao = sha(b"intencao sintetica da origem QA")
    destino = "ns:123/frequenciapp/banco"
    membros = [dict(Nome=nome, SHA256=sha(dados), Bytes=len(dados)) for nome, dados in arquivos.items()]
    vinculo = dict(Alvo=sha(b"alvo sintetico"), IntencaoSHA256=intencao, ReciboSHA256=recibo_sha,
                   Manifesto=dict(Base=BASE, Destino=destino, Membros=membros))
    antes = retrato(origem)
    for fase, base, leitura, motivo in (
        ("fixar", BASE, True, ""),
        ("fixar-base-invalida", "../" + BASE, True, "vínculo da origem da fixação"),
        ("fixar-origem-gravavel", BASE, False, "origem somente leitura da fixação"),
    ):
        cofre = raiz / fase
        cofre.mkdir(0o700)
        # O protocolo aceita somente o JSON exato produzido pelo marshaler Go.
        identidade = dict(Dev=0, Ino=0)
        pedido = dict(Acao="fixar", Vinculo=dict(vinculo, Manifesto=dict(vinculo["Manifesto"], Base=base)),
                      Origem=dict(Socket="", Porta=0, Usuario="", Nome="", Cluster="", Senha=""),
                      Conjunto=dict(base="", reciboSha256=""), Alvo="", Destinatario="", Destino="", Catalogo="",
                      Fonte=dict(Alvo="", RaizTrava="", RaizJournal="", AncoraSHA256="", Journal=identidade, Trava=identidade),
                      Operacao="", Plano="", Intencao="")
        args = ["--perms", "0700", "--tmpfs", "/origem", "--perms", "0700", "--dir", "/origem/" + BASE,
                "--bind", str(cofre), "/cofre"]
        with ExitStack() as abertos:
            fds = []
            for nome in arquivos:
                fd = abertos.enter_context((origem / BASE / nome).open("rb")).fileno()
                args += ["--perms", "0600", "--file", str(fd), "/origem/" + BASE + "/" + nome]
                fds.append(fd)
            if leitura:
                args += ["--remount-ro", "/origem"]
            rodar(exe, fase, args, ambiente, fds=fds, seletor=seletor, sucesso=not motivo, motivo=motivo,
                  entrada=json.dumps(pedido, separators=(",", ":")))
        exigir(retrato(origem) == antes, "fixação alterou a origem")
        if motivo:
            exigir(not list(cofre.iterdir()), "fixação recusada escreveu no cofre")
            continue
        pasta = cofre / intencao
        exigir(set(p.name for p in pasta.iterdir()) == {*arquivos, "fixacao.json"}, "pin ou membros da fixação ausentes")
        registro = json.loads((pasta / "fixacao.json").read_bytes())
        exigir(registro == dict(Versao=1, Vinculo=vinculo), "registro de fixação não corresponde ao vínculo")
        for nome, dados in arquivos.items():
            exigir((pasta / nome).read_bytes() == dados, "membro fixado não é uma cópia íntegra")


def ensaiar(exe, raiz):
    for nome in ("estado", "estado/trava", "estado/copias", "autorizacao"):
        (raiz / nome).mkdir(0o700)
    origem = raiz / "estado/copias"
    marca = secrets.token_hex(32)
    (origem / ".marca-ensaio-origem").write_text(marca, encoding="ascii")
    arquivos, recibo_sha = massa()
    amostra = origem / BASE
    amostra.mkdir(0o700)
    for nome, dados in arquivos.items():
        (amostra / nome).write_bytes(dados)
    ambiente = {"FA_QA_NS_PAI_" + ns: os.readlink("/proc/self/ns/" + ns) for ns in ("net", "mnt", "pid", "user")}
    st = origem.stat()
    ambiente.update(FA_DDL_QA_REDE_HOST=ambiente["FA_QA_NS_PAI_net"], FA_QA_RECIBO_OFFLINE=recibo_sha,
                    FA_QA_PIN_ORIGEM=f"{st.st_dev}:{st.st_ino}", FA_QA_MARCA_ORIGEM=marca)
    local, args = receita_montagens(exe, raiz, ambiente)
    ensaiar_guarda(exe, raiz, local, amostra, arquivos, ambiente)

    antes = retrato(origem)
    pin_errado = dict(ambiente, FA_QA_PIN_ORIGEM=f"{st.st_dev}:{st.st_ino ^ 1}")
    rodar(exe, "ator", args, pin_errado, sucesso=False, motivo="pin da origem descartável divergente")
    exigir(retrato(origem) == antes, "pin divergente alterou a origem")
    print("pin divergente: origem intacta", flush=True)

    rodar(exe, "ator", args, ambiente)
    canario = origem / "sonda-inerte"
    depois = retrato(origem)
    exigir(canario.read_bytes() == b"origem QA\n" and depois.keys() - antes.keys() == {Path(canario.name)}
           and all(depois.get(p) == item for p, item in antes.items()), "ator deve criar somente o próprio canário")
    rodar(exe, "ator", args, ambiente, sucesso=False, motivo="canário da origem já existe")
    exigir(retrato(origem) == depois, "criação exclusiva alterou o canário existente")
    print("criação exclusiva: canário intacto", flush=True)
    rodar(exe, "custodiante", ["--ro-bind", str(origem), "/origem"], ambiente, seletor=CUSTODIANTE)
    exigir(retrato(origem) == depois, "custodiante alterou a origem")
    print("custodiante: origem intacta", flush=True)
    ensaiar_fixacao(exe, raiz, origem, arquivos, recibo_sha)


def main():
    parser = argparse.ArgumentParser(description="Ensaia a origem da cópia de primeiro pai offline.")
    parser.add_argument("sdk", type=Path, help="raiz de um SDK Go local verificado")
    parser.add_argument("scratch", type=Path, help="diretório privado local com modo 0700")
    args = parser.parse_args()
    exigir((os.getuid(), os.geteuid(), os.getgid(), os.getegid()) == (1000, 1000, 1000, 1000),
           "a fixture requer UID e GID 1000, sem sudo")
    exigir(args.scratch.is_absolute() and args.scratch == args.scratch.resolve(strict=True),
           "scratch deve ter caminho absoluto, sem aliases ou links")
    st = args.scratch.stat()
    exigir(st.st_mode == (stat.S_IFDIR | 0o700) and st.st_uid == os.getuid(), "scratch não é privado")
    sdk = args.sdk.resolve(strict=True)
    exigir((sdk / "bin/go").is_file(), "SDK Go local ausente")
    os.umask(0o077)
    with TemporaryDirectory(prefix="origem-qa.", dir=args.scratch) as temporario:
        raiz = Path(temporario)
        saida = raiz / "build"
        saida.mkdir(0o700)
        ensaiar(compilar(sdk, saida), raiz)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as erro:
        print(f"Prova offline incompleta: {erro}", file=sys.stderr)
        sys.exit(1)

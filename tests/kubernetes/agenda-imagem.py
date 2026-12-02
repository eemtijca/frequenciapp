# Exercita o contrato imagem/comando da agenda Helm e de seus snapshots históricos.
"""Matriz local opt-in (Linux amd64, sem sudo), a partir da raiz da fonte candidata:

    /bin/bash -p tests/kubernetes/agenda-imagem.sh "$checkout_git" "$helm" "$node" "$sdk_go"

O `-p` impede que o Bash carregue `BASH_ENV` ou importe funções exportadas.
O checkout Git local deve conter a revisão fixada no lançador; pode ser a própria
fonte candidata. Use Bash, Git, utilitários do sistema, Bubblewrap com userns e
`--disable-userns`, /usr/bin/python3 (3.12+; ensaiado com 3.14.4) e PyYAML 6.0.3 de
sistema. Passe os caminhos dos binários Linux amd64 de Helm 3.19.0 e Node 26.13.1
(mesma versão do Dockerfile), e a raiz do SDK Go 1.26.11. Prepare e verifique os
artefatos oficiais antes da execução. SHA-256 dos arquivos publicados:

- https://get.helm.sh/helm-v3.19.0-linux-amd64.tar.gz
  a7f81ce08007091b86d8bd696eb4d86b8d0f2e1b9f6c714be62f82f96a594496
- https://nodejs.org/dist/v26.13.1/node-v26.13.1-linux-x64.tar.xz
  5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864
- https://go.dev/dl/go1.26.11.linux-amd64.tar.gz
  9849f4e04ee35303714e34fbc3ac8ab44ea3e448a95aa182f91e3b9b79c710ec

O lançador não instala nem baixa dependências. O histórico chega por pipe, é
extraído em diretório privado no tmpfs do sandbox e descartado mesmo se a matriz
falhar. A matriz não aceita um diretório histórico fornecido pelo chamador.
Os digests identificam layouts sintéticos, não imagens de release. Não há
cluster, Engine, Secret real nem execução de hook. O Job é uma cópia do
PodTemplate na criação; o rollback usa o manifesto anterior já renderizado.
"""

from copy import deepcopy
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import shutil
from socket import if_nameindex
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from threading import Thread

try:
    import yaml
except ImportError:
    sys.exit("Preparo: instale PyYAML 6.0.3 para /usr/bin/python3.")

CHART = Path("infra/kubernetes/frequenciapp")
ENTRADA = Path("scripts/servidor/agenda.mjs")
BINARIO = Path("bin/frequenciapp-agenda")
MODULO = Path("infra/servidor/manutencao")
LEGADO = ["node", str(ENTRADA)]
DIRETO = [f"./{BINARIO}"]
REPOSITORIO = "registro.invalid/ensaio/frequenciapp"
ROTA = "/sintetico/api/notificacoes/agenda"
SEGREDO = "segredo-sintetico-agenda"
HELM = Path("/ferramentas/helm")
NODE = Path("/ferramentas/node")
GO = Path("/go/bin/go")
AMBIENTE = {"HOME": "/tmp", "TMPDIR": "/tmp", "LC_ALL": "C.UTF-8"}
AMBIENTE_GO = {
    **AMBIENTE, "GOCACHE": "/tmp/cache-go", "GOMAXPROCS": "2",
    "GOENV": "off", "GOWORK": "off", "GOTOOLCHAIN": "local", "GOPROXY": "off",
    "GOSUMDB": "off", "CGO_ENABLED": "0",
}


def conferir_preparo(rede_host):
    if os.uname().sysname != "Linux" or os.uname().machine != "x86_64":
        sys.exit("Preparo: a matriz requer Linux amd64.")
    if os.readlink("/proc/self/ns/net") == rede_host or {nome for _, nome in if_nameindex()} != {"lo"}:
        sys.exit("Preparo: a matriz requer um namespace de rede próprio, só com loopback.")
    if yaml.__version__ != "6.0.3":
        sys.exit(f"Preparo: PyYAML 6.0.3 exigido; encontrado {yaml.__version__}.")
    for ferramenta, pin, versao in (
        (HELM, "e4722a77de9df824214aaf19d43687c49f7cbcf3b107905acea002173777d486", "Helm 3.19.0"),
        (NODE, "d931c649850ffa7155b8ceffb400dc916ef325866e509cc52ae36e33e8fbb9a9", "Node 26.13.1"),
    ):
        if sha256(ferramenta.read_bytes()).hexdigest() != pin:
            sys.exit(f"Preparo: SHA-256 do binário oficial de {versao} divergente.")
    for comando, esperado, ambiente in (
        ([HELM, "version", "--short"], "v3.19.0+g3d8990f", AMBIENTE),
        ([NODE, "--version"], "v26.13.1", AMBIENTE),
        ([GO, "version"], "go version go1.26.11 linux/amd64", AMBIENTE_GO),
    ):
        try:
            observado = subprocess.check_output(comando, env=ambiente, text=True, timeout=10).strip()
        except (OSError, subprocess.SubprocessError):
            sys.exit(f"Preparo: não foi possível executar {comando[0].name}; esperado {esperado}.")
        if observado != esperado:
            sys.exit(f"Preparo: esperado {esperado}; encontrado {observado}.")
        print(observado)
    print(f"PyYAML {yaml.__version__}")


def digest(layout):
    # O manifesto sintético fixa caminhos, bytes e modos do conteúdo executado.
    arquivos = sorted(p for p in layout.rglob("*") if p.is_file())
    manifesto = [
        [p.relative_to(layout).as_posix(), p.stat().st_mode & 0o777, sha256(p.read_bytes()).hexdigest()]
        for p in arquivos
    ]
    return "sha256:" + sha256(json.dumps(manifesto).encode()).hexdigest()


def layout(destino, script=None, binario=None):
    destino.mkdir()
    for origem, caminho, modo in [(script, ENTRADA, 0o444), (binario, BINARIO, 0o555)]:
        if origem is not None:
            arquivo = destino / caminho
            arquivo.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(origem, arquivo)
            arquivo.chmod(modo)
    return destino


def renderizar(fonte, tag, url):
    saida = subprocess.check_output(
        [HELM, "template", "frequenciapp", str(fonte / CHART),
         "--namespace", "agenda-qa", "--show-only", "templates/cronjob-agenda.yaml",
         "--set", "existingSecret=agenda-sintetica,agenda.enabled=true,agenda.notifications=true,"
         "agenda.spreadsheets=false,agenda.indicators=false,agenda.timeoutSeconds=2",
         "--set-string", f"image.repository={REPOSITORIO},image.tag={tag},agenda.appUrl={url}"],
        env=AMBIENTE, text=True, timeout=20,
    )
    [cronjob] = list(yaml.safe_load_all(saida))
    assert (cronjob["kind"], cronjob["metadata"]["name"]) == ("CronJob", "frequenciapp-agenda")
    return cronjob


def container(cronjob):
    [agenda] = cronjob["spec"]["jobTemplate"]["spec"]["template"]["spec"]["containers"]
    assert agenda["name"] == "agenda"
    return agenda


def executar(spec, imagens, url):
    repositorio, _, pin = spec["image"].partition("@")
    assert repositorio.startswith(REPOSITORIO + ":") and pin, "referência sem digest"
    raiz = imagens[spec["image"]]
    assert digest(raiz) == pin, "digest não corresponde ao layout"
    assert "args" not in spec, "a matriz não deve ignorar argumentos renderizados"
    comando = spec["command"]
    assert comando in (LEGADO, DIRETO), comando
    env = {"PATH": str(NODE.parent)}
    for entrada in spec["env"]:
        assert entrada["name"] not in env, "variável renderizada mais de uma vez"
        if entrada["name"] == "CRON_SECRET":
            assert entrada["valueFrom"]["secretKeyRef"] == {
                "name": "agenda-sintetica", "key": "CRON_SECRET",
            }
            env["CRON_SECRET"] = SEGREDO
        else:
            env[entrada["name"]] = entrada["value"]
    assert env["AGENDA_URL"] == url  # Nenhuma URL fora do listener recém-criado.
    assert env["CRON_SECRET"] == SEGREDO
    try:
        resultado = subprocess.run(
            comando, cwd=raiz, env=env, capture_output=True, text=True, timeout=8,
        )
    except FileNotFoundError as erro:
        assert erro.filename == DIRETO[0]  # Node ausente é falha de preparo.
        return "ENOENT"
    if (
        resultado.returncode == 1
        and "MODULE_NOT_FOUND" in resultado.stderr
        and f"Cannot find module '{raiz / ENTRADA}'" in resultado.stderr
    ):
        return "MODULE_NOT_FOUND"
    if resultado.returncode == 1 and "não foi possível executar a agenda Go" in resultado.stderr:
        return "SEM_GO"
    assert resultado.returncode == 0, resultado
    assert resultado.stdout == "[agenda] /api/notificacoes/agenda: ok\n", resultado
    assert resultado.stderr == "", resultado
    return "OK"


def ensaiar(historico, temp):
    for caminho, esperado in {
        ENTRADA: "1eb89db0c3d2055d34a741134c581cc6d32e5144d5763376b5d23f7daf96a543",
        CHART / "templates/cronjob-agenda.yaml": (
            "4195994f59b50ce8fc80a72d5f459db8cdccd87e539538f078a221bb5ceeba5d"
        ),
    }.items():
        assert sha256((historico / caminho).read_bytes()).hexdigest() == esperado, caminho
    compilacao = temp / "compilacao"
    compilacao.mkdir()
    shutil.copyfile(MODULO / "go.mod", compilacao / "go.mod")
    shutil.copyfile(MODULO / "cmd/frequenciapp-agenda/main.go", compilacao / "main.go")
    shutil.copytree(MODULO / "internal/httpcliente", compilacao / "internal/httpcliente")
    for arch in ("amd64", "arm64"):
        binario = temp / f"agenda-{arch}"
        subprocess.run(
            [GO, "build", "-trimpath", "-buildvcs=false", "-o", str(binario), "."],
            cwd=compilacao, check=True, timeout=120,
            env={**AMBIENTE_GO, "GOOS": "linux", "GOARCH": arch},
        )
        print(f"BUILD linux/{arch} SHA-256 {sha256(binario.read_bytes()).hexdigest()}")
    amd64 = temp / "agenda-amd64"
    layouts = {
        "historica": layout(temp / "historica", historico / ENTRADA),
        "transicao": layout(temp / "transicao", ENTRADA, amd64),
        "sem-ponte": layout(temp / "sem-ponte", binario=amd64),
        "ponte-sem-go": layout(temp / "ponte-sem-go", ENTRADA),
    }
    # A tag é a mesma: só os digests separam os artefatos dos saltos.
    tags = {nome: f"qa@{digest(raiz)}" for nome, raiz in layouts.items()}
    imagens = {f"{REPOSITORIO}:{tags[nome]}": raiz for nome, raiz in layouts.items()}
    assert len(imagens) == len(layouts)
    for nome, tag in tags.items():
        print(f"LAYOUT {nome}: {REPOSITORIO}:{tag}")
    recebidas = []

    class AgendaSintetica(BaseHTTPRequestHandler):
        def do_GET(self):
            recebidas.append((self.path, self.headers.get("Authorization")))
            self.send_response(202)
            self.end_headers()

        def log_message(self, *args):
            pass

    with HTTPServer(("127.0.0.1", 0), AgendaSintetica) as servidor:
        thread = Thread(target=servidor.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{servidor.server_port}/sintetico"
            anterior = renderizar(historico, tags["historica"], url)
            atual = renderizar(Path.cwd(), tags["transicao"], url)
            assert container(anterior)["image"] == f"{REPOSITORIO}:{tags['historica']}"
            assert container(atual)["image"] == f"{REPOSITORIO}:{tags['transicao']}"
            assert container(anterior)["command"] == container(atual)["command"] == LEGADO
            # Snapshot da transição, antes de alterar o par imagem/comando corrente.
            job_criado = deepcopy(container(atual))

            def verificar(nome, spec, esperado):
                recebidas.clear()
                assert executar(spec, imagens, url) == esperado, nome
                assert recebidas == ([(ROTA, f"Bearer {SEGREDO}")] if esperado == "OK" else []), nome
                print(f"PASS {nome}: {esperado}")

            verificar("upgrade com ponte", container(atual), "OK")
            verificar("comando Go com ponte", {**container(atual), "command": DIRETO}, "OK")
            verificar("rollback do manifesto histórico completo", container(anterior), "OK")
            verificar("rollback mantendo Job já criado no digest da transição", job_criado, "OK")
            verificar("comando Go com imagem histórica", {**container(anterior), "command": DIRETO}, "ENOENT")
            sem_ponte = f"{REPOSITORIO}:{tags['sem-ponte']}"
            verificar("comando Go com imagem sem ponte", {**container(atual), "image": sem_ponte, "command": DIRETO}, "OK")
            verificar("Job histórico repontado só na imagem", {**job_criado, "image": sem_ponte}, "MODULE_NOT_FOUND")
            verificar("ponte com Go ausente", {**job_criado, "image": f"{REPOSITORIO}:{tags['ponte-sem-go']}"}, "SEM_GO")

            # Mesmo nome e pin com bytes substituídos não podem chegar ao executor.
            recebidas.clear()
            adulteradas = {**imagens, job_criado["image"]: layouts["sem-ponte"]}
            try:
                executar(job_criado, adulteradas, url)
            except AssertionError as erro:
                assert str(erro) == "digest não corresponde ao layout", erro
            else:
                raise AssertionError("digest divergente aceito")
            assert recebidas == []
            print("PASS digest divergente recusado antes da execução")
        finally:
            servidor.shutdown()
            thread.join(timeout=5)


if __name__ == "__main__":
    if not __debug__ or len(sys.argv) != 2 or not sys.argv[1].startswith("net:["):
        sys.exit("Use o lançador tests/kubernetes/agenda-imagem.sh.")
    conferir_preparo(sys.argv[1])
    with TemporaryDirectory(prefix="agenda-imagem-", dir="/tmp") as diretorio:
        temp = Path(diretorio)
        with TemporaryDirectory(prefix="historico-", dir=temp) as historico:
            with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as arquivo:
                arquivo.extractall(historico, filter="data")
            ensaiar(Path(historico), temp)

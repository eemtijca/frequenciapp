# Verifica as unidades inativas em uma raiz temporária, sem executar o serviço.
import argparse
import configparser
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile


NOME = "frequenciapp-manutencao-go-backup"
EXECUTAVEL = "/usr/local/libexec/frequenciapp/frequenciapp-manutencao-supervisor"
TRAVA_DE_ATIVACAO = "/etc/frequenciapp/manutencao-go/agendamento-autorizado"
CALENDARIO = "*-*-* 02:30:00 America/Fortaleza"
DIRETORIO = Path(__file__).resolve().parent
AMBIENTE = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TZ": "UTC"}


def exigir(ok, mensagem):
    if not ok:
        raise ValueError(mensagem)


class UnidadeSistema(configparser.ConfigParser):
    def optionxform(self, optionstr: str) -> str:
        return optionstr


def analisar(arquivo, secao, diretivas):
    unidade = UnidadeSistema(interpolation=None, delimiters=("=",))
    with arquivo.open(encoding="utf-8") as entrada:
        unidade.read_file(entrada)
    exigir(not unidade.defaults() and set(unidade.sections()) == {"Unit", secao},
           f"{arquivo.name}: seções inesperadas, inclusive [Install]")
    exigir(dict(unidade["Unit"]) == {
        "Description": unidade["Unit"]["Description"],
        "ConditionPathExists": TRAVA_DE_ATIVACAO,
        "RefuseManualStart": "yes",
    }, f"{arquivo.name}: guardas ou dependências inesperadas")
    exigir(dict(unidade[secao]) == diretivas, f"{arquivo.name}: diretivas de {secao} divergentes")


def executar(*args):
    resultado = subprocess.run(args, env=AMBIENTE, capture_output=True, text=True, check=True)
    exigir(not resultado.stderr.strip(), resultado.stderr.strip())
    return resultado.stdout


def validar(binario, scratch):
    info = scratch.stat()
    exigir(scratch.resolve() == scratch.absolute() and stat.S_ISDIR(info.st_mode)
           and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700,
           "O scratch deve ser um diretório canônico, próprio e com modo 0700")
    exigir(binario.is_file() and os.access(binario, os.X_OK), "Supervisor não executável")
    elf = executar("readelf", "-W", "-l", "-d", str(binario.resolve()))
    exigir("INTERP" not in elf and "(NEEDED)" not in elf, "Supervisor de ensaio não é estático")
    with tempfile.TemporaryDirectory(prefix="unidades-", dir=scratch) as temporario:
        raiz = Path(temporario)
        unidades = raiz / "etc/systemd/system"
        unidades.mkdir(parents=True)
        # Dependências padrão mínimas para o verificador, sem a árvore do host.
        for alvo in ("sysinit", "basic", "shutdown"):
            (unidades / f"{alvo}.target").write_text(
                f"[Unit]\nDescription=Alvo sintético {alvo}\nDefaultDependencies=no\n",
                encoding="utf-8",
            )
        for origem, destino in ((Path("/usr/bin/env"), "/usr/bin/env"), (binario, EXECUTAVEL)):
            arquivo = raiz / destino.lstrip("/")
            arquivo.parent.mkdir(parents=True)
            shutil.copy2(origem, arquivo)
        servico = unidades / f"{NOME}.service"
        timer = unidades / f"{NOME}.timer"
        for arquivo in (servico, timer):
            shutil.copyfile(DIRETORIO / arquivo.name, arquivo)
        analisar(servico, "Service", {
            "Type": "oneshot", "User": "root", "Group": "root", "WorkingDirectory": "/",
            "UnsetEnvironment": "LD_AUDIT LD_LIBRARY_PATH LD_PRELOAD",
            "ExecStart": f"/usr/bin/env -i -- {EXECUTAVEL} backup agendado",
            "StandardInput": "null", "StandardOutput": "journal", "StandardError": "journal",
            "Restart": "no", "TimeoutStartSec": "7min", "TimeoutStopSec": "30s",
            "KillMode": "control-group", "UMask": "0077", "NoNewPrivileges": "yes",
            "CapabilityBoundingSet": "", "ProtectSystem": "strict", "ProtectHome": "yes",
            "PrivateTmp": "yes", "PrivateDevices": "yes", "PrivateNetwork": "yes",
            "SystemCallFilter": "~@network-io", "SystemCallErrorNumber": "EPERM",
        })
        analisar(timer, "Timer", {
            "OnCalendar": CALENDARIO, "AccuracySec": "1s", "RandomizedDelaySec": "0",
            "Persistent": "no", "Unit": servico.name,
        })
        executar("systemd-analyze", "--no-pager", f"--root={raiz}", "--generators=no",
                 "--man=no", "--recursive-errors=yes", "verify", str(servico), str(timer))
        print("Serviço e timer inativos verificados em raiz descartável.")
    # Dois dias consecutivos, calculados a partir de um instante após o horário local.
    resultado = executar("systemd-analyze", "--no-pager", "--iterations=2",
                         "--base-time=2026-11-29 05:31:00 UTC", "calendar", CALENDARIO)
    for esperado in ("2026-11-30 05:30:00 UTC", "2026-12-01 05:30:00 UTC"):
        exigir(esperado in resultado, f"Próximo disparo esperado ausente: {esperado}")
    print(resultado, end="")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binario", type=Path)
    parser.add_argument("scratch", type=Path)
    args = parser.parse_args()
    try:
        validar(args.binario, args.scratch)
    except subprocess.CalledProcessError as erro:
        parser.exit(1, f"{erro}\n{erro.stderr}")
    except (ValueError, OSError, KeyError, configparser.Error) as erro:
        parser.exit(1, f"{erro}\n")


if __name__ == "__main__":
    main()

# Verifica o par candidato em uma raiz descartável, sem instalar nem iniciar nada.
import argparse
import configparser
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile

NOME = "frequenciapp-manutencao-backup"
EXECUTAVEL = "/usr/local/libexec/frequenciapp/frequenciapp-manutencao-backup"
HELPER = "/usr/local/libexec/frequenciapp/frequenciapp-provar-geracao"
TRAVA_DE_ATIVACAO = "/etc/frequenciapp/manutencao-go/agendamento-backup-candidato"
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


def conferir_estatico(binario, rotulo):
    elf = executar("readelf", "-W", "-l", "-d", str(binario.resolve()))
    exigir("INTERP" not in elf and "(NEEDED)" not in elf, f"{rotulo} não é estático")


def validar(binario, helper, scratch):
    info = scratch.stat()
    exigir(scratch.resolve() == scratch.absolute() and stat.S_ISDIR(info.st_mode)
           and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700,
           "O scratch deve ser um diretório canônico, próprio e com modo 0700")
    exigir(binario.is_file() and os.access(binario, os.X_OK), "Candidato não executável")
    exigir(helper.is_file() and os.access(helper, os.X_OK), "Helper não executável")
    conferir_estatico(binario, "Candidato")
    conferir_estatico(helper, "Helper")
    with tempfile.TemporaryDirectory(prefix="candidato-", dir=scratch) as temporario:
        raiz = Path(temporario)
        unidades = raiz / "etc/systemd/system"
        unidades.mkdir(parents=True)
        for alvo in ("sysinit", "basic", "shutdown"):
            (unidades / f"{alvo}.target").write_text(
                f"[Unit]\nDescription=Alvo sintético {alvo}\nDefaultDependencies=no\n",
                encoding="utf-8",
            )
        for origem, destino in (
            (Path("/usr/bin/env"), "/usr/bin/env"),
            (binario, EXECUTAVEL),
            (helper, HELPER),
        ):
            arquivo = raiz / destino.lstrip("/")
            arquivo.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(origem, arquivo)
        for caminho in ("var/lib/frequenciapp", "run/frequenciapp", "var/log/frequenciapp"):
            (raiz / caminho).mkdir(parents=True, exist_ok=True)
        servico = unidades / f"{NOME}.service"
        timer = unidades / f"{NOME}.timer"
        for arquivo in (servico, timer):
            shutil.copyfile(DIRETORIO / arquivo.name, arquivo)
        analisar(servico, "Service", {
            "Type": "oneshot", "User": "root", "Group": "root", "WorkingDirectory": "/",
            "UnsetEnvironment": "LD_AUDIT LD_LIBRARY_PATH LD_PRELOAD TZ ZONEINFO",
            "ExecStart": f"/usr/bin/env -i -- {EXECUTAVEL} backup agendado",
            "StandardInput": "null", "StandardOutput": "journal", "StandardError": "journal",
            "Restart": "no", "TimeoutStartSec": "7min", "TimeoutStopSec": "30s",
            "KillMode": "control-group", "UMask": "0077", "NoNewPrivileges": "yes",
            "CapabilityBoundingSet": "CAP_SETUID CAP_SETGID", "ProtectSystem": "strict",
            "ProtectHome": "yes", "PrivateTmp": "yes", "PrivateDevices": "yes",
            "ProtectKernelTunables": "yes", "ProtectKernelModules": "yes",
            "ProtectControlGroups": "yes", "RestrictAddressFamilies": "AF_UNIX AF_INET AF_INET6",
            "ReadWritePaths": "/var/lib/frequenciapp /run/frequenciapp /var/log/frequenciapp",
        })
        analisar(timer, "Timer", {
            "OnCalendar": CALENDARIO, "AccuracySec": "1s", "RandomizedDelaySec": "0",
            "Persistent": "no", "Unit": servico.name,
        })
        executar("systemd-analyze", "--no-pager", f"--root={raiz}", "--generators=no",
                 "--man=no", "--recursive-errors=yes", "verify", str(servico), str(timer))
        print("Par candidato e helper verificados em raiz descartável.")
    resultado = executar("systemd-analyze", "--no-pager", "--iterations=2",
                         "--base-time=2026-11-29 05:31:00 UTC", "calendar", CALENDARIO)
    for esperado in ("2026-11-30 05:30:00 UTC", "2026-12-01 05:30:00 UTC"):
        exigir(esperado in resultado, f"Próximo disparo esperado ausente: {esperado}")
    print(resultado, end="")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binario", type=Path)
    parser.add_argument("helper", type=Path)
    parser.add_argument("scratch", type=Path)
    args = parser.parse_args()
    try:
        validar(args.binario, args.helper, args.scratch)
    except subprocess.CalledProcessError as erro:
        parser.exit(1, f"{erro}\n{erro.stderr}")
    except (ValueError, OSError, KeyError, configparser.Error) as erro:
        parser.exit(1, f"{erro}\n")


if __name__ == "__main__":
    main()

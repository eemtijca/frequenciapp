# Verifica o candidato e a unidade companion em raiz descartável.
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
LANCADOR = "/usr/local/libexec/frequenciapp/frequenciapp-lancador-backup"
HELPER = "/usr/local/libexec/frequenciapp/frequenciapp-provar-geracao"
CUSTODIO = "/usr/local/libexec/frequenciapp/frequenciapp-custodiar-catalogo"
NOME_CUSTODIO = "frequenciapp-custodiar-catalogo"
TRAVA_DE_ATIVACAO = "/etc/frequenciapp/manutencao-go/agendamento-backup-candidato"
CONFIG_CUSTODIO = "/etc/frequenciapp/manutencao-go/custodiante.json"
CALENDARIO = "*-*-* 02:30:00 America/Fortaleza"
DIRETORIO = Path(__file__).resolve().parent
AMBIENTE = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TZ": "UTC"}


def exigir(ok, mensagem):
    if not ok:
        raise ValueError(mensagem)


class UnidadeSistema(configparser.ConfigParser):
    def optionxform(self, optionstr: str) -> str:
        return optionstr


def analisar(arquivo, secao, diretivas, unidade_extra=None, condicao=TRAVA_DE_ATIVACAO):
    unidade = UnidadeSistema(interpolation=None, delimiters=("=",))
    with arquivo.open(encoding="utf-8") as entrada:
        unidade.read_file(entrada)
    exigir(not unidade.defaults() and set(unidade.sections()) == {"Unit", secao},
           f"{arquivo.name}: seções inesperadas, inclusive [Install]")
    guardas = {
        "Description": unidade["Unit"]["Description"],
        "ConditionPathExists": condicao,
        "RefuseManualStart": "yes",
    }
    if unidade_extra:
        guardas.update(unidade_extra)
    exigir(dict(unidade["Unit"]) == guardas, f"{arquivo.name}: guardas ou dependências inesperadas")
    exigir(dict(unidade[secao]) == diretivas, f"{arquivo.name}: diretivas de {secao} divergentes")


def executar(*args):
    resultado = subprocess.run(args, env=AMBIENTE, capture_output=True, text=True, check=True)
    exigir(not resultado.stderr.strip(), resultado.stderr.strip())
    return resultado.stdout


def conferir_estatico(binario, rotulo):
    elf = executar("readelf", "-W", "-l", "-d", str(binario.resolve()))
    exigir("INTERP" not in elf and "(NEEDED)" not in elf, f"{rotulo} não é estático")


def validar(binario, lancador, helper, custodia, scratch):
    info = scratch.stat()
    exigir(scratch.resolve() == scratch.absolute() and stat.S_ISDIR(info.st_mode)
           and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700,
           "O scratch deve ser um diretório canônico, próprio e com modo 0700")
    for caminho, rotulo in ((binario, "Executor"), (lancador, "Lançador"),
                            (helper, "Helper"), (custodia, "Custodiante")):
        exigir(caminho.is_file() and os.access(caminho, os.X_OK), f"{rotulo} não executável")
        conferir_estatico(caminho, rotulo)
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
            (lancador, LANCADOR),
            (helper, HELPER),
            (custodia, CUSTODIO),
        ):
            arquivo = raiz / destino.lstrip("/")
            arquivo.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(origem, arquivo)
        for caminho in ("var/lib/frequenciapp", "var/lib/frequenciapp/catalogo",
                        "var/lib/frequenciapp/journal", "var/lib/frequenciapp/trava",
                        "var/lib/frequenciapp/backup", "run/frequenciapp",
                        "run/frequenciapp/prova", "run/frequenciapp/custodia",
                        "var/log/frequenciapp"):
            (raiz / caminho).mkdir(parents=True, exist_ok=True)
        servico = unidades / f"{NOME}.service"
        timer = unidades / f"{NOME}.timer"
        custodia_servico = unidades / f"{NOME_CUSTODIO}.service"
        for arquivo in (servico, timer, custodia_servico):
            shutil.copyfile(DIRETORIO / arquivo.name, arquivo)
        analisar(servico, "Service", {
            "Type": "oneshot", "User": "root", "Group": "root", "SupplementaryGroups": "frequenciapp-custodia", "WorkingDirectory": "/",
            "UnsetEnvironment": "LD_AUDIT LD_LIBRARY_PATH LD_PRELOAD TZ ZONEINFO",
            "ExecStart": f"/usr/bin/env -i -- {LANCADOR} backup agendado",
            "StandardInput": "null", "StandardOutput": "journal", "StandardError": "journal",
            "Restart": "no", "TimeoutStartSec": "7min", "TimeoutStopSec": "30s",
            "KillMode": "control-group", "UMask": "0077", "NoNewPrivileges": "yes",
            "CapabilityBoundingSet": "CAP_SETUID CAP_SETGID CAP_SETPCAP", "ProtectSystem": "strict",
            "ProtectHome": "yes", "PrivateTmp": "yes", "PrivateDevices": "yes",
            "ProtectKernelTunables": "yes", "ProtectKernelModules": "yes",
            "ProtectControlGroups": "yes", "RestrictAddressFamilies": "AF_UNIX AF_INET AF_INET6",
            "ReadWritePaths": "/var/lib/frequenciapp/backup /var/lib/frequenciapp/journal /run/frequenciapp/prova",
            "ReadOnlyPaths": "/etc/frequenciapp/manutencao-go /var/lib/frequenciapp/catalogo /run/frequenciapp/custodia",
        }, {"Requires": f"{NOME_CUSTODIO}.service", "After": f"{NOME_CUSTODIO}.service"})
        analisar(timer, "Timer", {
            "OnCalendar": CALENDARIO, "AccuracySec": "1s", "RandomizedDelaySec": "0",
            "Persistent": "no", "Unit": servico.name,
        })
        analisar(custodia_servico, "Service", {
            "Type": "simple", "User": "frequenciapp-custodia", "Group": "frequenciapp-custodia",
            "WorkingDirectory": "/", "UnsetEnvironment": "LD_AUDIT LD_LIBRARY_PATH LD_PRELOAD TZ ZONEINFO",
            "ExecStart": f"/usr/bin/env -i -- {CUSTODIO} {CONFIG_CUSTODIO}",
            "StandardInput": "null", "StandardOutput": "journal", "StandardError": "journal",
            "Restart": "no", "TimeoutStartSec": "7min", "TimeoutStopSec": "30s",
            "KillMode": "control-group", "UMask": "0077", "NoNewPrivileges": "yes",
            "CapabilityBoundingSet": "", "ProtectSystem": "strict", "ProtectHome": "yes",
            "PrivateTmp": "yes", "PrivateDevices": "yes", "ProtectKernelTunables": "yes",
            "ProtectKernelModules": "yes", "ProtectControlGroups": "yes",
            "RestrictAddressFamilies": "AF_UNIX",
            "ReadWritePaths": "/var/lib/frequenciapp/catalogo /run/frequenciapp/custodia",
            "ReadOnlyPaths": "/etc/frequenciapp/manutencao-go /var/lib/frequenciapp/journal /var/lib/frequenciapp/trava",
        }, {"PartOf": f"{NOME}.service"}, condicao=CONFIG_CUSTODIO)
        executar("systemd-analyze", "--no-pager", f"--root={raiz}", "--generators=no",
                 "--man=no", "--recursive-errors=yes", "verify", str(servico), str(timer),
                 str(custodia_servico))
        print("Candidato, lançador, helper e custodiante verificados em raiz descartável.")
    resultado = executar("systemd-analyze", "--no-pager", "--iterations=2",
                         "--base-time=2026-11-29 05:31:00 UTC", "calendar", CALENDARIO)
    for esperado in ("2026-11-30 05:30:00 UTC", "2026-12-01 05:30:00 UTC"):
        exigir(esperado in resultado, f"Próximo disparo esperado ausente: {esperado}")
    print(resultado, end="")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binario", type=Path)
    parser.add_argument("lancador", type=Path)
    parser.add_argument("helper", type=Path)
    parser.add_argument("custodia", type=Path)
    parser.add_argument("scratch", type=Path)
    args = parser.parse_args()
    try:
        validar(args.binario, args.lancador, args.helper, args.custodia, args.scratch)
    except subprocess.CalledProcessError as erro:
        parser.exit(1, f"{erro}\n{erro.stderr}")
    except (ValueError, OSError, KeyError, configparser.Error) as erro:
        parser.exit(1, f"{erro}\n")


if __name__ == "__main__":
    main()

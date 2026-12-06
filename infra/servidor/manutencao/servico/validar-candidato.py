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
GUARDIAO = "/usr/local/libexec/frequenciapp/frequenciapp-guardiao-trava"
NOME_CUSTODIO = "frequenciapp-custodiar-catalogo"
NOME_GUARDIAO = "frequenciapp-guardiao-trava"
TRAVA_DE_ATIVACAO = "/etc/frequenciapp/manutencao-go/agendamento-backup-candidato"
CONFIG_CUSTODIO = "/etc/frequenciapp/custodia/custodiante.json"
CONFIG_GUARDIAO = "/etc/frequenciapp/guardiao/guardiao.json"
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


def analisar_socket(arquivo, servico):
    unidade = UnidadeSistema(interpolation=None, delimiters=("=",))
    with arquivo.open(encoding="utf-8") as entrada:
        unidade.read_file(entrada)
    exigir(set(unidade.sections()) == {"Unit", "Socket"}, f"{arquivo.name}: seções inesperadas")
    exigir(unidade["Unit"].get("RefuseManualStart") == "yes", f"{arquivo.name}: guarda ausente")
    exigir(unidade["Socket"].get("Service") == servico, f"{arquivo.name}: serviço divergente")
    exigir(unidade["Socket"].get("Accept") == "no", f"{arquivo.name}: Accept divergente")


def executar(*args):
    resultado = subprocess.run(args, env=AMBIENTE, capture_output=True, text=True, check=True)
    exigir(not resultado.stderr.strip(), resultado.stderr.strip())
    return resultado.stdout


def conferir_estatico(binario, rotulo):
    elf = executar("readelf", "-W", "-l", "-d", str(binario.resolve()))
    exigir("INTERP" not in elf and "(NEEDED)" not in elf, f"{rotulo} não é estático")


def validar(binario, lancador, helper, custodia, guardiao, scratch):
    info = scratch.stat()
    exigir(scratch.resolve() == scratch.absolute() and stat.S_ISDIR(info.st_mode)
           and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700,
           "O scratch deve ser um diretório canônico, próprio e com modo 0700")
    for caminho, rotulo in ((binario, "Executor"), (lancador, "Lançador"),
                            (helper, "Helper"), (custodia, "Custodiante"),
                            (guardiao, "Guardião")):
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
            (Path("/usr/bin/false"), "/usr/bin/false"),
            (Path("/usr/bin/true"), "/usr/bin/true"),
            (binario, EXECUTAVEL),
            (lancador, LANCADOR),
            (helper, HELPER),
            (custodia, CUSTODIO),
            (guardiao, GUARDIAO),
        ):
            arquivo = raiz / destino.lstrip("/")
            arquivo.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(origem, arquivo)
        for caminho in ("var/lib/frequenciapp", "var/lib/frequenciapp/catalogo",
                        "var/lib/frequenciapp/journal", "var/lib/frequenciapp/trava",
                        "var/lib/frequenciapp/backup", "var/lib/frequenciapp/custodia", "run/frequenciapp",
                        "run/frequenciapp/prova", "run/frequenciapp/journal", "run/frequenciapp/custodia",
                        "run/frequenciapp/guardiao", "etc/frequenciapp/custodia",
                        "etc/frequenciapp/guardiao", "etc/dbus-1/system.d",
                        "var/lib/frequenciapp/guardiao",
                        "var/log/frequenciapp"):
            (raiz / caminho).mkdir(parents=True, exist_ok=True)
        servico = unidades / f"{NOME}.service"
        timer = unidades / f"{NOME}.timer"
        custodia_servico = unidades / f"{NOME_CUSTODIO}.service"
        guardiao_servico = unidades / f"{NOME_GUARDIAO}.service"
        prova_socket = unidades / "frequenciapp-prova.socket"
        journal_socket = unidades / "frequenciapp-journal.socket"
        catalogo_socket = unidades / "frequenciapp-catalogo.socket"
        guardiao_socket = unidades / "frequenciapp-guardiao.socket"
        ativacao_prova = unidades / "frequenciapp-prova-ativacao.service"
        entrada_cron = unidades / "frequenciapp-manutencao-backup-entrada.service"
        for arquivo in (servico, timer, custodia_servico, guardiao_servico, prova_socket,
                        journal_socket, catalogo_socket, guardiao_socket, ativacao_prova, entrada_cron):
            shutil.copyfile(DIRETORIO / arquivo.name, arquivo)
        shutil.copyfile(DIRETORIO / "org.frequenciapp.guardiao.conf",
                        raiz / "etc/dbus-1/system.d/org.frequenciapp.guardiao.conf")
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
            "ReadWritePaths": "/var/lib/frequenciapp/backup /var/lib/frequenciapp/journal /var/lib/frequenciapp/custodia /run/frequenciapp/prova /run/frequenciapp/journal",
            "ReadOnlyPaths": "/etc/frequenciapp/manutencao-go /var/lib/frequenciapp/catalogo /run/frequenciapp/custodia /run/frequenciapp/guardiao",
            "Sockets": "frequenciapp-prova.socket frequenciapp-journal.socket",
        }, {"Requires": f"{NOME_CUSTODIO}.service frequenciapp-guardiao.socket frequenciapp-prova.socket frequenciapp-journal.socket",
           "After": f"{NOME_CUSTODIO}.service frequenciapp-guardiao.socket frequenciapp-prova.socket frequenciapp-journal.socket"})
        analisar(timer, "Timer", {
            "OnCalendar": CALENDARIO, "AccuracySec": "1s", "RandomizedDelaySec": "0",
            "Persistent": "no", "Unit": servico.name,
        })
        analisar(custodia_servico, "Service", {
            "Type": "notify", "User": "frequenciapp-custodia", "Group": "frequenciapp-custodia",
            "WorkingDirectory": "/", "UnsetEnvironment": "LD_AUDIT LD_LIBRARY_PATH LD_PRELOAD TZ ZONEINFO",
            "ExecStart": f"/usr/bin/env -i -- {CUSTODIO} {CONFIG_CUSTODIO}",
            "StandardInput": "null", "StandardOutput": "journal", "StandardError": "journal",
            "Restart": "no", "TimeoutStartSec": "7min", "TimeoutStopSec": "30s",
            "KillMode": "control-group", "UMask": "0077", "NoNewPrivileges": "yes",
            "CapabilityBoundingSet": "", "ProtectSystem": "strict", "ProtectHome": "yes",
            "PrivateTmp": "yes", "PrivateDevices": "yes", "ProtectKernelTunables": "yes",
            "ProtectKernelModules": "yes", "ProtectControlGroups": "yes",
            "RestrictAddressFamilies": "AF_UNIX",
            "ReadWritePaths": "/var/lib/frequenciapp/catalogo",
            "ReadOnlyPaths": "/etc/frequenciapp/custodia /var/lib/frequenciapp/journal",
            "Sockets": "frequenciapp-catalogo.socket",
        }, {"Requires": "frequenciapp-catalogo.socket frequenciapp-guardiao.socket",
            "After": "frequenciapp-catalogo.socket frequenciapp-guardiao.socket"}, condicao=CONFIG_CUSTODIO)
        analisar(guardiao_servico, "Service", {
            "Type": "notify", "User": "frequenciapp-guardiao", "Group": "frequenciapp-guardiao",
            "SupplementaryGroups": "frequenciapp-trava",
            "Sockets": "frequenciapp-guardiao.socket", "WorkingDirectory": "/",
            "UnsetEnvironment": "LD_AUDIT LD_LIBRARY_PATH LD_PRELOAD TZ ZONEINFO",
            "ExecStart": f"/usr/bin/env -i -- {GUARDIAO} {CONFIG_GUARDIAO}",
            "StandardInput": "null", "StandardOutput": "journal", "StandardError": "journal",
            "Restart": "on-failure", "RestartSec": "1s", "TimeoutStartSec": "2min",
            "TimeoutStopSec": "30s", "KillMode": "control-group", "UMask": "0077",
            "NoNewPrivileges": "yes", "CapabilityBoundingSet": "", "ProtectSystem": "strict",
            "ProtectHome": "yes", "PrivateTmp": "yes", "PrivateDevices": "yes",
            "ProtectKernelTunables": "yes", "ProtectKernelModules": "yes",
            "ProtectControlGroups": "yes", "RestrictAddressFamilies": "AF_UNIX",
            "ReadWritePaths": "/var/lib/frequenciapp/guardiao",
            "ReadOnlyPaths": "/etc/frequenciapp/guardiao /var/lib/frequenciapp/trava",
            "FileDescriptorStoreMax": "1", "FileDescriptorStorePreserve": "yes",
            "NotifyAccess": "main",
        }, {"Requires": "frequenciapp-guardiao.socket", "After": "frequenciapp-guardiao.socket"},
        condicao=CONFIG_GUARDIAO)
        analisar_socket(prova_socket, "frequenciapp-prova-ativacao.service")
        analisar_socket(journal_socket, "frequenciapp-prova-ativacao.service")
        analisar_socket(catalogo_socket, f"{NOME_CUSTODIO}.service")
        analisar_socket(guardiao_socket, f"{NOME_GUARDIAO}.service")
        executar("systemd-analyze", "--no-pager", f"--root={raiz}", "--generators=no",
                 "--man=no", "--recursive-errors=yes", "verify", str(servico), str(timer),
                 str(custodia_servico), str(guardiao_servico), str(prova_socket),
                 str(journal_socket), str(catalogo_socket), str(guardiao_socket), str(ativacao_prova),
                 str(entrada_cron))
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
    parser.add_argument("guardiao", type=Path)
    parser.add_argument("scratch", type=Path)
    args = parser.parse_args()
    try:
        validar(args.binario, args.lancador, args.helper, args.custodia, args.guardiao, args.scratch)
    except subprocess.CalledProcessError as erro:
        parser.exit(1, f"{erro}\n{erro.stderr}")
    except (ValueError, OSError, KeyError, configparser.Error) as erro:
        parser.exit(1, f"{erro}\n")


if __name__ == "__main__":
    main()

# Supervisiona o ensaio descartável; somente o custodiante recebe o cofre gravável.
import json
import os
import pathlib
import subprocess
import sys
import time


def ensaiar(rodada, comando):
    cofre = rodada / "cofre"
    troca = rodada / "troca-custodia"
    # Não abrir estes caminhos no namespace do executor para escrita.
    cofre.mkdir(mode=0o700)
    troca.mkdir(mode=0o700)
    base = ["/usr/bin/setpriv", "--no-new-privs", "/usr/bin/bwrap", "--unshare-all",
            "--unshare-user", "--disable-userns", "--cap-drop", "ALL", "--die-with-parent",
            "--new-session", "--clearenv"]
    pos = comando.index("--chdir")
    cmd = comando[:pos] + ["--ro-bind", str(cofre), "/tmp/cofre", "--bind", str(troca), "/tmp/troca-custodia"] + comando[pos:]
    os.umask(0o077)
    processado = {}
    with subprocess.Popen(cmd) as executor:
        try:
            while executor.poll() is None:
                for pasta in troca.glob("pedido-*"):
                    if pasta not in processado and (pasta / "fixar").is_file():
                        pedido = (pasta / "fixar").read_bytes()
                        dados = json.loads(pedido)
                        ator = base + ["--ro-bind", str(rodada / "custodiante"), "/ator",
                                      "--ro-bind", str(pasta / "origem"), "/origem",
                                      "--bind", str(cofre), "/cofre", "--chdir", "/", "/ator"]
                        subprocess.run(ator + ["fixar"], input=pedido, check=True, timeout=5)
                        if dados["Fase"] == "backup_encerrado":
                            subprocess.run(ator + ["concluir"], input=pedido, check=True, timeout=5)
                        processado[pasta] = dados
                        (pasta / "fixado").touch(exist_ok=False)
                for pasta, dados in processado.items():
                    if (pasta / "adulterar").is_file() and not (pasta / "adulterado").exists():
                        vinculo = dados["Vinculo"]
                        # Simula corrupção física fora do contrato do custodiante, já dentro do SQL.
                        assert dados["Fase"] == "backup_alterado"
                        assert len(vinculo["IntencaoSHA256"]) == 64 and vinculo["IntencaoSHA256"].isalnum()
                        nome = vinculo["Manifesto"]["Membros"][0]["Nome"]
                        assert nome.startswith("frequenciapp-") and pathlib.Path(nome).name == nome
                        with (cofre / vinculo["IntencaoSHA256"] / nome).open("ab") as dump:
                            dump.write(b"x")
                            dump.flush()
                            os.fsync(dump.fileno())
                        (pasta / "adulterado").write_text("alterado\n")
                time.sleep(0.01)
        finally:
            if executor.poll() is None:
                executor.terminate()
        return executor.wait()


if __name__ == "__main__":
    sys.exit(ensaiar(pathlib.Path(sys.argv[1]), sys.argv[2:]))

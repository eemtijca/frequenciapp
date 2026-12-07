# Laboratório Podman rootless do candidato

Artefatos sintéticos para qualificar o ambiente antes de executar o candidato. Não são instalados pelo candidato e não contêm dados, sockets ou credenciais de produção.

## Base adquirida

- Rootfs: Ubuntu 24.04 minimal cloud image.
- SHA-256 do rootfs: `7ef68ddc7d1f2a6d630debcb7744f4721f6b3ae44a7dd6d40de49fdb488e6574`.
- Imagem importada: `localhost/fa-lab-ubuntu-systemd:24.04`.
- Digest da imagem: `sha256:1b648edd492531a9a3a38ebe051b2866ecaad20b8d57f5137f37700b352b7bef`.
- Execução: Podman rootless, `--systemd=always`, `--cgroupns=private`, `--network=none`, sem `--privileged`, sem mounts do host.

O rootfs cloud precisa de ajustes de laboratório para o systemd chegar a `running`:

```bash
systemctl mask systemd-remount-fs.service systemd-resolved.service
systemctl set-default multi-user.target
```

## Resultado

Passaram:

- systemd 255 como PID 1;
- D-Bus interno;
- cgroup v2 privado;
- socket activation;
- `Type=notify`;
- FDSTORE em `systemctl restart` e em `SIGKILL` com `Restart=on-failure`;
- `DumpFileDescriptorStore` no D-Bus interno com política específica para o UID dedicado;
- concorrente independente sem adquirir o `flock`.

Bloquearam:

- após `systemctl stop`, a unidade foi coletada e o store foi liberado, apesar de `FileDescriptorStorePreserve=yes`; o concorrente adquiriu o `flock`;
- a unidade com o hardening do candidato (`CapabilityBoundingSet=` vazio, `ProtectSystem=strict`, etc.) falhou no systemd aninhado rootless com `Failed to keep CAP_SYS_ADMIN: Operation not permitted`.

A bateria do PR não foi executada. Não se deve contornar com `--privileged`, `--cap-add SYS_ADMIN`, montagem do cgroup do host ou remoção das proteções.

## Uso dos arquivos

- `labhelper_linux.go`: helper estático para socket, notify, FDSTORE, concorrente e testes de isolamento.
- `units/`: unidades sintéticas.
- `org.frequenciapp.lab.conf`: política D-Bus para o usuário `labguard`.

O helper e as unidades usam apenas caminhos `/run/lab` e o usuário sintético `labguard`.

## Correções posteriores

- As unidades reais não usam `env -i`; a captura de `LISTEN_*` e `NOTIFY_SOCKET` ocorre antes da limpeza.
- O guardião usa autorização inicial, preparação durável e sessão; uma preparação órfã ou sessão sem descritor bloqueia nova aquisição.
- O teste de parada explícita não deve ser usado como prova de continuidade; a unidade pode ser coletada e o store liberado. A sessão durável é a barreira contra reaquisição.
- O hardening completo continua pendente de ambiente com `CAP_SYS_ADMIN` efetivo.

## Evidência da unidade real do guardião

Além das unidades sintéticas, a unidade real do guardião foi executada no Podman rootless com `ExecStart` direto, `Type=notify`, FDSTORE e D-Bus interno:

- primeira aquisição criou preparação, session após a prova do FDSTORE e removeu a preparação;
- `DumpFileDescriptorStore` devolveu `trava` com o dispositivo/inode esperados;
- concorrente independente ficou bloqueado;
- `LAB_SENTINEL` não apareceu em `/proc/<MainPID>/environ`, comprovando a limpeza do ambiente;
- após parada/coleta e reativação por socket, a sessão sem descritor fez o guardião sair com 78, sem READY, sem nova trava e com a pendência preservada.

O hardening completo continua pendente; a unidade de laboratório usa menos proteções que a unidade candidata.

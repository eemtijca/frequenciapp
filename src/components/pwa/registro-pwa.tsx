"use client";

// Registro do service worker e aviso de atualização. Também detecta
// perda de conexão para orientar enquanto o aplicativo está offline.
import { useEffect, useState } from "react";
import { AvisoFlutuante, AvisoPersistente } from "@/components/ui/mui/avisos";
import { avisosPublicos } from "@/lib/avisos";

export default function RegistroPwa() {
  const [atualizacao, setAtualizacao] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

    let recarregando = false;
    // A primeira vez que o worker assume não recarrega a página: só uma
    // troca de versão depois de já haver controle pede recarga.
    let controladorConhecido = navigator.serviceWorker.controller;
    async function registrar() {
      try {
        const registro = await navigator.serviceWorker.register("/sw.js", { scope: "/" });

        registro.addEventListener("updatefound", () => {
          const novo = registro.installing;
          if (!novo) return;
          const anterior = navigator.serviceWorker.controller ?? registro.active;
          const ehAtualizacao = anterior !== null && anterior !== novo;
          novo.addEventListener("statechange", () => {
            // No WebKit a ativação pode definir o controlador antes deste evento;
            // só há atualização quando um worker anterior já existia.
            if (novo.state === "installed" && ehAtualizacao) {
              setAtualizacao(novo);
            }
          });
        });
      } catch {
        // Sem service worker: o aplicativo segue funcionando online.
      }
    }

    function aoTrocarControlador() {
      const controlador = navigator.serviceWorker.controller;
      if (recarregando || !controlador || controlador === controladorConhecido) return;
      if (controladorConhecido === null) {
        controladorConhecido = controlador;
        return;
      }
      controladorConhecido = controlador;
      recarregando = true;
      window.location.reload();
    }

    function aoFicarOnline() {
      avisosPublicos.avisarSucesso("Conexão de volta.", undefined, "pwa-online");
    }

    function aoFicarOffline() {
      avisosPublicos.avisarErro(new Error("Você está sem conexão."), {
        contexto: "Você está sem conexão.",
        descricao: "As marcações não salvas precisam de internet para sincronizar.",
        id: "pwa-offline",
      });
    }

    void registrar();
    navigator.serviceWorker.addEventListener("controllerchange", aoTrocarControlador);
    window.addEventListener("online", aoFicarOnline);
    window.addEventListener("offline", aoFicarOffline);

    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", aoTrocarControlador);
      window.removeEventListener("online", aoFicarOnline);
      window.removeEventListener("offline", aoFicarOffline);
    };
  }, []);

  function aplicarAtualizacao() {
    atualizacao?.postMessage({ tipo: "pular-espera" });
    setAtualizacao(null);
  }

  if (!atualizacao) return null;

  return (
    <AvisoPersistente>
      <AvisoFlutuante
        severidade="info"
        aoFechar={() => setAtualizacao(null)}
        acao={{ rotulo: "Atualizar", executar: aplicarAtualizacao }}
      >
        Versão nova do aplicativo disponível. Toque em Atualizar para recarregar.
      </AvisoFlutuante>
    </AvisoPersistente>
  );
}

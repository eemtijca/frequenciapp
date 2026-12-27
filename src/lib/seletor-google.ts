// Abre o Google Picker para escolher um arquivo da conta autorizada pela administração.
import { pedir } from "./api-cliente";

interface DocumentoEscolhido {
  id?: string;
  name?: string;
}

interface RespostaPicker {
  action?: string;
  docs?: DocumentoEscolhido[];
}

interface JanelaPicker {
  setVisible(visivel: boolean): void;
}

interface ConstrutorPicker {
  setOAuthToken(token: string): ConstrutorPicker;
  setDeveloperKey(chave: string): ConstrutorPicker;
  setAppId(id: string): ConstrutorPicker;
  setOrigin(origem: string): ConstrutorPicker;
  addView(vista: VistaPicker): ConstrutorPicker;
  setCallback(callback: (resposta: RespostaPicker) => void): ConstrutorPicker;
  build(): JanelaPicker;
}

interface VistaPicker {
  setMode(modo: string): VistaPicker;
}

interface ApiPicker {
  PickerBuilder: new () => ConstrutorPicker;
  DocsView: new (id: string) => VistaPicker;
  DocsViewMode: { LIST: string };
  ViewId: { SPREADSHEETS: string };
  Action: { PICKED: string };
}

declare global {
  interface Window {
    gapi?: { load(nome: string, pronto: () => void): void };
    google?: { picker: ApiPicker };
  }
}

let carregamento: Promise<void> | null = null;

function carregarPicker(): Promise<void> {
  if (window.google?.picker) return Promise.resolve();
  if (carregamento) return carregamento;
  carregamento = new Promise<void>((resolver, rejeitar) => {
    const carregarApi = () => {
      if (!window.gapi) {
        rejeitar(new Error("Biblioteca Google indisponível."));
        return;
      }
      window.gapi.load("picker", () => {
        if (window.google?.picker) resolver();
        else rejeitar(new Error("Seletor Google indisponível."));
      });
    };
    if (window.gapi) {
      carregarApi();
      return;
    }
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.onload = carregarApi;
    script.onerror = () => rejeitar(new Error("Biblioteca Google indisponível."));
    document.head.append(script);
  }).catch((erro: unknown) => {
    carregamento = null;
    throw erro;
  });
  return carregamento;
}

export async function escolherPlanilhaGoogle(
  finalidade: "FREQUENCIA" | "SAIDAS" | "PARCIAL" = "FREQUENCIA",
): Promise<{ id: string; nome?: string } | null> {
  const dados = await pedir<{ acesso: string; pickerApiKey: string; projectNumber: string }>(
    `/api/planilha/google/acesso?finalidade=${finalidade}`,
  );
  await carregarPicker();
  const api = window.google?.picker;
  if (!api) throw new Error("Seletor Google indisponível.");
  return new Promise((resolver, rejeitar) => {
    const vista = new api.DocsView(api.ViewId.SPREADSHEETS).setMode(api.DocsViewMode.LIST);
    const picker = new api.PickerBuilder()
      .setOAuthToken(dados.acesso)
      .setDeveloperKey(dados.pickerApiKey)
      .setAppId(dados.projectNumber)
      .setOrigin(window.location.origin)
      .addView(vista)
      .setCallback((resposta) => {
        if (resposta.action === "cancel") return resolver(null);
        if (resposta.action !== api.Action.PICKED) return;
        const arquivo = resposta.docs?.[0];
        if (!arquivo?.id) return rejeitar(new Error("Nenhuma planilha foi escolhida."));
        resolver({ id: arquivo.id, nome: arquivo.name });
      })
      .build();
    picker.setVisible(true);
  });
}

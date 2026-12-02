import { useEffect, useRef, useState } from "react";
import { appConfig, hasAiBackend } from "@/lib/app-config";
import {
  deleteGeneratedImage,
  cleanupGeneratedImagesCache,
  listGeneratedImages,
  saveGeneratedImage,
  type GeneratedImageRecord,
} from "@/lib/app-data";
import { cleanupPaintProAiCache, compressImageForAi, sendPaintProChat, type AssistantImage } from "@/lib/paintpro-ai";
import AppLayout from "@/components/AppLayout";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import ReactMarkdown from "react-markdown";
import { Camera, Sparkles, Send, Loader2, Image as ImageIcon, Trash2, ChevronDown, ChevronUp, X, Wand2, Lightbulb } from "lucide-react";

type Msg = {
  role: "user" | "assistant";
  content: string;
  image?: AssistantImage | null;
};

type ScannerSessionState = {
  photoName: string | null;
  photoUrl: string | null;
  messages: Msg[];
};

const SCANNER_SESSION_KEY = "paintpro.scanner-session.v1";
const CAMERA_PENDING_KEY = "paintpro.camera-pending";
const MAX_SESSION_MESSAGES = 20;

const INITIAL_MESSAGES: Msg[] = [
  {
    role: "assistant",
    content:
      "Ciao! Sono il tuo **assistente decoratore**. Posso leggere logistica, preventivi e calendario, aiutarti sui cicli applicativi e generare anteprime immagine quando il backend AI e' attivo.",
  },
];

const PROMPT_HELPERS = [
  {
    id: "image",
    label: "Genera immagine",
    icon: Wand2,
    prompt:
      "Voglio generare un'immagine partendo dalla foto caricata. Modifica solo le pareti interne/esterne interessate senza toccare nient'altro: mantieni invariati pavimento, soffitto, mobili, infissi, porte, finestre, tetto, vegetazione, ombre, luce e prospettiva. Applica il colore RAL/NCS ... sulle pareti e il colore ... sui bordi di finestre/porte/cornici. Risultato realistico da decoratore professionista, senza aggiungere scritte, loghi o oggetti.",
  },
  {
    id: "advice",
    label: "Consiglio",
    icon: Lightbulb,
    prompt:
      "Ho bisogno di un consiglio tecnico da decoratore. Analizza questa situazione: ... . Dimmi il ciclo di lavoro consigliato, preparazione del fondo, materiali/prodotti da usare, numero di mani, tempi indicativi, errori da evitare e se devo comprare qualcosa che non risulta nella mia logistica.",
  },
];

function sanitizeSessionMessages(messages: Msg[]) {
  return messages.slice(-MAX_SESSION_MESSAGES).map((message) => ({
    role: message.role,
    content: message.content,
    image: null,
  }));
}

function readScannerSession(): ScannerSessionState | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.sessionStorage.getItem(SCANNER_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ScannerSessionState>;

    return {
      photoName: parsed.photoName ?? null,
      photoUrl: parsed.photoUrl ?? null,
      messages:
        Array.isArray(parsed.messages) && parsed.messages.length > 0
          ? sanitizeSessionMessages(parsed.messages as Msg[])
          : INITIAL_MESSAGES,
    };
  } catch {
    return null;
  }
}

function writeScannerSession(state: ScannerSessionState) {
  if (typeof window === "undefined") return;

  const nextState = {
    ...state,
    messages: sanitizeSessionMessages(state.messages),
  };

  try {
    window.sessionStorage.setItem(SCANNER_SESSION_KEY, JSON.stringify(nextState));
  } catch {
    const withoutPhoto = {
      ...nextState,
      photoName: null,
      photoUrl: null,
    };
    try {
      window.sessionStorage.setItem(SCANNER_SESSION_KEY, JSON.stringify(withoutPhoto));
    } catch {
      window.sessionStorage.removeItem(SCANNER_SESSION_KEY);
    }
  }
}

export default function Scanner() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const chatBoxRef = useRef<HTMLDivElement>(null);
  const [initialSession] = useState(readScannerSession);

  const [photoName, setPhotoName] = useState<string | null>(initialSession?.photoName ?? null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(initialSession?.photoUrl ?? null);
  const [uploading, setUploading] = useState(false);

  const [messages, setMessages] = useState<Msg[]>(initialSession?.messages ?? INITIAL_MESSAGES);
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);

  const [history, setHistory] = useState<GeneratedImageRecord[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);

  useEffect(() => {
    if (chatBoxRef.current) chatBoxRef.current.scrollTop = chatBoxRef.current.scrollHeight;
  }, [messages]);

  useEffect(() => {
    cleanupPaintProAiCache();
    cleanupGeneratedImagesCache();
    loadHistory();
    // Some Android phones close the browser tab while the camera app is open: the app
    // reloads and the shot never arrives. Tell the user instead of failing silently.
    try {
      const pending = Number(window.sessionStorage.getItem(CAMERA_PENDING_KEY));
      window.sessionStorage.removeItem(CAMERA_PENDING_KEY);
      if (pending && Date.now() - pending < 10 * 60 * 1000) {
        toast.warning("Il telefono ha ricaricato l'app durante lo scatto e la foto non e' arrivata. Scatta con la fotocamera del telefono e poi usa «Scegli dalla galleria».", { duration: 12000 });
      }
    } catch {
      // sessionStorage not available: nothing to report
    }
  }, []);

  useEffect(() => {
    writeScannerSession({ photoName, photoUrl, messages });
  }, [photoName, photoUrl, messages]);

  async function loadHistory() {
    try {
      setHistory(await listGeneratedImages());
    } catch {
      toast.error("Errore cronologia");
    }
  }

  async function handlePhotoChange(e: React.ChangeEvent<HTMLInputElement>) {
    try { window.sessionStorage.removeItem(CAMERA_PENDING_KEY); } catch { /* ignore */ }
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size === 0) {
      toast.error("Il telefono non ha passato la foto all'app. Riprova o usa «Scegli dalla galleria».");
      e.target.value = "";
      return;
    }

    setUploading(true);
    try {
      const compressed = await compressImageForAi(file);
      await new Promise<void>((resolve, reject) => {
        const preview = new Image();
        preview.onload = () => resolve();
        preview.onerror = () => reject(new Error("La foto e' stata convertita ma non si apre sul telefono. Prova un'altra foto."));
        preview.src = compressed;
      });
      setPhotoUrl(compressed);
      setPhotoName(file.name);
      toast.success("Foto ottimizzata e pronta");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Errore preparazione foto");
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  function clearPhoto() {
    setPhotoName(null);
    setPhotoUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (cameraInputRef.current) cameraInputRef.current.value = "";
  }

  function applyPromptHelper(helperId: string) {
    const helper = PROMPT_HELPERS.find((item) => item.id === helperId);
    if (!helper) return;
    setChatInput(helper.prompt);
    toast.success(`${helper.label} pronto da completare`);
  }

  async function sendChat() {
    if (!chatInput.trim() || chatLoading) return;

    const userMsg: Msg = { role: "user", content: chatInput.trim() };
    const newMessages = [...messages, userMsg];
    setMessages(newMessages);
    setChatInput("");
    setChatLoading(true);

    try {
      const data = await sendPaintProChat(
        newMessages.map(({ role, content }) => ({ role, content })),
        photoUrl,
      );

      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: data.content || "...", image: data.image ?? null },
      ]);

      if (data.image && !data.savedToHistory) {
        await saveGeneratedImage({
          source_url: photoUrl,
          result_url: data.image.url,
          prompt: data.image.prompt,
          color_code: data.image.colore,
          zone: data.image.zona,
        });
      }

      if (data.image) {
        await loadHistory();
      }
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Errore di rete");
    } finally {
      setChatLoading(false);
    }
  }

  async function removeHistoryImage(id: string) {
    try {
      await deleteGeneratedImage(id);
      await loadHistory();
      toast.success("Eliminata");
    } catch {
      toast.error("Errore eliminazione");
    }
  }

  return (
    <AppLayout title="Scanner & AI" subtitle="Foto e assistente locale-first">
      <Card className="p-4 mb-4">
        <div className="flex items-center justify-between mb-2">
          <Label className="text-xs uppercase tracking-wider text-muted-foreground font-semibold">
            Foto superficie
          </Label>
          {photoUrl && (
            <button
              type="button"
              onClick={clearPhoto}
              className="text-xs text-muted-foreground hover:text-destructive flex items-center gap-1"
            >
              <X className="h-3 w-3" /> Rimuovi
            </button>
          )}
        </div>

        <div className="relative rounded-xl overflow-hidden bg-muted border-2 border-dashed border-border min-h-[180px] flex items-center justify-center">
          {photoUrl ? (
            <>
              <img
                src={photoUrl}
                alt="Foto"
                className="w-full max-h-[320px] object-contain"
                onError={() => {
                  setPhotoUrl(null);
                  setPhotoName(null);
                  toast.error("Anteprima non disponibile. Ricarica la foto in formato JPEG o PNG.");
                }}
              />
              {uploading && (
                <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                  <Loader2 className="h-6 w-6 animate-spin text-white" />
                </div>
              )}
              {!uploading && (
                <div className="absolute bottom-2 right-2 bg-success/90 text-success-foreground text-[10px] px-2 py-1 rounded-full font-medium">
                  Pronta per AI
                </div>
              )}
            </>
          ) : (
            <div className="text-center p-8">
              <Camera className="h-10 w-10 mx-auto mb-2 text-muted-foreground" />
              <p className="font-medium text-sm">Scegli una foto o scattane una</p>
              <p className="text-xs text-muted-foreground mt-1">Facciata, parete, stanza</p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2 mt-3">
          <Button type="button" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
            Scegli dalla galleria
          </Button>
          <Button type="button" variant="outline" onClick={() => { try { window.sessionStorage.setItem(CAMERA_PENDING_KEY, String(Date.now())); } catch { /* ignore */ } cameraInputRef.current?.click(); }} disabled={uploading}>
            Scatta foto
          </Button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handlePhotoChange}
          className="hidden"
        />
        <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" onChange={handlePhotoChange} className="hidden" />

        {photoName && (
          <p className="text-[11px] text-muted-foreground mt-2">
            File locale: {photoName}
          </p>
        )}
      </Card>

      {history.length > 0 && (
        <Card className="p-4 mb-4">
          <button
            type="button"
            onClick={() => setHistoryOpen((value) => !value)}
            className="w-full flex items-center justify-between"
          >
            <div className="flex items-center gap-2">
              <ImageIcon className="h-4 w-4 text-accent" />
              <span className="font-semibold text-sm">Anteprime generate ({history.length})</span>
            </div>
            {historyOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>

          {historyOpen && (
            <div className="mt-3 grid grid-cols-2 gap-2">
              {history.map((img) => (
                <div key={img.id} className="relative group rounded-lg overflow-hidden bg-muted">
                  <img src={img.result_url} alt={img.prompt} className="w-full aspect-square object-cover" />
                  <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 to-transparent p-2">
                    <p className="text-[10px] text-white truncate">{img.color_code ?? img.zone}</p>
                  </div>
                  <button
                    onClick={() => removeHistoryImage(img.id)}
                    className="absolute top-1 right-1 h-7 w-7 rounded-full bg-black/60 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <Card className="p-4">
        <div className="flex items-center gap-2 mb-3">
          <Sparkles className="h-4 w-4 text-accent" />
          <h2 className="font-semibold">Assistente tuttofare</h2>
          <span className="text-[10px] text-muted-foreground ml-auto">
            dati {appConfig.appMode} • AI {appConfig.aiMode} • backend {hasAiBackend ? "ok" : "mancante"}
          </span>
        </div>

        <div className="mb-3 grid grid-cols-2 gap-2">
          {PROMPT_HELPERS.map(({ id, label, icon: Icon }) => (
            <Button
              key={id}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => applyPromptHelper(id)}
              className="h-9 justify-start gap-2 text-xs"
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </Button>
          ))}
        </div>

        <div ref={chatBoxRef} className="h-[360px] overflow-y-auto scrollbar-thin space-y-3 pr-1 mb-3">
          {messages.map((message, index) => (
            <div key={index} className={`flex ${message.role === "user" ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                  message.role === "user"
                    ? "bg-accent text-accent-foreground rounded-tr-sm"
                    : "bg-muted text-foreground rounded-tl-sm"
                }`}
              >
                {message.role === "assistant" ? (
                  <>
                    <div className="prose prose-sm max-w-none prose-p:my-1 prose-ul:my-1 prose-strong:text-foreground">
                      <ReactMarkdown>{message.content || "..."}</ReactMarkdown>
                    </div>
                    {message.image && (
                      <div className="mt-2 rounded-xl overflow-hidden border border-border">
                        <img src={message.image.url} alt={message.image.prompt} className="w-full" />
                        {(message.image.colore || message.image.zona) && (
                          <div className="px-2 py-1 bg-background/80 text-[10px] text-muted-foreground">
                            {[message.image.zona, message.image.colore].filter(Boolean).join(" • ")}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  message.content
                )}
              </div>
            </div>
          ))}

          {chatLoading && (
            <div className="flex justify-start">
              <div className="bg-muted rounded-2xl rounded-tl-sm px-3.5 py-2.5">
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              </div>
            </div>
          )}
        </div>

        <div className="flex gap-2">
          <Input
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") sendChat();
            }}
            placeholder={
              photoUrl
                ? "es. genera un'anteprima color RAL 7016 sulla parete..."
                : "es. quanta vernice serve per 40m²?"
            }
            disabled={chatLoading}
            className="flex-1"
          />
          <Button
            onClick={sendChat}
            disabled={chatLoading || !chatInput.trim()}
            size="icon"
            className="bg-accent hover:bg-accent/90 text-accent-foreground"
          >
            <Send className="h-4 w-4" />
          </Button>
        </div>
      </Card>
    </AppLayout>
  );
}

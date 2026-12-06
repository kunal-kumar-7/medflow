import { useEffect, useRef, useState, Fragment, type ReactNode } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Sparkles, X, Send, Loader2, CheckCircle2, AlertCircle, Maximize2, Minimize2, Bot, RotateCcw } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useHospitalData } from "@/contexts/HospitalDataContext";

type Step = { name: string; status: "running" | "done" | "error"; error?: string };
type Msg = { role: "user" | "assistant"; content: string; steps?: Step[] };

const CHAT_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ai-assistant`;

const STEP_LABELS: Record<string, string> = {
  hospital_summary: "Reading hospital overview",
  search_patients: "Looking up patients",
  admit_patient: "Admitting patient",
  update_patient: "Updating patient",
  record_vitals: "Recording vitals",
  discharge_patient: "Discharging patient",
  list_beds: "Checking beds",
  assign_bed: "Assigning bed",
  set_bed_status: "Updating bed",
  list_appointments: "Checking appointments",
  book_appointment: "Booking appointment",
  update_appointment: "Updating appointment",
  search_staff: "Looking up staff",
  add_staff: "Adding staff member",
  update_staff: "Updating staff member",
  create_order: "Placing order",
  update_order: "Updating order",
  list_orders: "Checking orders",
  prescribe_medication: "Prescribing medication",
  list_medications: "Checking medications",
  update_medication: "Updating medication",
  create_bill: "Creating bill",
  list_bills: "Checking bills",
  update_bill: "Updating bill",
  create_alert: "Raising alert",
};

const SUGGESTIONS = [
  "Give me today's hospital overview",
  "Which beds are available?",
  "Admit Asha Rao, 34, fever, condition Fair",
  "Book a follow-up for Ravi tomorrow at 10 AM",
];

const WELCOME: Msg = {
  role: "assistant",
  content: "Hi! I'm the **MedFlow assistant**. Ask me about patients, beds, staff or schedules — or tell me what to do, like *admit a patient*, *move someone to bed A-102*, *book an appointment* or *mark a bill as paid*. I make the change right away.",
};

/** Tiny Markdown renderer: **bold**, *italic*, `code`, bullet and numbered lists, paragraphs. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/g;
  let last = 0, m: RegExpExecArray | null, k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**")) out.push(<strong key={k++} className="font-semibold text-foreground">{t.slice(2, -2)}</strong>);
    else if (t.startsWith("`")) out.push(<code key={k++} className="px-1 rounded bg-muted text-[12px]">{t.slice(1, -1)}</code>);
    else out.push(<em key={k++}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const Tag = list.ordered ? "ol" : "ul";
    blocks.push(<Tag key={blocks.length} className={`${list.ordered ? "list-decimal" : "list-disc"} pl-5 space-y-0.5`}>{list.items.map((it, i) => <li key={i}>{inline(it)}</li>)}</Tag>);
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const num = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || num) {
      const ordered = !!num;
      if (!list || list.ordered !== ordered) { flush(); list = { ordered, items: [] }; }
      list.items.push((bullet ?? num)![1]);
      continue;
    }
    flush();
    if (!line.trim()) continue;
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    blocks.push(heading
      ? <p key={blocks.length} className="font-semibold text-foreground">{inline(heading[1])}</p>
      : <p key={blocks.length}>{inline(line)}</p>);
  }
  flush();
  return <div className="space-y-1.5">{blocks.map((b, i) => <Fragment key={i}>{b}</Fragment>)}</div>;
}

export function AIAssistant() {
  const { isVisitor } = useAuth();
  const { refreshData } = useHospitalData();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [modelLabel, setModelLabel] = useState("AI assistant");
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const refreshTimer = useRef<number>();

  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight }); }, [messages]);
  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);

  // Refresh the app's data as soon as the assistant changes something (debounced).
  const scheduleRefresh = () => {
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => { refreshData(); }, 150);
  };

  const send = async (text?: string) => {
    const content = (text ?? input).trim();
    if (!content || loading) return;
    const history = [...messages, { role: "user" as const, content }];
    setMessages(history);
    setInput("");
    setLoading(true);

    let answer = "";
    let steps: Step[] = [];
    const render = () => setMessages(prev => {
      const msg: Msg = { role: "assistant", content: answer, steps: [...steps] };
      return prev.length > history.length ? [...prev.slice(0, -1), msg] : [...prev, msg];
    });

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || isVisitor) throw new Error("Sign in with a MedFlow account to use the assistant. Visitor mode uses sample data that isn't stored in the database.");
      const resp = await fetch(CHAT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ messages: history.map(({ role, content }) => ({ role, content })) }),
      });
      if (!resp.ok || !resp.body) {
        const err = await resp.json().catch(() => null);
        throw new Error(err?.error || `The assistant is unavailable (error ${resp.status}).`);
      }

      const handle = (data: string) => {
        if (data === "[DONE]") return;
        let ev: any;
        try { ev = JSON.parse(data); } catch { return; }
        const delta = ev.choices?.[0]?.delta?.content;
        if (delta) { answer += delta; render(); return; }
        if (ev.type === "meta" && ev.model) setModelLabel(`${ev.provider} · ${ev.model}`);
        else if (ev.type === "tool") {
          if (ev.status === "running") steps = [...steps, { name: ev.name, status: "running" }];
          else {
            const i = steps.findIndex(s => s.name === ev.name && s.status === "running");
            if (i >= 0) steps = steps.map((s, j) => j === i ? { ...s, status: ev.status, error: ev.error } : s);
          }
          render();
        } else if (ev.type === "action") scheduleRefresh();
      };

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          if (line.startsWith("data: ")) handle(line.slice(6).trim());
        }
      }
      if (buf.startsWith("data: ")) handle(buf.slice(6).trim());
      if (!answer && !steps.length) { answer = "I couldn't generate a reply. Please try again."; render(); }
    } catch (e) {
      setMessages(prev => [...prev, { role: "assistant", content: `⚠️ ${e instanceof Error ? e.message : "Something went wrong."}` }]);
    } finally {
      setLoading(false);
    }
  };

  const panel = expanded
    ? "fixed inset-3 sm:inset-8 z-[100]"
    : "fixed bottom-4 right-4 left-4 sm:left-auto sm:w-[400px] h-[min(600px,calc(100vh-2rem))] z-[100]";

  return (
    <>
      <AnimatePresence>
        {!open && (
          <motion.button
            initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} whileHover={{ scale: 1.06 }} whileTap={{ scale: 0.94 }}
            onClick={() => setOpen(true)}
            aria-label="Open MedFlow assistant"
            className="fixed bottom-5 right-5 z-[100] h-12 pl-4 pr-5 rounded-full bg-primary text-primary-foreground flex items-center gap-2 shadow-lg shadow-black/30 font-medium text-sm"
          >
            <Sparkles size={18} /> Ask AI
          </motion.button>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {open && (
          <>
            {expanded && <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-background/70 backdrop-blur-sm z-[99]" onClick={() => setExpanded(false)} />}
            <motion.div
              initial={{ opacity: 0, y: 16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 16, scale: 0.97 }}
              transition={{ type: "spring", stiffness: 380, damping: 32 }}
              className={`${panel} rounded-2xl border border-border bg-card shadow-2xl shadow-black/40 flex flex-col overflow-hidden`}
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-primary/15 text-primary flex items-center justify-center"><Bot size={16} /></div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground leading-tight">MedFlow assistant</p>
                    <p className="text-[10px] text-muted-foreground truncate">{modelLabel}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button onClick={() => setMessages([WELCOME])} title="New conversation" className="w-8 h-8 rounded-lg hover:bg-muted text-muted-foreground flex items-center justify-center"><RotateCcw size={14} /></button>
                  <button onClick={() => setExpanded(!expanded)} title={expanded ? "Shrink" : "Expand"} className="w-8 h-8 rounded-lg hover:bg-muted text-muted-foreground hidden sm:flex items-center justify-center">{expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
                  <button onClick={() => { setOpen(false); setExpanded(false); }} title="Close" className="w-8 h-8 rounded-lg hover:bg-muted text-muted-foreground flex items-center justify-center"><X size={15} /></button>
                </div>
              </div>

              <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
                {messages.map((m, i) => (
                  <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                    <div className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${m.role === "user" ? "bg-primary text-primary-foreground rounded-br-md whitespace-pre-wrap" : "bg-muted/60 text-foreground/90 rounded-bl-md"}`}>
                      {m.role === "assistant" && m.steps && m.steps.length > 0 && (
                        <div className={`flex flex-col gap-1 ${m.content ? "mb-2 pb-2 border-b border-border/60" : ""}`}>
                          {m.steps.map((s, j) => (
                            <div key={j} title={s.error} className={`flex items-center gap-1.5 text-[11px] ${s.status === "error" ? "text-destructive" : "text-muted-foreground"}`}>
                              {s.status === "running" ? <Loader2 size={11} className="animate-spin" /> : s.status === "done" ? <CheckCircle2 size={11} className="text-emerald-500" /> : <AlertCircle size={11} />}
                              {STEP_LABELS[s.name] ?? s.name}{s.status === "error" ? " — failed" : ""}
                            </div>
                          ))}
                        </div>
                      )}
                      {m.role === "assistant" ? (m.content && <Markdown text={m.content} />) : m.content}
                    </div>
                  </div>
                ))}
                {loading && messages[messages.length - 1]?.role === "user" && (
                  <div className="flex justify-start"><div className="bg-muted/60 rounded-2xl rounded-bl-md px-3.5 py-3"><Loader2 size={15} className="animate-spin text-muted-foreground" /></div></div>
                )}
                {messages.length === 1 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {SUGGESTIONS.map(s => (
                      <button key={s} onClick={() => send(s)} className="text-[11px] px-2.5 py-1.5 rounded-full border border-border text-muted-foreground hover:text-foreground hover:border-primary/50 transition-colors">{s}</button>
                    ))}
                  </div>
                )}
              </div>

              <form onSubmit={e => { e.preventDefault(); send(); }} className="p-3 border-t border-border flex items-end gap-2">
                <textarea
                  ref={inputRef} value={input} rows={1} disabled={loading}
                  onChange={e => setInput(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                  placeholder="Ask or tell the assistant to do something…"
                  className="flex-1 resize-none max-h-32 bg-muted/50 text-sm text-foreground px-3.5 py-2.5 rounded-xl outline-none border border-border focus:border-primary/60 placeholder:text-muted-foreground/60"
                />
                <button type="submit" disabled={loading || !input.trim()} aria-label="Send" className="w-10 h-10 rounded-xl bg-primary text-primary-foreground flex items-center justify-center disabled:opacity-40 shrink-0">
                  {loading ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                </button>
              </form>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}

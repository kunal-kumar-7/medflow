// MedFlow assistant: a hospital-operations AI that can read and change data.
//
// Works with whichever AI provider key is configured (see the shared core
// below): Google Gemini, Anthropic Claude, OpenAI, Groq or OpenRouter. Set ONE
// of these in Supabase → Edge Functions → Secrets:
//   GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, GROQ_API_KEY,
//   OPENROUTER_API_KEY, or AI_API_KEY (provider detected from the key's shape).
// Optional: AI_MODEL to pin a model, AI_PROVIDER / AI_BASE_URL to override.
//
// Security model
// - The caller must be signed in. The function verifies the user's JWT and
//   builds a Supabase client *as that user*, so every read and write goes
//   through the same row-level-security policies as the app (admin, doctor,
//   nurse, receptionist).
// - No service-role key is used anywhere in this function.
//
// GET on this function is a health check: it reports which provider and model
// would be used and whether the key is accepted, without exposing the key.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

// ---- BEGIN shared AI core (identical in Flux and MedFlow) ----

export type AiTool = { name: string; description: string; parameters: Record<string, unknown>; mutates?: string };
export type ChatTurn = { role: "user" | "assistant"; content: string };
export type ToolResult = { ok: boolean; data?: unknown; error?: string };

type ProviderKind = "gemini" | "anthropic" | "openai";
interface Provider { kind: ProviderKind; name: string; key: string; baseUrl: string; model?: string }

const MAX_TOOL_ROUNDS = 6;
let REQUEST_TIMEOUT_MS = 45_000; // per model call, so a stuck provider can't hang the chat

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

class ProviderError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const env = (k: string) => Deno.env.get(k)?.trim() || undefined;

/** Finds the configured key and works out which provider it belongs to. */
export function detectProvider(): Provider | null {
  const sources: [string, string | null][] = [
    ["AI_API_KEY", null], ["GEMINI_API_KEY", "gemini"], ["GOOGLE_API_KEY", "gemini"],
    ["ANTHROPIC_API_KEY", "anthropic"], ["OPENAI_API_KEY", "openai"], ["GROQ_API_KEY", "groq"],
    ["OPENROUTER_API_KEY", "openrouter"],
  ];
  let key: string | undefined, hint: string | null = null;
  for (const [name, h] of sources) { const v = env(name); if (v) { key = v; hint = h; break; } }
  if (!key) return null;

  let name = env("AI_PROVIDER")?.toLowerCase() ?? hint ?? "";
  if (!name) {
    if (key.startsWith("sk-ant-")) name = "anthropic";
    else if (key.startsWith("AIza") || key.startsWith("AQ.")) name = "gemini";
    else if (key.startsWith("gsk_")) name = "groq";
    else if (key.startsWith("sk-or-")) name = "openrouter";
    else name = "openai";
  }
  const model = env("AI_MODEL");
  const custom = env("AI_BASE_URL");
  switch (name) {
    case "gemini": case "google":
      return { kind: "gemini", name: "Google Gemini", key, model, baseUrl: custom ?? "https://generativelanguage.googleapis.com/v1beta" };
    case "anthropic": case "claude":
      return { kind: "anthropic", name: "Anthropic Claude", key, model, baseUrl: custom ?? "https://api.anthropic.com/v1" };
    case "groq":
      return { kind: "openai", name: "Groq", key, model, baseUrl: custom ?? "https://api.groq.com/openai/v1" };
    case "openrouter":
      return { kind: "openai", name: "OpenRouter", key, model, baseUrl: custom ?? "https://openrouter.ai/api/v1" };
    default:
      return { kind: "openai", name: custom ? "OpenAI-compatible" : "OpenAI", key, model, baseUrl: custom ?? "https://api.openai.com/v1" };
  }
}

// ---------- model selection ----------

let cachedModels: { at: number; list: string[] } | null = null;

function versionOf(id: string): number {
  const m = id.match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : 0;
}

/** Ordered list of models to try: the pinned one first, then sensible fallbacks. */
async function candidateModels(p: Provider): Promise<string[]> {
  const pinned = p.model ? [p.model] : [];
  if (p.kind === "anthropic") return [...pinned, "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"];

  if (cachedModels && Date.now() - cachedModels.at < 10 * 60_000) return [...new Set([...pinned, ...cachedModels.list])];

  let discovered: string[] = [];
  try {
    if (p.kind === "gemini") {
      const r = await fetch(`${p.baseUrl}/models?pageSize=1000`, { headers: { "x-goog-api-key": p.key }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new ProviderError(r.status, await r.text());
      const { models = [] } = await r.json() as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
      const ids = models
        .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
        .map((m) => m.name.replace(/^models\//, ""))
        .filter((id) => id.startsWith("gemini-") && !/(image|tts|audio|live|embed|vision|robotics|computer|exp|thinking|native|learnlm|8b)/.test(id));
      const rank = (id: string) => {
        const lite = id.includes("lite"), pro = id.includes("pro"), preview = /preview|latest/.test(id);
        // Flash-Lite first: fast, generous free-tier limits, reliable tool use. Bigger models are fallbacks.
        const tier = lite ? 0 : id.includes("flash") ? 1 : pro ? 2 : 3;
        return tier * 1000 + (preview ? 100 : 0) - versionOf(id) * 10;
      };
      discovered = ids.sort((a, b) => rank(a) - rank(b));
      discovered.splice(Math.min(discovered.length, 2), 0, "gemini-flash-latest");
    } else {
      const r = await fetch(`${p.baseUrl}/models`, { headers: { Authorization: `Bearer ${p.key}` }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new ProviderError(r.status, await r.text());
      const { data = [] } = await r.json() as { data?: { id: string }[] };
      const ids = data.map((m) => m.id);
      const prefs = [/gpt-5[\w.-]*mini$/, /gpt-4\.1-mini$/, /gpt-4o-mini$/, /llama-3\.3-70b/, /gpt-oss-120b/, /claude.*sonnet/, /gemini.*flash/, /mini/, /70b/];
      for (const re of prefs) for (const id of ids) if (re.test(id) && !discovered.includes(id)) discovered.push(id);
      if (!discovered.length) discovered = ids.slice(0, 3);
    }
  } catch (e) {
    if (e instanceof ProviderError && (e.status === 401 || e.status === 403)) throw e;
    console.warn("model discovery failed", e);
  }
  if (!discovered.length) discovered = p.kind === "gemini" ? ["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest"] : ["gpt-4o-mini"];
  cachedModels = { at: Date.now(), list: discovered.slice(0, 5) };
  return [...new Set([...pinned, ...cachedModels.list])];
}

// ---------- provider adapters ----------
// Each adapter runs one model turn: it streams visible text through `emit`
// and returns the tool calls the model asked for (empty when it's done).

type ToolCall = { id: string; name: string; args: Record<string, unknown> };

interface Session {
  turn(model: string, emit: (t: string) => void): Promise<ToolCall[]>;
  addResults(results: { call: ToolCall; result: ToolResult }[]): void;
}

async function failFrom(r: Response): Promise<never> {
  const text = await r.text().catch(() => "");
  let message = text;
  try { const j = JSON.parse(text); message = j.error?.message ?? j.message ?? text; } catch { /* keep raw */ }
  throw new ProviderError(r.status, message.slice(0, 500));
}

async function* sseEvents(r: Response): AsyncGenerator<string> {
  const reader = r.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  if (buf.startsWith("data:")) yield buf.slice(5).trim();
}

let geminiStreamOverride: boolean | null = null; // set by the health check to compare modes

function geminiSession(p: Provider, system: string, history: ChatTurn[], tools: AiTool[]): Session {
  type Part = Record<string, unknown>;
  const contents: { role: string; parts: Part[] }[] = history.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  // Gemini rejects OBJECT schemas with no properties, so omit them for no-arg tools.
  const declarations = tools.map(({ name, description, parameters }) =>
    Object.keys((parameters.properties as object) ?? {}).length ? { name, description, parameters } : { name, description });
  return {
    async turn(model, emit) {
      const stream = geminiStreamOverride ?? env("AI_STREAM") !== "0";
      const url = `${p.baseUrl}/models/${encodeURIComponent(model)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
      const r = await fetch(url, {
        method: "POST",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { "Content-Type": "application/json", "x-goog-api-key": p.key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents,
          // Gemini 3 thinks deeply by default, which is slow under load; chat needs quick turns.
          ...(/^gemini-3/.test(model) ? { generationConfig: { thinkingConfig: { thinkingLevel: env("AI_THINKING") ?? "low" } } } : {}),
          ...(declarations.length ? { tools: [{ functionDeclarations: declarations }], toolConfig: { functionCallingConfig: { mode: "AUTO" } } } : {}),
        }),
      });
      if (!r.ok) await failFrom(r);
      const parts: Part[] = [];
      let blocked = "";
      const take = (chunk: any) => {
        if (chunk.error) throw new ProviderError(chunk.error.code ?? 500, chunk.error.message ?? "Gemini error");
        if (chunk.promptFeedback?.blockReason) blocked = chunk.promptFeedback.blockReason;
        for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
          parts.push(part);
          if (typeof part.text === "string" && !part.thought) emit(part.text);
        }
      };
      if (stream) {
        for await (const data of sseEvents(r)) {
          if (!data) continue;
          let chunk: any;
          try { chunk = JSON.parse(data); } catch { continue; }
          take(chunk);
        }
      } else {
        take(await r.json());
      }
      if (!parts.length && blocked) emit(`I can't help with that request (${blocked.toLowerCase()}).`);
      if (parts.length) contents.push({ role: "model", parts });
      return parts.filter((pt) => pt.functionCall).map((pt, i) => {
        const fc = pt.functionCall as { id?: string; name: string; args?: Record<string, unknown> };
        return { id: fc.id ?? `call_${i}`, name: fc.name, args: fc.args ?? {}, };
      });
    },
    addResults(results) {
      contents.push({
        role: "user",
        parts: results.map(({ call, result }) => ({
          functionResponse: { ...(call.id.startsWith("call_") ? {} : { id: call.id }), name: call.name, response: result },
        })),
      });
    },
  };
}

function anthropicSession(p: Provider, system: string, history: ChatTurn[], tools: AiTool[]): Session {
  const messages: { role: string; content: unknown }[] = history.map((m) => ({ role: m.role, content: m.content }));
  const toolDefs = tools.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));
  return {
    async turn(model, emit) {
      const r = await fetch(`${p.baseUrl}/messages`, {
        method: "POST",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { "Content-Type": "application/json", "x-api-key": p.key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: 8000, system, tools: toolDefs, messages, stream: true }),
      });
      if (!r.ok) await failFrom(r);
      const blocks: any[] = [];
      for await (const data of sseEvents(r)) {
        let ev: any;
        try { ev = JSON.parse(data); } catch { continue; }
        if (ev.type === "content_block_start") blocks[ev.index] = { ...ev.content_block, _json: "" };
        else if (ev.type === "content_block_delta") {
          const b = blocks[ev.index];
          if (ev.delta.type === "text_delta") { b.text = (b.text ?? "") + ev.delta.text; emit(ev.delta.text); }
          else if (ev.delta.type === "input_json_delta") b._json += ev.delta.partial_json;
        } else if (ev.type === "error") throw new ProviderError(529, ev.error?.message ?? "Anthropic error");
      }
      const content = blocks.filter(Boolean).map(({ _json, ...b }) => {
        if (b.type === "tool_use") { try { b.input = _json ? JSON.parse(_json) : {}; } catch { b.input = {}; } }
        return b;
      });
      if (content.length) messages.push({ role: "assistant", content });
      return content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, args: b.input ?? {} }));
    },
    addResults(results) {
      messages.push({
        role: "user",
        content: results.map(({ call, result }) => ({ type: "tool_result", tool_use_id: call.id, content: JSON.stringify(result), is_error: !result.ok })),
      });
    },
  };
}

function openaiSession(p: Provider, system: string, history: ChatTurn[], tools: AiTool[]): Session {
  const messages: Record<string, unknown>[] = [{ role: "system", content: system }, ...history];
  const toolDefs = tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } }));
  return {
    async turn(model, emit) {
      const r = await fetch(`${p.baseUrl}/chat/completions`, {
        method: "POST",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
        body: JSON.stringify({ model, messages, tools: toolDefs, tool_choice: "auto" }),
      });
      if (!r.ok) await failFrom(r);
      const out = await r.json();
      const msg = out.choices?.[0]?.message ?? {};
      if (msg.content) emit(msg.content);
      messages.push({ role: "assistant", content: msg.content ?? "", ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}) });
      return (msg.tool_calls ?? []).map((c: any) => {
        let args = {};
        try { args = JSON.parse(c.function.arguments || "{}"); } catch { /* empty */ }
        return { id: c.id, name: c.function.name, args };
      });
    },
    addResults(results) {
      for (const { call, result } of results) messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    },
  };
}

function friendlyError(e: unknown, appName: string): string {
  if (e instanceof ProviderError) {
    if (e.status === 401 || e.status === 403) return `${appName}'s AI key was rejected by the provider. An admin needs to check the key in the Supabase function secrets. (${e.message.slice(0, 160)})`;
    if (e.status === 429) return `${appName} has hit the AI provider's rate limit. Wait a minute and try again.`;
    if (e.status === 400) return `The AI provider rejected the request: ${e.message.slice(0, 200)}`;
    return `The AI provider returned an error (${e.status}). Please try again.`;
  }
  return `${appName} hit an error. Please try again.`;
}

/** Health check used by GET: confirms the key works and which model would be used. */
export async function healthCheck(params: URLSearchParams) {
  if (params.get("stream") === "0") geminiStreamOverride = false;
  if (params.get("stream") === "1") geminiStreamOverride = true;
  const saved = REQUEST_TIMEOUT_MS;
  if (params.get("timeout")) REQUEST_TIMEOUT_MS = Math.min(Number(params.get("timeout")) || saved, 140_000);
  try { return await runHealthCheck(params); } finally { geminiStreamOverride = null; REQUEST_TIMEOUT_MS = saved; }
}

async function runHealthCheck(params: URLSearchParams) {
  const deep = params.has("deep");
  const p = detectProvider();
  if (!p) return { configured: false, error: "No AI key set. Add GEMINI_API_KEY (or another provider's key) to the function secrets." };
  try {
    const pinned = params.get("deep");
    const models = pinned ? [pinned] : await candidateModels(p);
    const result: Record<string, unknown> = { configured: true, provider: p.name, model: models[0], fallbacks: models.slice(1) };
    if (deep) {
      for (const model of models.slice(0, 2)) {
        const started = Date.now();
        try {
          let text = "";
          const s = { gemini: geminiSession, anthropic: anthropicSession, openai: openaiSession }[p.kind](p, "Reply with the single word: ok", [{ role: "user", content: "ping" }], []);
          await s.turn(model, (t) => { text += t; });
          // Tool-use self-test: the model must call a tool and use its result. Touches no data.
          const probe: AiTool = { name: "add_numbers", description: "Adds two numbers and returns the sum.", parameters: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] } };
          const t2 = { gemini: geminiSession, anthropic: anthropicSession, openai: openaiSession }[p.kind](p, "You must use the add_numbers tool for any arithmetic, then reply with just the number.", [{ role: "user", content: "What is 17 + 25?" }], [probe]);
          let answer = "";
          const calls = await t2.turn(model, (t) => { answer += t; });
          if (calls.length) {
            t2.addResults(calls.map((call) => ({ call, result: { ok: true, data: { sum: Number(call.args.a) + Number(call.args.b) } } })));
            answer = "";
            await t2.turn(model, (t) => { answer += t; });
          }
          return { ...result, model, ms: Date.now() - started, reply: text.trim().slice(0, 40), toolCall: calls[0] ? { name: calls[0].name, args: calls[0].args } : null, toolAnswer: answer.trim().slice(0, 40), ok: calls.length > 0 && answer.includes("42") };
        } catch (e) { result[`error_${model}`] = `${Date.now() - started}ms ` + (e instanceof ProviderError ? `${e.status}: ${e.message.slice(0, 160)}` : String(e)); }
      }
      return { ...result, ok: false };
    }
    return { ...result, ok: true };
  } catch (e) {
    return { configured: true, provider: p.name, ok: false, error: e instanceof ProviderError ? `${e.status}: ${e.message.slice(0, 200)}` : String(e) };
  }
}

/**
 * Runs the conversation with tool use and returns an SSE stream in the
 * OpenAI-like shape `data: {choices:[{delta:{content}}]}` that the web client
 * reads. Extra events `data: {"type":"action",...}` tell the client which
 * tables changed so the UI can refresh straight away.
 */
export function runAgentStream(opts: {
  appName: string;
  system: string;
  history: ChatTurn[];
  tools: AiTool[];
  runTool: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      const emit = (text: string) => text && send({ choices: [{ delta: { content: text } }] });
      try {
        const p = detectProvider();
        if (!p) { emit(`⚠️ ${opts.appName} AI isn't configured yet: add GEMINI_API_KEY (or another AI provider key) to the Supabase Edge Function secrets.`); return; }
        const session = { gemini: geminiSession, anthropic: anthropicSession, openai: openaiSession }[p.kind](p, opts.system, opts.history, opts.tools);
        const models = await candidateModels(p);
        let modelIndex = 0;
        send({ type: "meta", provider: p.name, model: models[0] });

        let wroteText = false;
        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
          let calls: ToolCall[] | null = null;
          // Try the preferred model; on quota / availability errors fall back to the next one.
          while (calls === null) {
            let emitted = false;
            try {
              calls = await session.turn(models[modelIndex], (t) => {
                if (!t) return;
                if (!emitted && wroteText) emit("\n\n");
                emitted = true; wroteText = true; emit(t);
              });
            } catch (e) {
              const timedOut = e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError");
              const retryable = timedOut || e instanceof ProviderError && [404, 429, 500, 503, 529].includes(e.status) || (e instanceof ProviderError && e.status === 400 && /model|not found|not supported/i.test(e.message));
              console.warn(`model ${models[modelIndex]} failed`, e);
              if (!retryable || emitted || modelIndex >= models.length - 1) throw e;
              modelIndex++;
              send({ type: "meta", provider: p.name, model: models[modelIndex] });
            }
          }
          if (!calls.length) break;
          if (round === MAX_TOOL_ROUNDS) { emit("\n\n(Stopped after several steps. Ask me to continue if needed.)"); break; }

          const results = [];
          for (const call of calls) {
            const tool = opts.tools.find((t) => t.name === call.name);
            send({ type: "tool", name: call.name, status: "running" });
            let result: ToolResult;
            try { result = tool ? await opts.runTool(call.name, call.args) : { ok: false, error: `Unknown tool ${call.name}` }; }
            catch (e) { result = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
            send({ type: "tool", name: call.name, status: result.ok ? "done" : "error", error: result.error });
            if (result.ok && tool?.mutates) send({ type: "action", table: tool.mutates, tool: call.name });
            results.push({ call, result });
          }
          session.addResults(results);
        }
      } catch (err) {
        console.error("ai error", err);
        emit(`\n\n⚠️ ${friendlyError(err, opts.appName)}`);
      } finally {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { ...corsHeaders, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
}

/** Parses the request body into a clean chat history (last 20 turns, starting with the user). */
export function parseHistory(body: { messages?: { role: string; content: string }[] }): ChatTurn[] {
  const history = (body.messages ?? [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-20)
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content.slice(0, 20000) }));
  while (history.length && history[0].role !== "user") history.shift();
  return history;
}

// ---- END shared AI core ----

// ---------- MedFlow tools ----------

const tools: AiTool[] = [
  {
    name: "hospital_summary",
    description: "Live overview: patient counts by condition, bed occupancy, today's appointments, pending orders, unpaid bills, staff on duty and unread alerts.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "search_patients",
    description: "Find patients by name, diagnosis, doctor, ward or bed. Returns id, name, age, gender, condition, diagnosis, doctor, bed, ward, status, allergies and admission date. Use it to get a patient's id before changing anything about them.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to match; empty lists recent patients" },
        status: { type: "string", enum: ["active", "discharged", "any"] },
      },
      required: ["query"],
    },
  },
  {
    name: "admit_patient",
    mutates: "patients",
    description: "Register / admit a new patient. Optionally put them in a bed by bed number (it must be available).",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string" },
        age: { type: "integer" },
        gender: { type: "string", enum: ["Male", "Female", "Other"] },
        condition: { type: "string", enum: ["Critical", "Fair", "Stable", "Good"] },
        diagnosis: { type: "string" },
        doctor: { type: "string" },
        ward: { type: "string" },
        bed_number: { type: "string", description: "e.g. A-101; leave empty to keep unassigned" },
        blood_group: { type: "string" },
        allergies: { type: "array", items: { type: "string" } },
        phone: { type: "string" },
        emergency_contact: { type: "string" },
        address: { type: "string" },
      },
      required: ["name"],
    },
  },
  {
    name: "update_patient",
    mutates: "patients",
    description: "Change an existing patient's details by id (condition, diagnosis, doctor, ward, contact info, allergies). Only include fields that change.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        age: { type: "integer" },
        gender: { type: "string" },
        condition: { type: "string", enum: ["Critical", "Fair", "Stable", "Good"] },
        diagnosis: { type: "string" },
        doctor: { type: "string" },
        ward: { type: "string" },
        blood_group: { type: "string" },
        allergies: { type: "array", items: { type: "string" } },
        phone: { type: "string" },
        emergency_contact: { type: "string" },
        address: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "record_vitals",
    mutates: "patients",
    description: "Record a new set of vitals for a patient (any subset).",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Patient id" },
        heart_rate: { type: "number" },
        blood_pressure: { type: "string", description: "e.g. 120/80" },
        temperature: { type: "number", description: "°F" },
        oxygen_saturation: { type: "number" },
        respiratory_rate: { type: "number" },
      },
      required: ["id"],
    },
  },
  {
    name: "discharge_patient",
    mutates: "patients",
    description: "Discharge a patient by id: marks them discharged and frees their bed for cleaning.",
    parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "list_beds",
    description: "List beds with number, ward, floor, status and occupant.",
    parameters: {
      type: "object",
      properties: { status: { type: "string", enum: ["available", "occupied", "maintenance", "cleaning", "any"] }, ward: { type: "string" } },
      required: ["status"],
    },
  },
  {
    name: "assign_bed",
    mutates: "beds",
    description: "Move a patient into a bed by bed number. Frees their previous bed.",
    parameters: {
      type: "object",
      properties: { patient_id: { type: "string" }, bed_number: { type: "string" } },
      required: ["patient_id", "bed_number"],
    },
  },
  {
    name: "set_bed_status",
    mutates: "beds",
    description: "Set an unoccupied bed's status (available, maintenance, cleaning).",
    parameters: {
      type: "object",
      properties: { bed_number: { type: "string" }, status: { type: "string", enum: ["available", "maintenance", "cleaning"] } },
      required: ["bed_number", "status"],
    },
  },
  {
    name: "list_appointments",
    description: "List appointments, optionally for one date (YYYY-MM-DD) and/or status.",
    parameters: {
      type: "object",
      properties: { date: { type: "string" }, status: { type: "string", enum: ["confirmed", "pending", "cancelled", "completed", "any"] } },
    },
  },
  {
    name: "book_appointment",
    mutates: "appointments",
    description: "Book an appointment. If the patient exists, pass patient_id too.",
    parameters: {
      type: "object",
      properties: {
        patient_name: { type: "string" },
        patient_id: { type: "string" },
        doctor: { type: "string" },
        date: { type: "string", description: "YYYY-MM-DD" },
        time: { type: "string", description: "e.g. 10:30 AM" },
        type: { type: "string", description: "Consultation, Follow-up, Check-up, Surgery…" },
        phone: { type: "string" },
        notes: { type: "string" },
        status: { type: "string", enum: ["confirmed", "pending"] },
      },
      required: ["patient_name", "doctor", "date", "time", "type"],
    },
  },
  {
    name: "update_appointment",
    mutates: "appointments",
    description: "Change an appointment by id: status, date, time, doctor or notes.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        status: { type: "string", enum: ["confirmed", "pending", "cancelled", "completed"] },
        date: { type: "string" }, time: { type: "string" }, doctor: { type: "string" }, notes: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "search_staff",
    description: "Find staff by name, role, department, shift or status.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "add_staff",
    mutates: "staff",
    description: "Add a staff member (admin only).",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string" },
        role: { type: "string", description: "Doctor, Nurse, Surgeon, Technician, Receptionist…" },
        department: { type: "string" },
        shift: { type: "string", enum: ["Day", "Night", "Evening", "Rotating"] },
        phone: { type: "string" },
        email: { type: "string" },
      },
      required: ["name", "role", "department"],
    },
  },
  {
    name: "update_staff",
    mutates: "staff",
    description: "Change a staff member by id: role, department, shift, status (active, on-leave, off-duty), contact.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" }, name: { type: "string" }, role: { type: "string" }, department: { type: "string" },
        shift: { type: "string" }, status: { type: "string", enum: ["active", "on-leave", "off-duty"] },
        phone: { type: "string" }, email: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "create_order",
    mutates: "orders",
    description: "Order a lab test, imaging study or pharmacy item for a patient.",
    parameters: {
      type: "object",
      properties: {
        patient_id: { type: "string" },
        type: { type: "string", enum: ["Lab", "Imaging", "Pharmacy"] },
        test: { type: "string", description: "e.g. CBC, Chest X-ray" },
        doctor: { type: "string" },
        priority: { type: "string", enum: ["routine", "urgent", "stat"] },
      },
      required: ["patient_id", "type", "test", "doctor"],
    },
  },
  {
    name: "update_order",
    mutates: "orders",
    description: "Update an order by id: status and/or result.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" }, status: { type: "string", enum: ["pending", "in-progress", "completed", "cancelled"] }, result: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "list_orders",
    description: "List orders, newest first, optionally by status.",
    parameters: { type: "object", properties: { status: { type: "string", enum: ["pending", "in-progress", "completed", "cancelled", "any"] } } },
  },
  {
    name: "prescribe_medication",
    mutates: "medications",
    description: "Prescribe a medication to a patient.",
    parameters: {
      type: "object",
      properties: {
        patient_id: { type: "string" },
        medication: { type: "string" },
        dosage: { type: "string", description: "e.g. 500 mg" },
        frequency: { type: "string", description: "e.g. Twice daily" },
        doctor: { type: "string" },
        end_date: { type: "string" },
      },
      required: ["patient_id", "medication", "dosage", "frequency", "doctor"],
    },
  },
  {
    name: "list_medications",
    description: "List a patient's medications (or all active ones if no patient_id).",
    parameters: { type: "object", properties: { patient_id: { type: "string" } } },
  },
  {
    name: "update_medication",
    mutates: "medications",
    description: "Change a medication by id: dosage, frequency, status (active, completed, discontinued), end date.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" }, dosage: { type: "string" }, frequency: { type: "string" }, status: { type: "string", enum: ["active", "completed", "discontinued"] }, end_date: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "create_bill",
    mutates: "bills",
    description: "Create a bill for a patient. Amount in USD.",
    parameters: {
      type: "object",
      properties: {
        patient_id: { type: "string" },
        amount: { type: "number" },
        due_date: { type: "string", description: "YYYY-MM-DD; defaults to 30 days from today" },
        items: { type: "array", items: { type: "object", properties: { description: { type: "string" }, amount: { type: "number" } } } },
        insurance_claim_id: { type: "string" },
      },
      required: ["patient_id", "amount"],
    },
  },
  {
    name: "list_bills",
    description: "List bills, optionally filtered by status or patient.",
    parameters: { type: "object", properties: { status: { type: "string", enum: ["pending", "paid", "overdue", "any"] }, patient_id: { type: "string" } } },
  },
  {
    name: "update_bill",
    mutates: "bills",
    description: "Change a bill by id: mark paid / overdue / pending, or change the amount or due date.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" }, status: { type: "string", enum: ["pending", "paid", "overdue"] }, amount: { type: "number" }, due_date: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "create_alert",
    mutates: "alerts",
    description: "Raise an alert for the care team (optionally about a patient).",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        message: { type: "string" },
        type: { type: "string", enum: ["critical", "warning", "info"] },
        priority: { type: "string", enum: ["high", "medium", "low"] },
        patient_id: { type: "string" },
      },
      required: ["title", "message"],
    },
  },
];

const pick = (o: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== "").map((k) => [k, o[k]]));

const today = () => new Date().toISOString().slice(0, 10);
const clean = (q: unknown) => String(q ?? "").replace(/[%,()]/g, " ").trim();

async function runTool(db: SupabaseClient, name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const done = (data: unknown, error: { message: string } | null): ToolResult =>
    error ? { ok: false, error: error.message } : { ok: true, data };
  const nothing = (what: string): ToolResult => ({ ok: false, error: `No ${what} changed: wrong id, or your role doesn't allow it.` });
  const patientName = async (id: unknown) => {
    const { data } = await db.from("patients").select("name").eq("id", String(id)).maybeSingle();
    return data?.name as string | undefined;
  };

  switch (name) {
    case "hospital_summary": {
      const [p, b, a, o, bills, s, al] = await Promise.all([
        db.from("patients").select("condition").eq("status", "active"),
        db.from("beds").select("status"),
        db.from("appointments").select("status").eq("date", today()),
        db.from("orders").select("id", { count: "exact", head: true }).in("status", ["pending", "in-progress"]),
        db.from("bills").select("amount, status").neq("status", "paid"),
        db.from("staff").select("status"),
        db.from("alerts").select("id", { count: "exact", head: true }).eq("is_read", false),
      ]);
      const tally = (rows: Record<string, unknown>[] | null, key: string) =>
        (rows ?? []).reduce<Record<string, number>>((acc, r) => { const k = String(r[key]); acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});
      return {
        ok: true,
        data: {
          active_patients_by_condition: tally(p.data, "condition"),
          beds_by_status: tally(b.data, "status"),
          appointments_today_by_status: tally(a.data, "status"),
          open_orders: o.count ?? 0,
          unpaid_bills: { count: bills.data?.length ?? 0, total: (bills.data ?? []).reduce((s2, r) => s2 + Number(r.amount ?? 0), 0) },
          staff_by_status: tally(s.data, "status"),
          unread_alerts: al.count ?? 0,
        },
      };
    }
    case "search_patients": {
      const q = clean(input.query);
      let req = db.from("patients").select("id, name, age, gender, condition, diagnosis, doctor, bed_number, ward, status, allergies, blood_group, admission_date, vitals").order("created_at", { ascending: false }).limit(40);
      if (q) req = req.or(q.split(/\s+/).flatMap((w) => ["name", "diagnosis", "doctor", "ward", "bed_number"].map((c) => `${c}.ilike.%${w}%`)).join(","));
      if (input.status && input.status !== "any") req = req.eq("status", String(input.status));
      const { data, error } = await req;
      return done(data, error);
    }
    case "admit_patient": {
      let bed: { id: string; number: string } | null = null;
      if (input.bed_number) {
        const { data: b } = await db.from("beds").select("id, number, status").ilike("number", clean(input.bed_number)).maybeSingle();
        if (!b) return { ok: false, error: `Bed ${input.bed_number} not found` };
        if (b.status !== "available") return { ok: false, error: `Bed ${b.number} is ${b.status}, not available` };
        bed = b;
      }
      const row = {
        condition: "Stable", diagnosis: "", status: "active", admission_date: today(),
        ...pick(input, ["name", "age", "gender", "condition", "diagnosis", "doctor", "ward", "blood_group", "allergies", "phone", "emergency_contact", "address"]),
        bed_number: bed?.number ?? "Unassigned",
      };
      const { data, error } = await db.from("patients").insert(row).select("id, name, condition, bed_number").single();
      if (error) return done(null, error);
      if (bed) {
        const { error: e2 } = await db.from("beds").update({ patient_id: data.id, status: "occupied", assigned_date: today() }).eq("id", bed.id);
        if (e2) return { ok: true, data: { ...data, bed_warning: `Patient saved but bed not marked occupied: ${e2.message}` } };
      }
      return done(data, null);
    }
    case "update_patient": {
      const updates = pick(input, ["name", "age", "gender", "condition", "diagnosis", "doctor", "ward", "blood_group", "allergies", "phone", "emergency_contact", "address"]);
      if (!Object.keys(updates).length) return { ok: false, error: "No fields to update" };
      const { data, error } = await db.from("patients").update({ ...updates, updated_at: new Date().toISOString() }).eq("id", String(input.id)).select("id, name, condition, diagnosis, doctor").maybeSingle();
      if (!error && !data) return nothing("patient");
      return done(data, error);
    }
    case "record_vitals": {
      const { data: patient, error: e1 } = await db.from("patients").select("vitals, vitals_history").eq("id", String(input.id)).maybeSingle();
      if (e1 || !patient) return done(null, e1 ?? { message: "Patient not found" });
      const prev = (patient.vitals ?? {}) as Record<string, unknown>;
      const vitals = {
        heartRate: input.heart_rate ?? prev.heartRate ?? null,
        bloodPressure: input.blood_pressure ?? prev.bloodPressure ?? null,
        temperature: input.temperature ?? prev.temperature ?? null,
        oxygenSat: input.oxygen_saturation ?? prev.oxygenSat ?? null,
        ...(input.respiratory_rate !== undefined ? { respiratoryRate: input.respiratory_rate } : {}),
        timestamp: new Date().toISOString(),
      };
      const history = [vitals, ...(patient.vitals_history ?? [])].slice(0, 50);
      const { data, error } = await db.from("patients").update({ vitals, vitals_history: history, updated_at: new Date().toISOString() }).eq("id", String(input.id)).select("id, name, vitals").maybeSingle();
      if (!error && !data) return nothing("patient");
      return done(data, error);
    }
    case "discharge_patient": {
      const id = String(input.id);
      await db.from("beds").update({ patient_id: null, status: "cleaning", assigned_date: null }).eq("patient_id", id);
      const { data, error } = await db.from("patients").update({ status: "discharged", bed_number: "Discharged", discharge_date: today(), updated_at: new Date().toISOString() }).eq("id", id).select("id, name, status").maybeSingle();
      if (!error && !data) return nothing("patient");
      return done(data, error);
    }
    case "list_beds": {
      let req = db.from("beds").select("id, number, ward, floor, status, assigned_date, patient:patients(name)").order("number").limit(200);
      if (input.status && input.status !== "any") req = req.eq("status", String(input.status));
      if (input.ward) req = req.ilike("ward", `%${clean(input.ward)}%`);
      const { data, error } = await req;
      return done(data, error);
    }
    case "assign_bed": {
      const { data: bed, error: e1 } = await db.from("beds").select("id, number, status, patient_id").ilike("number", clean(input.bed_number)).maybeSingle();
      if (e1 || !bed) return done(null, e1 ?? { message: `Bed ${input.bed_number} not found` });
      if (bed.patient_id && bed.patient_id !== input.patient_id) return { ok: false, error: `Bed ${bed.number} is occupied` };
      await db.from("beds").update({ patient_id: null, status: "cleaning", assigned_date: null }).eq("patient_id", String(input.patient_id)).neq("id", bed.id);
      const { data, error } = await db.from("beds").update({ patient_id: input.patient_id, status: "occupied", assigned_date: today() }).eq("id", bed.id).select("id, number").maybeSingle();
      if (error || !data) return error ? done(null, error) : nothing("bed");
      const { error: e2 } = await db.from("patients").update({ bed_number: bed.number, updated_at: new Date().toISOString() }).eq("id", String(input.patient_id));
      return done({ bed: bed.number, patient_id: input.patient_id }, e2);
    }
    case "set_bed_status": {
      const { data, error } = await db.from("beds").update({ status: input.status }).ilike("number", clean(input.bed_number)).is("patient_id", null).select("number, status").maybeSingle();
      if (!error && !data) return { ok: false, error: "Bed not found, occupied, or your role can't change beds." };
      return done(data, error);
    }
    case "list_appointments": {
      let req = db.from("appointments").select("id, patient_name, doctor, date, time, type, status, notes").order("date", { ascending: false }).order("time").limit(60);
      if (input.date) req = req.eq("date", String(input.date));
      if (input.status && input.status !== "any") req = req.eq("status", String(input.status));
      const { data, error } = await req;
      return done(data, error);
    }
    case "book_appointment": {
      const row = { status: "confirmed", ...pick(input, ["patient_name", "patient_id", "doctor", "date", "time", "type", "phone", "notes", "status"]) };
      const { data, error } = await db.from("appointments").insert(row).select("id, patient_name, doctor, date, time, status").single();
      return done(data, error);
    }
    case "update_appointment": {
      const updates = pick(input, ["status", "date", "time", "doctor", "notes"]);
      if (!Object.keys(updates).length) return { ok: false, error: "No fields to update" };
      const { data, error } = await db.from("appointments").update({ ...updates, updated_at: new Date().toISOString() }).eq("id", String(input.id)).select("id, patient_name, date, time, status").maybeSingle();
      if (!error && !data) return nothing("appointment");
      return done(data, error);
    }
    case "search_staff": {
      const q = clean(input.query);
      let req = db.from("staff").select("id, name, role, department, shift, status, phone, email").order("name").limit(60);
      if (q) req = req.or(q.split(/\s+/).flatMap((w) => ["name", "role", "department", "shift", "status"].map((c) => `${c}.ilike.%${w}%`)).join(","));
      const { data, error } = await req;
      return done(data, error);
    }
    case "add_staff": {
      const row = { shift: "Day", status: "active", ...pick(input, ["name", "role", "department", "shift", "phone", "email"]) };
      const { data, error } = await db.from("staff").insert(row).select("id, name, role, department, shift").single();
      return done(data, error);
    }
    case "update_staff": {
      const updates = pick(input, ["name", "role", "department", "shift", "status", "phone", "email"]);
      if (!Object.keys(updates).length) return { ok: false, error: "No fields to update" };
      const { data, error } = await db.from("staff").update(updates).eq("id", String(input.id)).select("id, name, role, shift, status").maybeSingle();
      if (!error && !data) return nothing("staff member");
      return done(data, error);
    }
    case "create_order": {
      const name = await patientName(input.patient_id);
      if (!name) return { ok: false, error: "Patient not found" };
      const row = { priority: "routine", status: "pending", patient_name: name, ...pick(input, ["patient_id", "type", "test", "doctor", "priority"]) };
      const { data, error } = await db.from("orders").insert(row).select("id, patient_name, type, test, priority, status").single();
      return done(data, error);
    }
    case "update_order": {
      const updates = pick(input, ["status", "result"]);
      if (updates.status === "completed") updates.completed_date = today();
      const { data, error } = await db.from("orders").update(updates).eq("id", String(input.id)).select("id, test, status, result").maybeSingle();
      if (!error && !data) return nothing("order");
      return done(data, error);
    }
    case "list_orders": {
      let req = db.from("orders").select("id, patient_name, type, test, doctor, status, priority, result, ordered").order("created_at", { ascending: false }).limit(60);
      if (input.status && input.status !== "any") req = req.eq("status", String(input.status));
      const { data, error } = await req;
      return done(data, error);
    }
    case "prescribe_medication": {
      const name = await patientName(input.patient_id);
      if (!name) return { ok: false, error: "Patient not found" };
      const row = { status: "active", start_date: today(), patient_name: name, ...pick(input, ["patient_id", "medication", "dosage", "frequency", "doctor", "end_date"]) };
      const { data, error } = await db.from("medications").insert(row).select("id, patient_name, medication, dosage, frequency").single();
      return done(data, error);
    }
    case "list_medications": {
      let req = db.from("medications").select("id, patient_name, medication, dosage, frequency, doctor, status, start_date, end_date").order("created_at", { ascending: false }).limit(60);
      if (input.patient_id) req = req.eq("patient_id", String(input.patient_id)); else req = req.eq("status", "active");
      const { data, error } = await req;
      return done(data, error);
    }
    case "update_medication": {
      const updates = pick(input, ["dosage", "frequency", "status", "end_date"]);
      if (!Object.keys(updates).length) return { ok: false, error: "No fields to update" };
      const { data, error } = await db.from("medications").update(updates).eq("id", String(input.id)).select("id, medication, dosage, status").maybeSingle();
      if (!error && !data) return nothing("medication");
      return done(data, error);
    }
    case "create_bill": {
      const name = await patientName(input.patient_id);
      if (!name) return { ok: false, error: "Patient not found" };
      const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
      const row = { status: "pending", due_date: due, items: [], patient_name: name, ...pick(input, ["patient_id", "amount", "due_date", "items", "insurance_claim_id"]) };
      const { data, error } = await db.from("bills").insert(row).select("id, patient_name, amount, due_date, status").single();
      return done(data, error);
    }
    case "list_bills": {
      let req = db.from("bills").select("id, patient_name, amount, status, due_date, insurance_claim_id").order("created_at", { ascending: false }).limit(60);
      if (input.status && input.status !== "any") req = req.eq("status", String(input.status));
      if (input.patient_id) req = req.eq("patient_id", String(input.patient_id));
      const { data, error } = await req;
      return done(data, error);
    }
    case "update_bill": {
      const updates = pick(input, ["status", "amount", "due_date"]);
      if (!Object.keys(updates).length) return { ok: false, error: "No fields to update" };
      const { data, error } = await db.from("bills").update({ ...updates, updated_at: new Date().toISOString() }).eq("id", String(input.id)).select("id, patient_name, amount, status").maybeSingle();
      if (!error && !data) return nothing("bill");
      return done(data, error);
    }
    case "create_alert": {
      const row = { type: "info", priority: "medium", ...pick(input, ["title", "message", "type", "priority", "patient_id"]) };
      const { data, error } = await db.from("alerts").insert(row).select("id, title, type").single();
      return done(data, error);
    }
    default:
      return { ok: false, error: `Unknown tool ${name}` };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method === "GET") return json(await healthCheck(new URL(req.url).searchParams));
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization") ?? "";
  const publicKey = Deno.env.get("SUPABASE_ANON_KEY") ?? req.headers.get("apikey") ?? "";
  const db = createClient(Deno.env.get("SUPABASE_URL")!, publicKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: { user } } = await db.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
  if (!user) return json({ error: "Sign in to use the MedFlow assistant." }, 401);

  let body: { messages?: { role: string; content: string }[] };
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const history = parseHistory(body);
  if (!history.length) return json({ error: "No message" }, 400);

  const [{ data: role }, { data: wards }, { data: doctors }] = await Promise.all([
    db.rpc("get_user_role", { _user_id: user.id }),
    db.from("beds").select("ward"),
    db.from("staff").select("name").ilike("role", "%doctor%").limit(30),
  ]);
  const displayName = (user.user_metadata?.full_name as string) || user.email?.split("@")[0] || "User";
  const wardList = [...new Set((wards ?? []).map((w: { ward: string }) => w.ward))].join(", ");
  const doctorList = (doctors ?? []).map((d: { name: string }) => d.name).join(", ");

  const system = `You are the MedFlow assistant, built into MedFlow, a hospital operations app. You help clinical and admin staff run the hospital, and you can take real actions in the database with your tools: admit and update patients, record vitals, assign beds, discharge, book appointments, manage staff, order tests, prescribe medications, create bills and raise alerts.

How to work:
- Read live data with the tools before answering questions about specific patients, beds, staff or schedules. Never invent ids, names or numbers.
- When asked to do something, do it right away with the matching tool. To act on an existing patient or staff member, look up their id first (search_patients / search_staff). If several match, ask which one.
- If a required detail is missing, ask one short question; otherwise use sensible defaults (today's date, the requesting user's name for doctor if they are a doctor, routine priority).
- After a change, confirm in one short sentence exactly what changed (e.g. "Done — Ravi Kumar is admitted to bed A-102, condition Stable.").
- If a tool returns an error (often a permissions error from the user's role), say plainly what happened and which role could do it.
- You support staff; you don't replace clinical judgement. For dosing or diagnosis questions give general information and suggest confirming with the treating doctor.
- Reply in the same language the user writes in (English, Hindi, Hinglish…). Keep answers short. Use bullet lists; avoid Markdown tables.

Roles in MedFlow: admin can do everything; doctors manage patients, orders and medications; nurses manage medications and vitals; receptionists manage beds, appointments and bills. The database enforces this, so just try and report the result.

The user is ${displayName}, role "${role ?? "receptionist"}". Wards: ${wardList || "none yet"}. Doctors on staff: ${doctorList || "none listed"}. Today is ${today()}.`;

  return runAgentStream({
    appName: "MedFlow",
    system,
    history,
    tools,
    runTool: (name, args) => runTool(db, name, args),
  });
});

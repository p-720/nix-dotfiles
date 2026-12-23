import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

// Token Harbor caps the whole request body at 4 MB for a free account (413 request_too_large) and
// counts the entire conversation, tools and base64 attachments together, not one image. 100 MB needs
// a top-up, so the only lever on this side of the wire is the payload.
//
// Trim in before_provider_request rather than the `context` hook: the cap is on the serialized body,
// and only here is the body visible - system prompt, tools and every re-sent attachment included.
//
// The picture budget is deliberately set below the wall (3.6 of 4.0 MiB): the transport adds headers
// and the gateway may re-serialize, so aiming at exactly 4 MB still 413s.

const MB = 1024 * 1024;
const MAX_BYTES = Math.round(numEnv("PI_TH_MAX_MB", 3.6) * MB);
const TEXT_KEEP = intEnv("PI_TH_TEXT_KIB", 8) * 1024;
// The tail is what the model is actually working on. Trimming it would break the current turn, so the
// last few messages are never touched even when that means the request still goes out over budget.
const KEEP_MSGS = intEnv("PI_TH_KEEP_MSGS", 6);
const DROP_MESSAGES = process.env.PI_TH_DROP_MESSAGES === "1";
const VERBOSE = process.env.PI_TH_VERBOSE === "1";
// Comma list; "*" applies to every provider.
const PROVIDERS = (process.env.PI_TH_PROVIDERS ?? "tokenharbor")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function numEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

type Ref = { holder: any; key: string | number; kind: "image" | "text"; size: number; msg: number };

// Payload blocks differ from pi's own message blocks: openai-completions has already turned
// `{type:"image",data}` into `{type:"image_url",image_url:{url:"data:..."}}`. Both shapes are walked so
// this keeps working if pi stops re-serializing or a second provider is added to PI_TH_PROVIDERS.
function collect(payload: any): Ref[] {
  const refs: Ref[] = [];
  const messages: any[] = Array.isArray(payload?.messages) ? payload.messages : [];
  messages.forEach((m, msg) => {
    const content = m?.content;
    if (typeof content === "string") {
      if (content.length > TEXT_KEEP) refs.push({ holder: m, key: "content", kind: "text", size: content.length, msg });
      return;
    }
    if (!Array.isArray(content)) return;
    content.forEach((block: any, key: number) => {
      if (block?.type === "image_url" && typeof block.image_url?.url === "string") {
        refs.push({ holder: content, key, kind: "image", size: block.image_url.url.length, msg });
      } else if (block?.type === "image" && typeof block.data === "string") {
        refs.push({ holder: content, key, kind: "image", size: block.data.length, msg });
      } else if (block?.type === "text" && typeof block.text === "string" && block.text.length > TEXT_KEEP) {
        refs.push({ holder: content, key, kind: "text", size: block.text.length, msg });
      }
    });
  });
  return refs;
}

function placeholderImage(kib: number): any {
  return { type: "text", text: `[image dropped to fit Token Harbor's request size limit: about ${kib} KiB]` };
}

// Head and tail, not head only: in a tool result the tail is usually the error or the end of the file,
// which is the part that gets read.
function truncateText(text: string): string {
  const head = Math.floor(TEXT_KEEP * 0.6);
  const tail = TEXT_KEEP - head;
  return `${text.slice(0, head)}\n\n[${Math.round((text.length - TEXT_KEEP) / 1024)} KiB cut to fit Token Harbor's request size limit]\n\n${text.slice(-tail)}`;
}

export type TrimResult = { before: number; after: number; images: number; texts: number; dropped: number };

export function trim(payload: any): TrimResult | null {
  const before = bytesOf(payload);
  if (before <= MAX_BYTES) return null;

  let images = 0;
  let texts = 0;
  let dropped = 0;
  const lastTrimmable = (payload?.messages?.length ?? 0) - KEEP_MSGS;

  // Running total instead of re-stringifying the payload after every replacement: a 4 MiB body walked
  // once per candidate block is seconds of blocking work inside the request path.
  let size = before;
  const over = () => size > MAX_BYTES;
  const byKind = (kind: "image" | "text") =>
    collect(payload)
      .filter((r) => r.kind === kind && r.msg < lastTrimmable)
      // Biggest first, oldest first on a tie: one large screenshot is worth more than ten small ones,
      // and the oldest are the least likely to be referenced by the turn in progress.
      .sort((a, b) => b.size - a.size || a.msg - b.msg);

  for (const ref of byKind("image")) {
    if (!over()) break;
    const block = ref.holder[ref.key];
    if (block?.type !== "image" && block?.type !== "image_url") continue; // already replaced
    const cut = placeholderImage(Math.round((ref.size * 0.75) / 1024));
    ref.holder[ref.key] = cut;
    size += bytesOf(cut) - bytesOf(block);
    images++;
  }

  for (const ref of byKind("text")) {
    if (!over()) break;
    const block = ref.holder[ref.key];
    const text = typeof block === "string" ? block : block?.type === "text" ? block.text : null;
    if (typeof text !== "string") continue;
    const cut = truncateText(text);
    ref.holder[ref.key] = typeof block === "string" ? cut : { ...block, text: cut };
    size += bytesOf(cut) - bytesOf(text);
    texts++;
  }

  // Off by default: dropping messages can orphan a tool result from its assistant tool_calls, which the
  // API rejects outright - a hard error instead of a size error. Text truncation is the safe floor.
  while (DROP_MESSAGES && over() && (payload.messages?.length ?? 0) > KEEP_MSGS) {
    const next = payload.messages[0];
    const orphanRisk = next?.role === "tool" || Array.isArray(next?.tool_calls) || next?.role === "assistant";
    if (orphanRisk) break;
    size -= bytesOf(next);
    payload.messages.shift();
    dropped++;
  }

  return { before, after: bytesOf(payload), images, texts, dropped };
}

export default function (pi: ExtensionAPI) {
  pi.on("before_provider_request", (event: any, ctx: any) => {
    const provider = ctx?.model?.provider ?? "";
    if (!PROVIDERS.includes("*") && !PROVIDERS.includes(provider)) return;
    const result = trim(event.payload);
    if (!result) return;
    if (VERBOSE) {
      ctx.ui?.notify(
        `tokenharbor-budget: ${(result.before / MB).toFixed(2)} → ${(result.after / MB).toFixed(2)} MiB` +
        ` (${result.images} images, ${result.texts} texts, ${result.dropped} messages dropped)`,
        { kind: "info" },
      );
    }
    // Returning the payload also keeps pi's transport honest: it sends this object, not a re-serialize.
    return event.payload;
  });
}

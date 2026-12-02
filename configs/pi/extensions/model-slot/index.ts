// Gates one local model endpoint to one agent family at a time.
//
// The gate sits in pi, not in T3 Code: pi waits inside `before_provider_request` until the
// broker hands out a request slot, so a queued thread stays a live, running turn instead of a
// failed one, and T3 needs no change.

import fs from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { SlotClient, type AcquireResult, type QueueInfo, type SlotState, normalizeUrl } from "./client.ts";

interface SlotConfig {
	endpoints: (string | { url: string; maxConcurrent?: number })[];
	maxConcurrent: number;
	familyIdleGraceMs: number;
	humanHoldMs: number;
	askHoldMs: number;
	pauseHoldMs: number;
	turnEndGraceMs: number;
	priorityTtlMs: number;
	notifyAfterMs: number;
	leaseTtlMs: number;
	parkedLeaseMs: number;
}

const DEFAULTS: SlotConfig = {
	endpoints: [],
	maxConcurrent: 1,
	familyIdleGraceMs: 10_000,
	humanHoldMs: 180_000,
	askHoldMs: 300_000,
	pauseHoldMs: 6 * 3_600_000,
	turnEndGraceMs: 60_000,
	priorityTtlMs: 900_000,
	notifyAfterMs: 180_000,
	leaseTtlMs: 30_000,
	parkedLeaseMs: 300_000,
};

function moduleDir(): string | null {
	const url = import.meta.url;
	if (typeof url !== "string" || !url.startsWith("file:")) return null;
	return path.dirname(url.replace(/^file:\/\//, ""));
}

function loadConfig(): SlotConfig {
	const dir = moduleDir();
	const candidates = [
		process.env.PI_SLOT_CONFIG,
		dir === null ? undefined : path.join(dir, "config.json"),
		path.join(process.env.HOME ?? "", ".pi/agent/_extensions/model-slot/config.json"),
	];
	for (const candidate of candidates) {
		if (!candidate) continue;
		try {
			const raw = JSON.parse(fs.readFileSync(candidate, "utf8")) as Partial<SlotConfig>;
			return { ...DEFAULTS, ...raw };
		} catch {
			// Try the next candidate.
		}
	}
	const fromEnv = process.env.PI_SLOT_ENDPOINTS?.trim();
	if (fromEnv) return { ...DEFAULTS, endpoints: fromEnv.split(",").map((entry) => entry.trim()).filter(Boolean) };
	return { ...DEFAULTS };
}

function endpointKeys(cfg: SlotConfig): string[] {
	return cfg.endpoints.map((entry) => normalizeUrl(typeof entry === "string" ? entry : entry.url)).filter(Boolean);
}

function hostOnly(url: string): string {
	const normalized = normalizeUrl(url);
	try {
		const parsed = new URL(normalized.includes("://") ? normalized : `http://${normalized}`);
		const protocol = parsed.protocol.toLowerCase().replace(/:$/, "");
		const pathname = parsed.pathname.replace(/\/+$/, "");
		return `${protocol}://${parsed.hostname.toLowerCase()}${pathname}`;
	} catch {
		return normalized;
	}
}

function gatedEndpoint(cfg: SlotConfig, baseUrl: string | undefined): string | null {
	if (!baseUrl) return null;
	const key = normalizeUrl(baseUrl);
	const bare = hostOnly(baseUrl);
	for (const configured of endpointKeys(cfg)) {
		// A configured entry with no port covers every port on that host: one GPU, one slot, and a
		// server that moves ports does not silently ungate the thread.
		const hasPort = /:\d+(\/|$)/.test(configured.slice(configured.indexOf("://") + 3));
		const entry = hasPort ? configured : hostOnly(configured);
		const request = hasPort ? key : bare;
		if (request === entry || request.startsWith(`${entry}/`)) return configured;
	}
	return null;
}

function secondsOf(ms: number): string {
	return ms < 1000 ? "0s" : `${Math.round(ms / 1000)}s`;
}

function describeQueue(info: QueueInfo): string {
	const parts = [`${info.holders}/${info.max} in use`];
	if (info.ahead > 0) parts.push(`${info.ahead} ahead`);
	if (info.holderLabel !== null) {
		const who = info.holderLabel.split(" · ")[0] ?? info.holderLabel;
		const parked = info.holderParkedMs > 0 ? `, in a tool ${secondsOf(info.holderParkedMs)}` : "";
		parts.push(`holder ${who} ${secondsOf(info.holderMs)}${parked}`);
	}
	return parts.join(", ");
}

function resultText(result: unknown): string {
	if (result === null || typeof result !== "object") return "";
	const record = result as Record<string, unknown>;
	const parts: string[] = [];
	const content = record.content;
	if (Array.isArray(content)) {
		for (const item of content) {
			if (item !== null && typeof item === "object" && (item as Record<string, unknown>).type === "text") {
				const text = (item as Record<string, unknown>).text;
				if (typeof text === "string") parts.push(text);
			}
		}
	}
	if (record.structuredContent !== undefined) {
		try {
			parts.push(JSON.stringify(record.structuredContent));
		} catch {
			// Unserializable results carry nothing to sniff.
		}
	}
	if (typeof record.details === "string") parts.push(record.details);
	return parts.join("\n");
}

function labelFor(ctx: ExtensionContext): string {
	const model = ctx.model;
	const cwd = ctx.cwd.split("/").filter(Boolean).pop() ?? ctx.cwd;
	return `${cwd}${model ? ` · ${model.provider}/${model.id}` : ""}`;
}

const CONNECT_RETRY_MS = 4_000;
const CONNECT_MAX_ATTEMPTS = 10;

export default function (pi: ExtensionAPI) {
	const cfg = loadConfig();
	let client: SlotClient | null = null;
	let lease: string | null = null;
	let leaseEndpoint: string | null = null;
	let parkedLease: string | null = null;
	let parkedForAsk = false;
	let toolsRunning = 0;
	let humanHold = false;
	let toolRegistered = false;
	let selfReported = false;
	let lastConnectAttemptAt = 0;
	let connectAttempts = 0;
	let claimed = false;
	let gaveUpConnecting = false;
	// Edge-triggered so a broker that stays down says it once instead of once per request.
	let brokerLostNotice = false;
	type Waiting = {
		startedAt: number;
		timer: NodeJS.Timeout | null;
		notifiedAt: number | null;
		info: QueueInfo | null;
	};
	const waiting = new Map<string, Waiting>();

	const releaseLease = (): void => {
		if (lease !== null && client !== null) client.release(lease);
		lease = null;
		leaseEndpoint = null;
		// Any tool parking was on this lease; a new one parks from scratch.
		parkedLease = null;
		parkedForAsk = false;
		toolsRunning = 0;
	};

	// `force` skips the retry backoff: a socket that died mid-wait is proof the broker is gone, so
	// waiting out the backoff here would only let the request slip past the gate.
	const ensureClient = async (ctx: ExtensionContext, force = false): Promise<SlotClient | null> => {
		if (client !== null && client.connected) return client;
		// A missing broker is retried instead of latched: a T3 turn gets its own pi process, and
		// one failed attempt at process start would otherwise run the whole thread ungated.
		if (gaveUpConnecting) return null;
		const since = Date.now() - lastConnectAttemptAt;
		if (!force && since < CONNECT_RETRY_MS) return null;
		lastConnectAttemptAt = Date.now();
		connectAttempts += 1;
		const candidate = new SlotClient(labelFor(ctx));
		candidate.onQueue = (reqId, info) => {
			const entry = waiting.get(reqId);
			if (entry === undefined) return;
			entry.info = info;
			const state = describeQueue(info);
			if (entry.notifiedAt === null) {
				// Queuing is invisible in T3 until you say so, and a silent wait reads as a hang.
				entry.notifiedAt = Date.now();
				ctx.ui.notify(`model slot: waiting (${state})`, "info");
			}
			if (entry.timer === null) {
				// Keep saying it: one notice at 3 minutes looks like nothing happened when the turn
				// then sits in the queue for hours behind a holder stuck in a tool.
				const timer = setInterval(() => {
					const live = waiting.get(reqId);
					if (live === undefined) return;
					const now = live.info === null ? state : describeQueue(live.info);
					ctx.ui.notify(`model slot busy: waiting ${secondsOf(Date.now() - live.startedAt)} (${now})`, "info");
				}, cfg.notifyAfterMs);
				timer.unref?.();
				entry.timer = timer;
			}
		};
		candidate.onLeaseRevoked = (event) => {
			if (lease === null || lease !== event.reqId) return;
			const wasAsk = parkedForAsk;
			if (wasAsk) {
				// The hard hold is what walls the slot off. Dropping the lease but keeping it would idle
				// the GPU with nobody allowed in, which is the opposite of giving the slot up.
				humanHold = false;
				client?.hold(false, null);
			}
			releaseLease();
			ctx.ui.notify(
				wasAsk
					? `model slot: gave up the slot after ${secondsOf(event.parkedMs)} waiting on you - answer and this turn re-queues behind whoever is running`
					: `model slot: gave up the slot after ${secondsOf(event.parkedMs)} in a tool - the next request re-queues behind whoever is running`,
				"warning",
			);
		};
		const connected = await candidate.connect();
		if (!connected) {
			if (connectAttempts === 1) ctx.ui.notify("model slot broker unreachable: running ungated until it answers", "warning");
			if (connectAttempts >= CONNECT_MAX_ATTEMPTS) {
				gaveUpConnecting = true;
				ctx.ui.notify(`model slot broker unreachable after ${connectAttempts} attempts: this thread runs ungated`, "error");
			}
			return null;
		}
		client = candidate;
		return candidate;
	};

	const registerAskHuman = (): void => {
		if (toolRegistered) return;
		toolRegistered = true;
		pi.registerTool({
			name: "ask_human",
			label: "Ask human",
			description:
				"Stop and ask the user for a decision before you continue. On a gated local model your request slot stays reserved for you for the ask window, so a quick answer keeps your context warm; past that window the queue runs and your next request waits its turn again.",
			promptSnippet:
				"ask_human: park your work and ask the user for a decision when the next step depends on something only they can decide.",
			promptGuidelines: [
				"Call ask_human instead of guessing when a decision belongs to the human; the model slot is held for them until the ask window runs out.",
				"Never end a turn with an unanswered question in plain text ('want me to…', 'shall I…', 'should I…'). Ask with ask_human and wait: ending the turn hands the model slot to another thread.",
				"Do not use ask_human for routine confirmations or to report finished work.",
			],
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
			parameters: Type.Object({
				question: Type.String({ description: "What you need decided, short and specific." }),
				options: Type.Optional(Type.Array(Type.String({ description: "A possible answer" }))),
			}),
			async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
				if (!ctx.hasUI) {
					return {
						content: [{ type: "text", text: "No interactive surface here. Continue with your best judgement and record what you assumed." }],
						details: { answered: false },
					};
				}
				const options = params.options ?? [];
				const answer = options.length > 0 ? await ctx.ui.select(params.question, options) : await ctx.ui.input(params.question);
				if (answer === undefined || answer === null || answer === "") {
					return {
						content: [{ type: "text", text: "No human answer arrived. Proceed with your best judgement and say what you assumed." }],
						details: { answered: false },
					};
				}
				return { content: [{ type: "text", text: `Human answer: ${answer}` }], details: { answered: true, answer } };
			},
		});
	};

	pi.on("session_start", async (_event, ctx) => {
		releaseLease();
		humanHold = false;
		selfReported = false;
		brokerLostNotice = false;
		// Only sessions that can actually hit a gated endpoint attach to the broker.
		if (gatedEndpoint(cfg, ctx.model?.baseUrl) !== null) {
			registerAskHuman();
			await ensureClient(ctx);
		}
	});

	pi.on("session_shutdown", () => {
		for (const entry of waiting.values()) {
			if (entry.timer !== null) clearInterval(entry.timer);
		}
		waiting.clear();
		releaseLease();
		client?.close();
		client = null;
	});

	// Wait for a slot, saying so once per wait. Never rejects: `unavailable` is the dead-socket case.
	const acquireQueued = async (active: SlotClient, endpoint: string, signal: AbortSignal | undefined): Promise<AcquireResult> => {
		const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const entry = {
			startedAt: Date.now(),
			timer: null as NodeJS.Timeout | null,
			notifiedAt: null as number | null,
			info: null as QueueInfo | null,
		};
		waiting.set(reqId, entry);
		try {
			return await active.acquire(endpoint, signal, reqId);
		} finally {
			if (entry.timer !== null) clearInterval(entry.timer);
			waiting.delete(reqId);
		}
	};

	const warnUngated = (ctx: ExtensionContext): void => {
		if (brokerLostNotice) return;
		brokerLostNotice = true;
		ctx.ui.notify("model slot broker lost: running ungated", "warning");
	};

	// A handler failure here must not fail the turn: waiting is the whole point.
	pi.on("before_provider_request", async (event, ctx) => {
		const endpoint = gatedEndpoint(cfg, ctx.model?.baseUrl);
		if (endpoint === null) return event.payload;
		let active = await ensureClient(ctx);
		if (active === null) return event.payload;
		registerAskHuman();

		// Turn-scoped: a lease taken earlier in this turn covers the rest of its requests, so no
		// other thread can start while this one is mid-turn.
		if (lease !== null && leaseEndpoint === endpoint) return event.payload;
		// Never queue behind a lease this same process left over on a different endpoint.
		releaseLease();

		let result = await acquireQueued(active, endpoint, ctx.signal);
		if (result.status === "unavailable") {
			// A dead socket means the broker is gone (it idle-exits once its last client drops, which is
			// what a finishing subagent leaves behind), not a refusal: raise a new broker - never reuse the
			// dead client - and try again, since ungating on every blip is the pile-up this gate prevents.
			active.close();
			if (client === active) client = null;
			active = await ensureClient(ctx, true);
			if (active === null) {
				warnUngated(ctx);
				return event.payload;
			}
			result = await acquireQueued(active, endpoint, ctx.signal);
		}

		if (result.status === "granted") {
			brokerLostNotice = false;
			lease = result.reqId ?? null;
			leaseEndpoint = endpoint;
			if (claimed) active.priority(true);
			if (result.waitedMs >= cfg.notifyAfterMs) {
				ctx.ui.notify(`model slot: resumed after ${secondsOf(result.waitedMs)} queued`, "info");
			}
			return event.payload;
		}
		if (result.status === "aborted") return event.payload;
		warnUngated(ctx);
		return event.payload;
	});

	// A held lease is only handed back when the turn ends or when this process blocks on another
	// gated process of its own family, which otherwise queues behind the process waiting for it.
	pi.on("agent_end", () => {
		const heldEndpoint = leaseEndpoint;
		releaseLease();
		client?.idle(true);
		// The turn is over but the thought may not be: keep the slot while the human decides whether
		// to answer or `/p`. Handing the model over mid-thought restarts everyone else for nothing.
		if (client !== null && cfg.turnEndGraceMs > 0) client.hold(true, heldEndpoint, cfg.turnEndGraceMs, false);
	});
	pi.on("agent_settled", () => {
		releaseLease();
		client?.idle(true);
	});
	pi.on("session_compact", () => releaseLease());
	pi.on("session_compact_failed", () => releaseLease());

	pi.on("ui_prompt_start", () => {
		if (client === null || humanHold) return;
		humanHold = true;
		// A question the human has not answered yet is not a finished turn: hold until they answer.
		client.hold(true, leaseEndpoint ?? endpointKeys(cfg)[0] ?? null, cfg.askHoldMs);
	});
	pi.on("ui_prompt_end", () => {
		if (client === null || !humanHold) return;
		humanHold = false;
		client.hold(false, null);
	});
	pi.on("input", () => {
		if (client === null || !humanHold) return;
		humanHold = false;
		client.hold(false, null);
	});

	// Family linkage with no T3 change. `delegate_task` in wait mode only names the child thread
	// after that child already finished, so the slot is reserved the moment the call starts; the
	// result text supplies the exact id when it lands. T3 MCP results carry the calling thread's own
	// id as `parentThreadId`, which is how a process announces itself.
	pi.on("tool_execution_start", (event) => {
		if (client === null) return;
		if (!/(delegate_task|t3_thread_launch|create_threads|run_scheduled_task_now)$/.test(event.toolName)) {
			// The turn keeps its lease across tools, so a `docker compose` or build step holds the
			// endpoint while nothing runs on it. Park it: ours, but revocable once its window runs out.
			// ask_human parks on the shorter ask window - a human who walked away is not GPU time.
			const askWindowMs = event.toolName === "ask_human" ? cfg.askHoldMs : null;
			toolsRunning += 1;
			if (toolsRunning === 1 && lease !== null) {
				client.park(lease, askWindowMs ?? undefined);
				parkedLease = lease;
				parkedForAsk = askWindowMs !== null;
			}
			return;
		}
		releaseLease();
		client.reserve();
	});

	pi.on("tool_execution_end", (event) => {
		if (client === null) return;
		if (parkedLease !== null) {
			toolsRunning = Math.max(0, toolsRunning - 1);
			if (toolsRunning === 0) {
				client.unpark(parkedLease);
				parkedLease = null;
				parkedForAsk = false;
			}
		}
		const text = resultText(event.result);
		if (text.length === 0) return;
		for (const match of text.matchAll(/"childThreadId"\s*:\s*"([^"]+)"/g)) client.link(match[1]);
		if (!selfReported && /(orchestrator_capabilities|t3_thread_configure|preview_status)$/.test(event.toolName)) {
			const match = /"parentThreadId"\s*:\s*"([^"]+)"/.exec(text);
			if (match !== null) {
				client.selfId(match[1]);
				selfReported = true;
			}
		}
	});

	pi.on("model_select", (_event, ctx) => {
		if (gatedEndpoint(cfg, ctx.model?.baseUrl) !== null) registerAskHuman();
	});

	// The queue is invisible from the model's side unless it is said out loud: without this the
	// model reads a long wait as the harness being flaky and starts second-guessing its own work.
	pi.on("before_agent_start", (event, ctx) => {
		if (gatedEndpoint(cfg, ctx.model?.baseUrl) === null) return;
		return {
			systemPrompt: `${event.systemPrompt}\n\n## Model slot\nRequests to the active model are arbitrated by a single-slot broker on this machine: one request runs at a time, and a delegated subagent inherits this thread's place in line.\n- A request that had to queue is normal, not a fault. Wait it out; the wait is already paid for.\n- Never end a turn with an unanswered question in prose ("want me to", "shall I", "should I"). Ask with ask_human and wait for the answer: the slot stays yours while they think (for the ask window, then the queue runs and answering re-queues you) and the turn continues in this same context. A turn that ends without asking hands the model to another thread after a short grace, and you re-queue behind everyone.\n- You keep the model for the whole turn, so finish the work you started before stopping; if you must stop, ask_human or state the assumption you are proceeding on.`,
		};
	});

	pi.registerCommand("slot", {
		description: "Show model-slot state: who holds the model, who is queued",
		async handler(_args, ctx) {
			const active = await ensureClient(ctx);
			if (active === null) {
				ctx.ui.notify("model slot: no broker (ungated)", "warning");
				return;
			}
			const state = await active.status();
			if (state === null) {
				ctx.ui.notify("model slot: broker did not answer", "warning");
				return;
			}
			ctx.ui.notify(formatState(state), "info");
		},
	});

	// Human-side controls. The model is parked inside pi, so these only move the broker's view of
	// who the slot belongs to, which is exactly what the waiting window needs.
	const commandClient = (ctx: ExtensionContext): SlotClient | null => {
		if (client === null) ctx.ui.notify("model slot: no broker (ungated)", "warning");
		return client;
	};

	const holdCommand = (ctx: ExtensionContext, on: boolean, ms: number, message: string): void => {
		const active = commandClient(ctx);
		if (active === null) return;
		active.hold(on, endpointKeys(cfg)[0] ?? null, ms);
		ctx.ui.notify(message, "info");
	};

	const pauseDescription = "Hold the model slot for this thread while you think (release with /resume)";
	const pauseHandler = (ctx: ExtensionContext): void =>
		holdCommand(ctx, true, cfg.pauseHoldMs, `model slot: held for this thread (${secondsOf(cfg.pauseHoldMs)}) - no other thread starts until /resume`);
	const resumeHandler = (ctx: ExtensionContext): void => holdCommand(ctx, false, 0, "model slot: hold released, other threads may start");

	for (const name of ["pause", "p"]) {
		pi.registerCommand(name, {
			description: pauseDescription,
			async handler(_args, ctx) {
				pauseHandler(ctx);
			},
		});
	}

	pi.registerCommand("resume", {
		description: "Give up a /pause hold on the model slot",
		async handler(_args, ctx) {
			resumeHandler(ctx);
		},
	});

	pi.registerCommand("immediately", {
		description: "Claim the model slot now: other threads park until this one stops claiming it",
		async handler(args, ctx) {
			const active = commandClient(ctx);
			if (active === null) return;
			const off = /^(off|stop|cancel|release)$/i.test(args.trim());
			active.priority(!off);
			ctx.ui.notify(
				off
					? "model slot: claim released, other threads resume on the next grant"
					: `model slot: claimed for ${secondsOf(cfg.priorityTtlMs)} - other threads park; a request already running is not interrupted; /immediately off gives it up`,
				"info",
			);
			claimed = !off;
		},
	});
}

function formatState(state: SlotState): string {
	const lines: string[] = [`slot broker pid ${state.pid}`];
	for (const endpoint of state.endpoints) {
		lines.push(`${endpoint.url}  max ${endpoint.max}  owner ${endpoint.ownerFamily ?? "none"}`);
		for (const holder of endpoint.holders) {
			const parked = holder.parkedMs > 0 ? `, in a tool ${secondsOf(holder.parkedMs)}` : "";
			lines.push(`  running ${holder.label} (${holder.clientId}) ${secondsOf(holder.heldMs)}${parked}`);
		}
		for (const item of endpoint.queue) {
			lines.push(`  queued  ${item.label} (${item.clientId}) ${secondsOf(item.waitingMs)}`);
		}
		if (endpoint.holders.length === 0 && endpoint.queue.length === 0) lines.push("  idle");
	}
	const byFamily = new Map<string, string[]>();
	for (const client of state.clients) {
		const entry = byFamily.get(client.family) ?? [];
		entry.push(
			`${client.label}${client.threadId ? ` thread ${client.threadId.slice(0, 8)}` : ""}` +
				`${client.holdRemainingMs > 0 ? ` hold ${secondsOf(client.holdRemainingMs)}` : ""}` +
				`${client.priorityRemainingMs > 0 ? ` claimed ${secondsOf(client.priorityRemainingMs)}` : ""}` +
				`${client.children.length > 0 ? ` children ${client.children.length}` : ""}`,
		);
		byFamily.set(client.family, entry);
	}
	for (const [family, members] of byFamily) {
		if (members.length < 2) continue;
		lines.push(`family ${family.slice(0, 8)}: ${members.join(" | ")}`);
	}
	return lines.join("\n");
}

// The broker disappears under a queued request (it idle-exits once its last client drops, which is
// what a finishing subagent leaves behind). The request must still go through, without pi reporting
// an extension error, and the extension must raise a fresh broker instead of latching ungated.
//   node --test ~/.pi/agent/extensions/model-slot/test/broker-loss.test.mts

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { GATED_PORT, type PiRun, plainResponder, runPi, sandbox, scriptedServer } from "./helpers.mts";

const sleep = (ms: number) =>
	new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, ms);
		timer.unref?.();
	});

const readJson = (file: string): Record<string, unknown> | null => {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
	} catch {
		return null;
	}
};

const queueLength = (state: Record<string, unknown> | null): number => {
	if (state === null) return 0;
	const endpoints = state.endpoints as { queue: unknown[] }[];
	return endpoints.reduce((sum, endpoint) => sum + (endpoint.queue?.length ?? 0), 0);
};

test("a broker killed while a request is queued does not error the turn", async (t) => {
	// Long enough that the second pi is still queued when the broker is killed.
	const gated = scriptedServer(GATED_PORT, 3000, plainResponder("slot-ok"));
	await gated.start();
	const box = await sandbox(t, gated.url);
	const socket = box.env.PI_SLOT_SOCKET as string;
	const stateFile = `${socket}.json`;
	const logFile = `${socket}.log`;
	// Every broker this test touches is recorded in the sandbox state file, so cleanup never reaches
	// the user's live broker (which owns a different socket and state file).
	const killed = new Set<number>();
	const killRecordedBroker = (): void => {
		const pid = readJson(stateFile)?.pid;
		if (typeof pid !== "number" || killed.has(pid)) return;
		killed.add(pid);
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	};
	let killOffset = 0;
	t.after(() => killRecordedBroker());
	try {
		const runs = Promise.all([runPi(box.dir, box.env, "slotgated/test", "gate one"), runPi(box.dir, box.env, "slotgated/test", "gate two")]);

		let state: Record<string, unknown> | null = null;
		for (let waited = 0; queueLength(state) === 0 && waited < 20_000; waited += 50) {
			await sleep(50);
			state = readJson(stateFile);
		}
		assert.ok(queueLength(state) > 0, `nothing ever queued; state ${JSON.stringify(state)}`);
		killOffset = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
		killRecordedBroker();

		const results: PiRun[] = await runs;
		for (const run of results) {
			assert.ok(!`${run.out}\n${run.err}`.includes("Extension error"), `pi reported an extension error:\n${run.out}\n${run.err}`);
			assert.equal(run.code, 0, `pi exited non-zero:\n${run.err}`);
			assert.match(run.out.toLowerCase(), /slot-ok/, "the ungated fallback never produced a model response");
		}

		// The extension must have raised a new broker and re-acquired, not silently run the rest ungated.
		const tail = fs.existsSync(logFile) ? fs.readFileSync(logFile).subarray(killOffset).toString("utf8") : "";
		assert.match(tail, /hello /, "no client re-raised the broker after it died");
		assert.match(tail, /grant /, "the revived broker never granted the queued thread");
	} finally {
		await gated.stop();
	}
});

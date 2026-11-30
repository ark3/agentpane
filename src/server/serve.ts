/**
 * `bun run serve` (D36 point 2): installs, builds and runs the server, each
 * run's output in a log file of its own, and runs all three again whenever the
 * server exits with `RESTART_EXIT_CODE`.
 *
 * The server runs in this process's group, and this process outlives a signal
 * without passing it on: a Ctrl-C, or Emacs's `interrupt-process`, reaches the
 * whole group, so the server already has it, and a second copy would read as
 * the second Ctrl-C that skips its shutdown (`installShutdown`). A signal sent
 * to this process's pid alone therefore stops nothing.
 */

import { closeSync, mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** The exit code by which the server asks `bun run serve` to run it again. */
export const RESTART_EXIT_CODE = 75;

/** Set in the server's environment by `bun run serve`, so it knows a restart will be honoured. */
export const SERVE_ENV = "AGENTPANE_SERVE";

/** How many log files are kept, the newest. */
export const KEPT_LOGS = 10;

const LOG_NAME = /^agentpane-\d{8}-\d{6}\.log$/;

/** The log file name for a run started at `at`, in local time; names sort by time. */
export function logFileName(at: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	const date = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}`;
	const time = `${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
	return `agentpane-${date}-${time}.log`;
}

/** Of the names in a log directory, the logs to delete so that `keep` remain. */
export function logsToPrune(names: readonly string[], keep: number): string[] {
	return names
		.filter((name) => LOG_NAME.test(name))
		.sort()
		.slice(0, -keep);
}

function logDirectory(): string {
	return join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "agentpane", "logs");
}

async function run(command: string[], cwd: string, log: number, env?: Record<string, string>): Promise<number> {
	const child = Bun.spawn(command, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", log, log] });
	return await child.exited;
}

async function serve(): Promise<number> {
	const root = resolve(import.meta.dir, "../..");
	const logs = logDirectory();
	mkdirSync(logs, { recursive: true });
	let stopping = false;
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
		process.on(signal, () => {
			stopping = true;
		});
	}
	for (;;) {
		const name = logFileName(new Date());
		for (const old of logsToPrune([...readdirSync(logs), name], KEPT_LOGS)) {
			rmSync(join(logs, old), { force: true });
		}
		const path = join(logs, name);
		const log = openSync(path, "a");
		console.log(`agentpane: logging to ${path}`);
		try {
			for (const [step, command] of [
				["install", [process.execPath, "install", "--frozen-lockfile"]],
				["build", [process.execPath, "run", "build"]],
			] as const) {
				const code = await run([...command], root, log);
				if (code !== 0) {
					console.error(`agentpane: ${step} failed with exit code ${code}; see the log`);
					return code;
				}
				if (stopping) return 0;
			}
			const code = await run([process.execPath, "src/server/index.ts"], root, log, { [SERVE_ENV]: "1" });
			if (code !== RESTART_EXIT_CODE || stopping) {
				console.log(`agentpane: the server exited with code ${code}`);
				return code;
			}
			console.log("agentpane: restarting");
		} finally {
			closeSync(log);
		}
	}
}

if (import.meta.main) process.exit(await serve());

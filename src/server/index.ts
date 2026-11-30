/**
 * Server entry point: the Bun binding, and nothing else.
 *
 * Everything with behaviour lives in `src/server/http/`, behind a plain
 * `fetch(Request) => Response` for the bundle and `connect(send, end)` for the
 * socket (D31), so the server is testable in-process without opening one. This file
 * only decides *where* those are exposed and *what* they are wired to.
 *
 * The wiring is deliberately thin: production dependencies are composed once
 * here, while the transport remains independently testable behind its seams.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PORT, MAX_SOCKET_FRAME_BYTES } from "../shared/protocol.ts";
import { loadApiToken } from "./api-token.ts";
import { createProductionDeps } from "./composition.ts";
import { createApp } from "./http/app.ts";
import type { Connection } from "./http/socket.ts";
import { createStaticHandler } from "./http/static.ts";
import { RESTART_EXIT_CODE, SERVE_ENV } from "./serve.ts";
import { installShutdown } from "./shutdown.ts";
import { readSource } from "./source.ts";

const port = Number(process.env.PORT ?? DEFAULT_PORT);

// Dropped once read, so no agent this server spawns inherits it: a server
// one of them starts was not started by `bun run serve`, and a restart
// would leave nothing to run it again.
const restartable = process.env[SERVE_ENV] === "1";
delete process.env[SERVE_ENV];

// Held only here and handed to `createApp`, never put in `process.env`, where
// every agent this server spawns would inherit it.
let apiToken: string;
try {
	apiToken = loadApiToken();
} catch (err) {
	console.error(err instanceof Error ? err.message : err);
	process.exit(1);
}

const startedSource = readSource();
const clientDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/client");
const productionDeps = createProductionDeps();

const app = createApp({
	...productionDeps,
	apiToken,
	source: { started: startedSource, current: () => readSource() },
	restart: restartable ? () => shutDown(RESTART_EXIT_CODE) : undefined,
	// `Bun.file` is the only runtime-specific piece; the handler itself is
	// tested in `http/static.test.ts` against an injected filesystem.
	staticHandler: createStaticHandler(clientDir, (path) => {
		const file = Bun.file(path);
		return { exists: () => file.exists(), toResponse: () => new Response(file) };
	}),
});

// Loopback only (D8), which keeps the network out; the token above is what
// keeps out a local process that shares this loopback.
const server = Bun.serve<{ connection?: Connection }>({
	hostname: "127.0.0.1",
	port,
	fetch(request, server) {
		if (!app.isSocketRequest(request)) return app.fetch(request);
		const refusal = app.admitUpgrade(request);
		if (refusal) return refusal;
		if (server.upgrade(request, { data: {} })) return undefined;
		return new Response("this path takes a WebSocket upgrade", { status: 426, headers: { upgrade: "websocket" } });
	},
	// The socket (D31). Its limits are set rather than inherited (D31 point
	// 8): the default pings keep an idle socket open, so there is no heartbeat
	// of ours, and `Bun.serve`'s own `idleTimeout`, at its default here, does
	// not reach an upgraded socket; a frame past `maxPayloadLength` closes the
	// socket, which is why a client refuses a prompt over it before sending;
	// and a socket buffered past `backpressureLimit` is closed rather than left
	// to drop frames, a reply among them, so its client detaches and
	// reconnects (D31 point 6). The limit is set far above what live sessions
	// total: a `hello` writes every live session's snapshot and then its reply
	// in one run, and a client refused there cannot close the session that
	// caused it. So it bounds only what is held for a client that has stopped
	// reading; the largest single frame a client takes is a ceiling of its
	// own (D31 point 8).
	websocket: {
		maxPayloadLength: MAX_SOCKET_FRAME_BYTES,
		backpressureLimit: 1024 * 1024 * 1024,
		closeOnBackpressureLimit: true,
		open(ws) {
			ws.data.connection = app.connect(
				(frame) => {
					ws.send(frame);
				},
				(code, reason) => ws.close(code, reason),
			);
		},
		message(ws, message) {
			// A binary frame is no JSON text, and reads as a bad frame.
			ws.data.connection?.receive(typeof message === "string" ? message : "");
		},
		close(ws) {
			ws.data.connection?.close();
		},
	},
});

const shutDown = installShutdown(process, async () => {
	// Explicit shutdown is one of exactly two things that kills an agent
	// subprocess; a dropped browser connection is not the other.
	await app.close();
	await server.stop(true);
});

console.log(`agentpane listening on http://127.0.0.1:${port}`);

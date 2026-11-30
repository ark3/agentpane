import type { HelloResponse } from "$shared/protocol.ts";

/**
 * What the page says of a piece running source behind (D36 point 4), each
 * naming the piece and what brings it current, from the bundle's source,
 * fixed when it was built, and what the `hello` reported. A null on either
 * side of a comparison checks nothing. `piece` says which is behind, so the
 * server's can carry its restart.
 *
 * A page whose source is the checkout's is not told to reload when the
 * server's started source differs: a reload would serve it again, and the
 * server's restart is what is wanted, which the second warning names.
 */
export function staleSourceWarnings(
	bundle: string | null,
	server: HelloResponse["source"] | null,
): { piece: "page" | "server"; text: string }[] {
	const started = server?.started ?? null;
	const current = server?.current ?? null;
	const warnings: { piece: "page" | "server"; text: string }[] = [];
	if (bundle !== null && started !== null && bundle !== started && bundle !== current) {
		warnings.push({ piece: "page", text: "This page is behind the server's code: reload the page." });
	}
	if (started !== null && current !== null && started !== current) {
		warnings.push({ piece: "server", text: "The server is behind its checkout's code: restart the server." });
	}
	return warnings;
}

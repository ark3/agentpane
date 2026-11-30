/**
 * The source a piece of agentpane runs (D36 point 4): the committed `src/`
 * and `emacs/` trees of its checkout, by hash, so a commit that changes only
 * documentation moves nothing. Read by the server, at its start and at each
 * `hello`, by the Emacs helper at its start, and by `vite.config.ts` into the
 * browser bundle. agentpane-mode reads the same string itself
 * (`agentpane--source-of` in emacs/agentpane.el), so the two must agree on
 * its form: the two tree hashes, `src/`'s first, joined by a space.
 */

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** The checkout this file is in, which is the one the server and the helper run from. */
export const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));

/** `checkout`'s committed source, or null where it is no git checkout or git is missing. */
export function readSource(checkout: string = CHECKOUT): string | null {
	try {
		const out = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD:src", "HEAD:emacs"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
		return out.trim().split("\n").join(" ");
	} catch {
		return null;
	}
}

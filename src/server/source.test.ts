import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHECKOUT, readSource } from "./source.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "agentpane-source-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function git(...args: string[]): string {
	return execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], { encoding: "utf8" });
}

function commit(path: string, text: string): void {
	mkdirSync(join(root, path, ".."), { recursive: true });
	writeFileSync(join(root, path), text);
	git("add", path);
	git("commit", "-q", "-m", path);
}

describe("readSource", () => {
	beforeEach(() => {
		git("init", "-q");
		commit("src/a.ts", "a\n");
		commit("emacs/a.el", "a\n");
	});

	it("is the hashes of the committed src and emacs trees", () => {
		const trees = `${git("rev-parse", "HEAD:src").trim()} ${git("rev-parse", "HEAD:emacs").trim()}`;
		expect(readSource(root)).toBe(trees);
	});

	it("does not move for a commit outside src and emacs", () => {
		const before = readSource(root);
		commit("docs/a.md", "a\n");
		expect(readSource(root)).toBe(before);
	});

	it("moves for a commit to either tree, and not for an uncommitted change", () => {
		const first = readSource(root);
		writeFileSync(join(root, "src/a.ts"), "b\n");
		expect(readSource(root)).toBe(first);
		commit("src/a.ts", "b\n");
		const second = readSource(root);
		expect(second).not.toBe(first);
		commit("emacs/a.el", "b\n");
		expect(readSource(root)).not.toBe(second);
	});
});

it("is null for a directory that is no git checkout", () => {
	expect(readSource(root)).toBeNull();
});

it("reads this checkout by default", () => {
	expect(readSource()).toBe(readSource(CHECKOUT));
	expect(readSource()).toMatch(/^[0-9a-f]{40} [0-9a-f]{40}$/);
});

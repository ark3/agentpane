import { describe, expect, it } from "vitest";
import { logFileName, logsToPrune } from "./serve.ts";

describe("logFileName", () => {
	it("names a run by its local start time, so names sort by time", () => {
		expect(logFileName(new Date(2026, 10, 30, 9, 5, 7))).toBe("agentpane-20261130-090507.log");
	});
});

describe("logsToPrune", () => {
	it("keeps the newest logs and leaves files that are not logs", () => {
		const logs = Array.from({ length: 12 }, (_, i) => logFileName(new Date(2026, 10, 30, 9, i, 0)));
		const names = ["notes.txt", ...logs.toReversed()];
		expect(logsToPrune(names, 10)).toEqual(logs.slice(0, 2));
	});

	it("deletes nothing while there are no more than it keeps", () => {
		expect(logsToPrune([logFileName(new Date(2026, 10, 30))], 10)).toEqual([]);
	});
});

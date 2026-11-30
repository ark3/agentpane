import { describe, expect, it } from "vitest";
import { staleSourceWarnings } from "./source.ts";

const RELOAD = { piece: "page", text: expect.stringMatching(/reload the page/) };
const RESTART = { piece: "server", text: expect.stringMatching(/restart the server/) };

describe("staleSourceWarnings (D36 point 4)", () => {
	it("says nothing where every piece runs the checkout's source", () => {
		expect(staleSourceWarnings("a", { started: "a", current: "a" })).toEqual([]);
	});

	it("asks for a reload where the page is behind the server, which is current", () => {
		const warnings = staleSourceWarnings("old", { started: "a", current: "a" });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toEqual(RELOAD);
	});

	it("asks for a restart where the server is behind its checkout, and the page runs what it does", () => {
		const warnings = staleSourceWarnings("a", { started: "a", current: "b" });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toEqual(RESTART);
	});

	it("asks for both where the page is behind a server that is behind", () => {
		const warnings = staleSourceWarnings("old", { started: "a", current: "b" });
		expect(warnings).toHaveLength(2);
		expect(warnings[0]).toEqual(RELOAD);
		expect(warnings[1]).toEqual(RESTART);
	});

	it("asks only for the restart where the page already runs the checkout's source", () => {
		const warnings = staleSourceWarnings("b", { started: "a", current: "b" });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toEqual(RESTART);
	});

	it("checks nothing against a source that is not known", () => {
		expect(staleSourceWarnings(null, { started: "a", current: "b" })).toHaveLength(1);
		expect(staleSourceWarnings("old", { started: null, current: null })).toEqual([]);
		expect(staleSourceWarnings("old", { started: "a", current: null })).toHaveLength(1);
		expect(staleSourceWarnings("old", null)).toEqual([]);
	});
});

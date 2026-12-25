import { afterEach, describe, expect, it, vi } from "vitest";
import {
	buildRouteURL,
	DEFAULT_REPLAY_SPEED,
	isValidTaskId,
	parseRouteState,
	parseTaskIdFromURL,
	type RouteState,
	syncRouteState,
} from "./router";

describe("router", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});
	it("accepts UUIDs and lowercase demo slugs", () => {
		expect(parseTaskIdFromURL("/tasks/63ff2df5-44b4-47e1-92ed-fd032b51b70c")).toBe(
			"63ff2df5-44b4-47e1-92ed-fd032b51b70c",
		);
		expect(parseTaskIdFromURL("/tasks/openai-acquisition")).toBe("openai-acquisition");
		expect(parseTaskIdFromURL("/tasks/spacex-investment")).toBe("spacex-investment");
		expect(parseTaskIdFromURL("/tasks/stripe-ipo")).toBe("stripe-ipo");
	});

	it("rejects non-task paths and invalid task identifiers", () => {
		expect(parseTaskIdFromURL("/")).toBeNull();
		expect(parseTaskIdFromURL("/tasks")).toBeNull();
		expect(parseTaskIdFromURL("/tasks/")).toBeNull();
		expect(parseTaskIdFromURL("/tasks/a")).toBeNull();
		expect(parseTaskIdFromURL("/tasks/-leading-hyphen")).toBeNull();
		expect(parseTaskIdFromURL("/tasks/bad$chars")).toBeNull();
		expect(parseTaskIdFromURL("/tasks/openai-acquisition/extra")).toBeNull();
		expect(parseTaskIdFromURL("/other/openai-acquisition")).toBeNull();
		expect(isValidTaskId("x".repeat(65))).toBe(false);
	});

	it("round-trips full deep-linked RouteState cleanly", () => {
		const full: RouteState = {
			taskId: "openai-acquisition",
			mode: "replay",
			step: 42,
			round: 3,
			speed: 4,
			thesis: "5d9d54bc-e57b-4f50-8b4f-9f008dc49559",
			finding: "d8634277-38f2-45a8-b03c-9d8a1a23ff1e",
			focus: "thesis:5d9d54bc-e57b-4f50-8b4f-9f008dc49559",
			agent: "legal",
			tab: "graph",
			rel: ["contradicts", "supports"],
			linked: true,
			r: 2,
			rm: "cumulative",
			hide: ["management", "market"],
			q: "copyright antitrust",
		};

		const url = buildRouteURL(full);
		expect(parseRouteState(url)).toEqual(full);

		const [pathname, query] = url.split("?");
		expect(parseRouteState(pathname, `?${query}`)).toEqual(full);
	});

	it("omits default and empty values when serializing URLs", () => {
		expect(buildRouteURL({ taskId: null, mode: "replay", step: 10 })).toBe("/");
		expect(
			buildRouteURL({
				taskId: "stripe-ipo",
				rm: "exact",
				linked: false,
				rel: [],
				hide: [],
				q: "   ",
			}),
		).toBe("/tasks/stripe-ipo");
		expect(buildRouteURL({ taskId: "stripe-ipo", rm: "cumulative" })).toBe("/tasks/stripe-ipo");
	});

	it("omits default replay speed (8x) while preserving 1x, 2x, and 4x", () => {
		expect(DEFAULT_REPLAY_SPEED).toBe(8);
		expect(parseRouteState("/tasks/openai-acquisition", "?mode=replay&speed=8")).toEqual({
			taskId: "openai-acquisition",
			mode: "replay",
			speed: 8,
		});
		expect(buildRouteURL({ taskId: "openai-acquisition", mode: "replay", speed: 8 })).toBe(
			"/tasks/openai-acquisition?mode=replay",
		);
		for (const speed of [1, 2, 4] as const) {
			const url = buildRouteURL({ taskId: "openai-acquisition", mode: "replay", speed });
			expect(url).toBe(`/tasks/openai-acquisition?mode=replay&speed=${speed}`);
			expect(parseRouteState(url)).toEqual({
				taskId: "openai-acquisition",
				mode: "replay",
				speed,
			});
		}
	});

	it("sanitizes invalid query parameters and drops malformed entries", () => {
		const parsed = parseRouteState(
			"/tasks/spacex-investment",
			"?mode=live&step=-5&round=0&speed=3&tab=settings&rel=contradicts,bogus,CONTRADICTS&linked=false&r=-2&rm=partial&hide=Legal,bad$agent,legal&q=   ",
		);
		expect(parsed).toEqual({
			taskId: "spacex-investment",
			rel: ["contradicts"],
			hide: ["legal"],
		});

		const floatRejected = parseRouteState("/tasks/stripe-ipo", "?step=1.5&round=2.9&r=0&speed=16&focus=bad%20space");
		expect(floatRejected).toEqual({ taskId: "stripe-ipo" });

		expect(parseRouteState("/", "?mode=replay&step=10")).toEqual({ taskId: null });
	});

	it("accepts step=0 and linked=true aliases and ignores orphan rm without r", () => {
		const orphanCumulative = parseRouteState("/tasks/stripe-ipo", "?rm=cumulative");
		expect(orphanCumulative).toEqual({ taskId: "stripe-ipo" });
		expect(orphanCumulative.rm).toBeUndefined();

		const orphanExact = parseRouteState("/tasks/stripe-ipo", "?mode=replay&step=0&linked=true&rm=exact");
		expect(orphanExact).toEqual({
			taskId: "stripe-ipo",
			mode: "replay",
			step: 0,
			linked: true,
		});
		expect(buildRouteURL(orphanExact)).toBe("/tasks/stripe-ipo?mode=replay&step=0&linked=1");

		const orphanWithInvalidRound = parseRouteState("/tasks/stripe-ipo", "?r=0&rm=cumulative");
		expect(orphanWithInvalidRound).toEqual({ taskId: "stripe-ipo" });

		const withRoundExact = parseRouteState("/tasks/stripe-ipo", "?r=2&rm=exact");
		expect(withRoundExact).toEqual({ taskId: "stripe-ipo", r: 2, rm: "exact" });
		expect(buildRouteURL(withRoundExact)).toBe("/tasks/stripe-ipo?r=2");

		const withRoundCumulative = parseRouteState("/tasks/stripe-ipo", "?r=2&rm=cumulative");
		expect(withRoundCumulative).toEqual({ taskId: "stripe-ipo", r: 2, rm: "cumulative" });
		expect(buildRouteURL(withRoundCumulative)).toBe("/tasks/stripe-ipo?r=2&rm=cumulative");
	});

	it("syncRouteState supports pushState, replaceState, and no-op deduplication", () => {
		expect(() => syncRouteState({ taskId: "stripe-ipo" })).not.toThrow();

		const pushState = vi.fn();
		const replaceState = vi.fn();
		const location = { pathname: "/tasks/stripe-ipo", search: "" };
		vi.stubGlobal("window", { location, history: { pushState, replaceState } });

		// No-op when URL already matches
		syncRouteState({ taskId: "stripe-ipo" });
		syncRouteState({ taskId: "stripe-ipo" }, true);
		expect(pushState).not.toHaveBeenCalled();
		expect(replaceState).not.toHaveBeenCalled();

		// pushState when replace is omitted / false
		const nextState: RouteState = { taskId: "openai-acquisition", mode: "replay", step: 5 };
		syncRouteState(nextState);
		expect(pushState).toHaveBeenCalledTimes(1);
		expect(pushState).toHaveBeenCalledWith(nextState, "", "/tasks/openai-acquisition?mode=replay&step=5");
		expect(replaceState).not.toHaveBeenCalled();

		// replaceState when replace is true
		const replacedState: RouteState = { taskId: "stripe-ipo", tab: "graph" };
		syncRouteState(replacedState, true);
		expect(replaceState).toHaveBeenCalledTimes(1);
		expect(replaceState).toHaveBeenCalledWith(replacedState, "", "/tasks/stripe-ipo?tab=graph");

		// Deduplicates once window.location matches target
		location.pathname = "/tasks/stripe-ipo";
		location.search = "?tab=graph";
		syncRouteState(replacedState, true);
		syncRouteState(replacedState, false);
		expect(pushState).toHaveBeenCalledTimes(1);
		expect(replaceState).toHaveBeenCalledTimes(1);
	});

	it("strips hash fragments and sanitizes XSS/control characters from query params", () => {
		expect(parseTaskIdFromURL("/tasks/openai-acquisition#section")).toBe("openai-acquisition");
		expect(parseRouteState("/tasks/openai-acquisition?tab=graph#section")).toEqual({
			taskId: "openai-acquisition",
			tab: "graph",
		});

		const xss = parseRouteState(
			"/tasks/stripe-ipo",
			"?thesis=%3Cscript%3E&focus=javascript:alert(1)&agent=legal%3Cimg%3E&q=%3Cscript%3Ealert(1)%00%0A%3C/script%3E",
		);
		expect(xss.thesis).toBeUndefined();
		expect(xss.focus).toBeUndefined();
		expect(xss.agent).toBeUndefined();
		expect(xss.q).not.toContain("<");
		expect(xss.q).not.toContain(">");
		expect(xss.q).not.toContain("\n");
		expect(xss.q).not.toContain("\0");
	});

	it("marks malformed /tasks/<invalid> paths with isInvalidTaskPath and ignores out-of-range rounds and bogus params", () => {
		expect(parseRouteState("/")).toEqual({ taskId: null });
		expect(parseRouteState("/tasks")).toEqual({ taskId: null, isInvalidTaskPath: true });
		expect(parseRouteState("/tasks/")).toEqual({ taskId: null, isInvalidTaskPath: true });
		expect(parseRouteState("/tasks/bad!id")).toEqual({ taskId: null, isInvalidTaskPath: true });
		expect(parseRouteState("/tasks/a")).toEqual({ taskId: null, isInvalidTaskPath: true });
		expect(parseRouteState("/tasks/openai-acquisition/extra")).toEqual({ taskId: null, isInvalidTaskPath: true });

		const malformedQuery = parseRouteState("/tasks/openai-acquisition", "?round=999&r=999&rel=bogus&mode=invalid");
		expect(malformedQuery).toEqual({ taskId: "openai-acquisition" });
		expect(buildRouteURL({ taskId: "openai-acquisition", round: 999, r: 999 })).toBe("/tasks/openai-acquisition");
	});

	it("handles malformed percent-escapes without throwing and drops invalid entity IDs", () => {
		expect(parseTaskIdFromURL("/tasks/%ZZ")).toBeNull();
		expect(parseRouteState("/tasks/%ZZ")).toEqual({ taskId: null, isInvalidTaskPath: true });

		const parsed = parseRouteState("/tasks/openai-acquisition", "?q=%E0%A4%A&thesis=%ZZ&finding=%E0%A4%A&focus=%ZZ");
		expect(parsed.taskId).toBe("openai-acquisition");
		expect(parsed.thesis).toBeUndefined();
		expect(parsed.finding).toBeUndefined();
		expect(parsed.focus).toBeUndefined();
		expect(typeof parsed.q).toBe("string");
	});

	it("rejects colon-scheme strings in thesis, finding, and focus while allowing thesis:<id> in focus", () => {
		const rejected = parseRouteState(
			"/tasks/openai-acquisition",
			"?focus=javascript:foo&thesis=data:x&finding=vbscript:bar",
		);
		expect(rejected).toEqual({ taskId: "openai-acquisition" });

		expect(parseRouteState("/tasks/openai-acquisition", "?focus=data:bar").focus).toBeUndefined();
		expect(parseRouteState("/tasks/openai-acquisition", "?focus=thesis:a:b").focus).toBeUndefined();
		expect(parseRouteState("/tasks/openai-acquisition", "?focus=thesis:").focus).toBeUndefined();
		expect(parseRouteState("/tasks/openai-acquisition", "?thesis=thesis:valid-id").thesis).toBeUndefined();
		expect(parseRouteState("/tasks/openai-acquisition", "?finding=thesis:valid-id").finding).toBeUndefined();

		expect(parseRouteState("/tasks/openai-acquisition", "?focus=thesis:valid-id").focus).toBe("thesis:valid-id");
		expect(parseRouteState("/tasks/openai-acquisition", "?focus=THESIS:valid-id").focus).toBe("thesis:valid-id");
		expect(parseRouteState("/tasks/openai-acquisition", "?focus=finding_123").focus).toBe("finding_123");

		expect(
			buildRouteURL({
				taskId: "openai-acquisition",
				thesis: "data:x",
				finding: "javascript:y",
				focus: "javascript:foo",
			}),
		).toBe("/tasks/openai-acquisition");
	});

	it("catches SecurityError cleanly when window.history pushState or replaceState throws", () => {
		const securityError = new DOMException("The operation is insecure.", "SecurityError");
		const pushState = vi.fn(() => {
			throw securityError;
		});
		const replaceState = vi.fn(() => {
			throw securityError;
		});
		vi.stubGlobal("window", {
			location: { pathname: "/tasks/stripe-ipo", search: "" },
			history: { pushState, replaceState },
		});

		expect(() => syncRouteState({ taskId: "openai-acquisition" }, false)).not.toThrow();
		expect(() => syncRouteState({ taskId: "openai-acquisition" }, true)).not.toThrow();
		expect(pushState).toHaveBeenCalledTimes(1);
		expect(replaceState).toHaveBeenCalledTimes(1);
	});
});

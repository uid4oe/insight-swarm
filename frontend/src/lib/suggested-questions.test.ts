import { describe, expect, it } from "vitest";
import { getSuggestedQuestions } from "./suggested-questions";
import type { Connection, InvestmentThesis, StructuredSummary, TaskState } from "./types";

function makeBaseState(overrides: Partial<TaskState> = {}): TaskState {
	return {
		taskId: "task-1",
		prompt: "Evaluate target",
		title: "Evaluate target",
		selectedAgents: ["financial", "legal"],
		status: "completed",
		startedAt: "2026-03-14T17:35:00.000Z",
		completedAt: "2026-03-14T17:45:00.000Z",
		roundState: {
			round_number: 2,
			round_phase: "complete",
			agents_ready: [],
			started_at: "2026-03-14T17:35:00.000Z",
		},
		agents: [],
		findings: [],
		connections: [],
		theses: [],
		activity: [],
		...overrides,
	};
}

const sampleThesis: InvestmentThesis = {
	id: "th-1",
	title: "Core Thesis",
	thesis: "Summary",
	evidence: [],
	connections_used: [],
	confidence: 0.82,
	market_size: null,
	timing: null,
	risks: [],
	votes: [],
	status: "proposed",
	created_by: "financial",
	created_at: "2026-03-14T17:40:00.000Z",
};

const sampleContradiction: Connection = {
	id: "c-1",
	from_finding_id: "f-1",
	to_finding_id: "f-2",
	relationship: "contradicts",
	strength: 0.8,
	reasoning: "Direct tension",
	created_by: "legal",
	round: 2,
	created_at: "2026-03-14T17:38:00.000Z",
};

describe("suggested-questions", () => {
	it("returns default 4 questions when TaskState is null", () => {
		expect(getSuggestedQuestions(null, null)).toEqual([
			"Where did agents disagree most?",
			"What are the highest-severity risks and tensions?",
			"Explain the strongest thesis and its evidence",
			"What are the recommended next steps?",
		]);
	});

	it("adapts first and third prompts for empty or uncontested analyses without theses", () => {
		const emptyState = makeBaseState();
		expect(getSuggestedQuestions(emptyState, null)).toEqual([
			"How did the agents converge across rounds?",
			"What are the highest-severity risks and tensions?",
			"What are the highest-confidence findings?",
			"What are the recommended next steps?",
		]);

		const supportOnlyState = makeBaseState({
			connections: [{ ...sampleContradiction, relationship: "supports" }],
			theses: [sampleThesis],
		});
		expect(getSuggestedQuestions(supportOnlyState, null)).toEqual([
			"How did the agents converge across rounds?",
			"What are the highest-severity risks and tensions?",
			"Explain the strongest thesis and its evidence",
			"What are the recommended next steps?",
		]);
	});

	it("surfaces disagreement prompt when contradictions exist in graph connections or summary tensionMap", () => {
		const graphContested = makeBaseState({
			connections: [sampleContradiction],
			theses: [sampleThesis],
		});
		expect(getSuggestedQuestions(graphContested, null)[0]).toBe("Where did agents disagree most?");
		expect(getSuggestedQuestions(graphContested, null)[2]).toBe("Explain the strongest thesis and its evidence");

		const summaryContested = {
			tensionMap: [
				{
					id: "t-1",
					findingA: { id: "f-1", title: "A", agent: "financial", confidence: 0.8 },
					findingB: { id: "f-2", title: "B", agent: "legal", confidence: 0.8 },
					relationship: "contradicts",
					reasoning: "Conflict",
				},
			],
		} as unknown as StructuredSummary;

		const noGraphContradictions = makeBaseState({ connections: [], theses: [] });
		expect(getSuggestedQuestions(noGraphContradictions, summaryContested)).toEqual([
			"Where did agents disagree most?",
			"What are the highest-severity risks and tensions?",
			"What are the highest-confidence findings?",
			"What are the recommended next steps?",
		]);
	});
});

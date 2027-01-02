import type { StructuredSummary, TaskState } from "./types";

export function getSuggestedQuestions(state: TaskState | null, summary: StructuredSummary | null): string[] {
	if (!state) {
		return [
			"Where did agents disagree most?",
			"What are the highest-severity risks and tensions?",
			"Explain the strongest thesis and its evidence",
			"What are the recommended next steps?",
		];
	}
	const hasContradictions =
		(summary?.tensionMap?.length ?? 0) > 0 || state.connections.some((c) => c.relationship === "contradicts");
	const hasTheses = state.theses.length > 0;
	return [
		hasContradictions ? "Where did agents disagree most?" : "How did the agents converge across rounds?",
		"What are the highest-severity risks and tensions?",
		hasTheses ? "Explain the strongest thesis and its evidence" : "What are the highest-confidence findings?",
		"What are the recommended next steps?",
	];
}

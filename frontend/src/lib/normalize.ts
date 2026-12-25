import {
	type Connection,
	type Finding,
	type InvestmentThesis,
	type ReactionDialogue,
	type StructuredSummary,
	TASK_STATUSES,
	type TaskState,
	type TaskStatus,
} from "./types";

const VALID_TASK_STATUSES = new Set<string>(TASK_STATUSES);

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asArray<T>(value: unknown): T[] {
	return Array.isArray(value) ? (value as T[]) : [];
}

function numOr(value: unknown, fallback = 0): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function safeSeverity(value: unknown): "high" | "medium" | "low" {
	return value === "high" || value === "medium" || value === "low" ? value : "medium";
}

export function normalizeTaskState(raw: unknown, options?: { taskIdOverride?: string }): TaskState {
	const r = isRecord(raw) ? raw : {};

	const findings: Finding[] = asArray<unknown>(r.findings)
		.filter(isRecord)
		.map((f, idx) => ({
			...(f as unknown as Finding),
			id: typeof f.id === "string" ? f.id : `finding-${idx + 1}`,
			agent_id: typeof f.agent_id === "string" ? f.agent_id : "",
			round: numOr(f.round),
			category: typeof f.category === "string" ? f.category : "",
			title: typeof f.title === "string" ? f.title : "",
			description: typeof f.description === "string" ? f.description : "",
			confidence: numOr(f.confidence),
			tags: asArray<unknown>(f.tags).filter((t): t is string => typeof t === "string"),
			references: asArray<unknown>(f.references)
				.filter(isRecord)
				.map((ref) => ({
					title: typeof ref.title === "string" ? ref.title : "",
					url: typeof ref.url === "string" ? ref.url : undefined,
					snippet: typeof ref.snippet === "string" ? ref.snippet : undefined,
				})),
			parent_finding_id: typeof f.parent_finding_id === "string" ? f.parent_finding_id : null,
			created_at: typeof f.created_at === "string" ? f.created_at : "",
		}));

	const connections: Connection[] = asArray<unknown>(r.connections)
		.filter(isRecord)
		.map((c, idx) => ({
			...(c as unknown as Connection),
			id: typeof c.id === "string" ? c.id : `connection-${idx + 1}`,
			from_finding_id: typeof c.from_finding_id === "string" ? c.from_finding_id : "",
			to_finding_id: typeof c.to_finding_id === "string" ? c.to_finding_id : "",
			relationship: (typeof c.relationship === "string" ? c.relationship : "supports") as Connection["relationship"],
			strength: numOr(c.strength),
			reasoning: typeof c.reasoning === "string" ? c.reasoning : "",
			created_by: typeof c.created_by === "string" ? c.created_by : "",
			round: numOr(c.round),
			created_at: typeof c.created_at === "string" ? c.created_at : "",
		}));

	const theses: InvestmentThesis[] = asArray<unknown>(r.theses)
		.filter(isRecord)
		.map((t, idx) => ({
			...(t as unknown as InvestmentThesis),
			id: typeof t.id === "string" ? t.id : `thesis-${idx + 1}`,
			title: typeof t.title === "string" ? t.title : "",
			thesis: typeof t.thesis === "string" ? t.thesis : "",
			evidence: asArray<unknown>(t.evidence)
				.filter(isRecord)
				.map((e) => ({
					finding_id: typeof e.finding_id === "string" ? e.finding_id : "",
					reasoning: typeof e.reasoning === "string" ? e.reasoning : "",
					relevance: (typeof e.relevance === "string"
						? e.relevance
						: "supporting") as InvestmentThesis["evidence"][number]["relevance"],
				})),
			connections_used: asArray<unknown>(t.connections_used).filter((id): id is string => typeof id === "string"),
			confidence: numOr(t.confidence),
			market_size: typeof t.market_size === "string" ? t.market_size : null,
			timing: typeof t.timing === "string" ? t.timing : null,
			risks: asArray<unknown>(t.risks).filter((risk): risk is string => typeof risk === "string"),
			votes: asArray<unknown>(t.votes)
				.filter(isRecord)
				.map((v) => ({
					agent_id: typeof v.agent_id === "string" ? v.agent_id : "",
					vote: v.vote === "challenge" ? "challenge" : "support",
					reasoning: typeof v.reasoning === "string" ? v.reasoning : "",
					supporting_evidence: asArray<unknown>(v.supporting_evidence).filter(
						(id): id is string => typeof id === "string",
					),
				})),
			status: t.status === "validated" || t.status === "refined" ? t.status : "proposed",
			created_by: typeof t.created_by === "string" ? t.created_by : "",
			created_at: typeof t.created_at === "string" ? t.created_at : "",
		}));

	const rawRoundState = isRecord(r.roundState) ? r.roundState : null;
	const roundState: TaskState["roundState"] = {
		round_number: rawRoundState ? numOr(rawRoundState.round_number) : 0,
		round_phase: rawRoundState?.round_phase === "active" ? "active" : "complete",
		agents_ready: rawRoundState
			? asArray<unknown>(rawRoundState.agents_ready).filter((a): a is string => typeof a === "string")
			: [],
		started_at: rawRoundState && typeof rawRoundState.started_at === "string" ? rawRoundState.started_at : "",
	};

	const status: TaskStatus =
		typeof r.status === "string" && VALID_TASK_STATUSES.has(r.status) ? (r.status as TaskStatus) : "completed";

	return {
		...(r as unknown as TaskState),
		taskId: options?.taskIdOverride ?? (typeof r.taskId === "string" ? r.taskId : ""),
		prompt: typeof r.prompt === "string" ? r.prompt : "",
		title: typeof r.title === "string" ? r.title : "",
		selectedAgents: asArray<unknown>(r.selectedAgents).filter((a): a is string => typeof a === "string"),
		status,
		startedAt: typeof r.startedAt === "string" ? r.startedAt : null,
		completedAt: typeof r.completedAt === "string" ? r.completedAt : null,
		roundState,
		agents: asArray<TaskState["agents"][number]>(r.agents).filter(isRecord),
		agentMeta: asArray<NonNullable<TaskState["agentMeta"]>[number]>(r.agentMeta).filter(isRecord),
		findings,
		connections,
		theses,
		activity: asArray<TaskState["activity"][number]>(r.activity).filter(isRecord),
	};
}

export function normalizeStructuredSummary(
	raw: unknown,
	options?: { stateFallback?: TaskState; unwrapEnvelope?: boolean },
): StructuredSummary | null {
	if (!isRecord(raw)) return null;
	const candidate = options?.unwrapEnvelope && "summary" in raw && raw.summary !== undefined ? raw.summary : raw;
	if (!isRecord(candidate)) return null;

	const stateFallback = options?.stateFallback;
	const rawStats = isRecord(candidate.stats) ? candidate.stats : {};
	const rawConf = isRecord(candidate.confidenceDistribution) ? candidate.confidenceDistribution : {};
	const rawDisagreement = isRecord(candidate.disagreementScore) ? candidate.disagreementScore : {};
	const rawTagOverlap = isRecord(candidate.tagOverlap) ? candidate.tagOverlap : {};

	return {
		...(candidate as unknown as StructuredSummary),
		headline:
			typeof candidate.headline === "string"
				? candidate.headline
				: stateFallback
					? stateFallback.title || stateFallback.prompt || "Analysis Overview"
					: "",
		overview: typeof candidate.overview === "string" ? candidate.overview : "",
		narrative: asArray<StructuredSummary["narrative"][number]>(candidate.narrative),
		themes: asArray<StructuredSummary["themes"][number]>(candidate.themes),
		theses: asArray<StructuredSummary["theses"][number]>(candidate.theses),
		recommendations: asArray<unknown>(candidate.recommendations)
			.filter(isRecord)
			.map((rec) => ({
				action: typeof rec.action === "string" ? rec.action : "",
				priority: safeSeverity(rec.priority),
				reasoning: typeof rec.reasoning === "string" ? rec.reasoning : undefined,
			})),
		keyDebates: asArray<unknown>(candidate.keyDebates)
			.filter(isRecord)
			.map((d) => ({
				topic: typeof d.topic === "string" ? d.topic : "",
				agents: asArray<unknown>(d.agents).filter((a): a is string => typeof a === "string"),
				summary: typeof d.summary === "string" ? d.summary : "",
				resolution: (typeof d.resolution === "string" ? d.resolution : "unresolved") as NonNullable<
					StructuredSummary["keyDebates"]
				>[number]["resolution"],
			})),
		blindSpots: asArray<unknown>(candidate.blindSpots)
			.filter(isRecord)
			.map((bs) => ({
				topic: typeof bs.topic === "string" ? bs.topic : "",
				coveredBy: asArray<unknown>(bs.coveredBy).filter((a): a is string => typeof a === "string"),
				missedBy: asArray<unknown>(bs.missedBy).filter((a): a is string => typeof a === "string"),
				impact: typeof bs.impact === "string" ? bs.impact : "",
			})),
		collaborationHighlights: asArray<NonNullable<StructuredSummary["collaborationHighlights"]>[number]>(
			candidate.collaborationHighlights,
		),
		evidenceChains: asArray<StructuredSummary["evidenceChains"][number]>(candidate.evidenceChains),
		tensionMap: asArray<unknown>(candidate.tensionMap)
			.filter((t): t is Record<string, unknown> => isRecord(t) && isRecord(t.findingA) && isRecord(t.findingB))
			.map((t) => t as unknown as StructuredSummary["tensionMap"][number]),
		riskMatrix: asArray<unknown>(candidate.riskMatrix)
			.filter(isRecord)
			.map((r) => ({
				title: typeof r.title === "string" ? r.title : "",
				severity: safeSeverity(r.severity),
				source: (typeof r.source === "string"
					? r.source
					: "unresolved_tension") as StructuredSummary["riskMatrix"][number]["source"],
				description: typeof r.description === "string" ? r.description : "",
				relatedThesisId: typeof r.relatedThesisId === "string" ? r.relatedThesisId : undefined,
				relatedFindingIds: asArray<unknown>(r.relatedFindingIds).filter((id): id is string => typeof id === "string"),
			})),
		agentBreakdown: asArray<StructuredSummary["agentBreakdown"][number]>(candidate.agentBreakdown).filter(isRecord),
		sources: asArray<StructuredSummary["sources"][number]>(candidate.sources),
		reactionDialogues: asArray<unknown>(candidate.reactionDialogues)
			.filter(isRecord)
			.map((rd) => ({
				...(rd as unknown as ReactionDialogue),
				findingId: typeof rd.findingId === "string" ? rd.findingId : "",
				findingTitle: typeof rd.findingTitle === "string" ? rd.findingTitle : "",
				findingAgent: typeof rd.findingAgent === "string" ? rd.findingAgent : "",
				round: numOr(rd.round),
				reactions: asArray<ReactionDialogue["reactions"][number]>(rd.reactions).filter(isRecord),
			})),
		conversationThreads: asArray<StructuredSummary["conversationThreads"][number]>(candidate.conversationThreads),
		agentEvolution: asArray<StructuredSummary["agentEvolution"][number]>(candidate.agentEvolution),
		stats: {
			findings: numOr(rawStats.findings, stateFallback?.findings.length ?? 0),
			connections: numOr(rawStats.connections, stateFallback?.connections.length ?? 0),
			theses: numOr(rawStats.theses, stateFallback?.theses.length ?? 0),
			agentsActive: numOr(rawStats.agentsActive, stateFallback?.agents.length ?? 0),
			roundsCompleted: numOr(rawStats.roundsCompleted, stateFallback?.roundState.round_number ?? 0),
			crossAgentConnectionRate: numOr(rawStats.crossAgentConnectionRate),
			reactionsTotal: numOr(rawStats.reactionsTotal),
			reactionsCompleted: numOr(rawStats.reactionsCompleted),
			reactionsSkipped: numOr(rawStats.reactionsSkipped),
			conversationThreads: numOr(rawStats.conversationThreads),
		},
		confidenceDistribution: {
			high: numOr(rawConf.high),
			medium: numOr(rawConf.medium),
			low: numOr(rawConf.low),
			averageConfidence: numOr(rawConf.averageConfidence),
			agentAgreement: numOr(rawConf.agentAgreement),
		},
		disagreementScore: {
			challengeVoteRatio: numOr(rawDisagreement.challengeVoteRatio),
			tensionCount: numOr(rawDisagreement.tensionCount),
			unresolvedTensions: numOr(rawDisagreement.unresolvedTensions),
		},
		tagOverlap: {
			sharedTags: asArray<StructuredSummary["tagOverlap"]["sharedTags"][number]>(rawTagOverlap.sharedTags),
			blindSpotTags: asArray<StructuredSummary["tagOverlap"]["blindSpotTags"][number]>(rawTagOverlap.blindSpotTags),
		},
	};
}

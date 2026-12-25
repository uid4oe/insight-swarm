import { describe, expect, it } from "vitest";
import { buildAgentMap, getAgentColor, getAgentDescription, getAgentLabel, getAgentShortLabel } from "./agents";
import type { AgentMeta } from "./types";

const snapshotMeta: AgentMeta[] = [
	{ id: "financial", label: "FINANCIAL", color: "#c084fc", description: "Financial DD" },
	{ id: "operational", label: "OPERATIONAL", color: "#22d3ee", description: "Operational DD" },
	{ id: "legal", label: "LEGAL & REGULATORY", color: "#fb923c", description: "Legal DD" },
	{ id: "market", label: "MARKET & COMMERCIAL", color: "#4ade80", description: "Market DD" },
	{ id: "management", label: "MANAGEMENT & TEAM", color: "#f472b6", description: "Management DD" },
];

describe("agents", () => {
	it("returns concise built-in short labels even when snapshot meta carries verbose ALL-CAPS labels", () => {
		const map = buildAgentMap(snapshotMeta);
		expect(getAgentShortLabel("financial", snapshotMeta)).toBe("Financial");
		expect(getAgentShortLabel("operational", map)).toBe("Operational");
		expect(getAgentShortLabel("legal", snapshotMeta)).toBe("Legal");
		expect(getAgentShortLabel("market", map)).toBe("Market");
		expect(getAgentShortLabel("management", snapshotMeta)).toBe("Management");
		expect(getAgentShortLabel("LEGAL")).toBe("Legal");
	});

	it("preserves getAgentLabel for full display names", () => {
		expect(getAgentLabel("legal", snapshotMeta)).toBe("LEGAL & REGULATORY");
		expect(getAgentLabel("market", snapshotMeta)).toBe("MARKET & COMMERCIAL");
		expect(getAgentLabel("agent_supply_chain_dd")).toBe("Supply Chain");
	});

	it("formats custom agents into concise title-cased labels <= 14 chars splitting on & or / when long", () => {
		const customMeta: AgentMeta[] = [
			{ id: "agent_cyber", label: "CYBERSECURITY & PRIVACY", color: "#38bdf8", description: "Cyber" },
			{ id: "agent_tax", label: "Tax & Regulatory Compliance", color: "#a78bfa", description: "Tax" },
			{ id: "agent_bio", label: "BIOTECH / PHARMA RESEARCH", color: "#34d399", description: "Bio" },
			{ id: "agent_ai", label: "AI & Cloud Infrastructure", color: "#f0c040", description: "AI" },
			{ id: "agent_esg", label: "ESG & Climate", color: "#4ade80", description: "ESG" },
			{ id: "agent_ma", label: "M&A ADVISORY", color: "#fb923c", description: "M&A" },
			{
				id: "agent_long",
				label: "INTERNATIONAL GEOPOLITICAL RISK",
				color: "#f472b6",
				description: "Geopolitics",
			},
		];
		const map = buildAgentMap(customMeta);

		expect(getAgentShortLabel("agent_cyber", map)).toBe("Cybersecurity");
		expect(getAgentShortLabel("agent_tax", map)).toBe("Tax");
		expect(getAgentShortLabel("agent_bio", map)).toBe("Biotech");
		expect(getAgentShortLabel("agent_ai", map)).toBe("AI");
		expect(getAgentShortLabel("agent_esg", map)).toBe("ESG & Climate");
		expect(getAgentShortLabel("agent_ma", map)).toBe("M&A Advisory");

		const longShort = getAgentShortLabel("agent_long", map);
		expect(longShort.length).toBeLessThanOrEqual(14);
		expect(longShort).toBe("International…");

		const noMetaShort = getAgentShortLabel("agent_supply_chain_resilience_dd");
		expect(noMetaShort.length).toBeLessThanOrEqual(14);
		expect(noMetaShort).toBe("Supply Chain…");
	});

	it("provides deterministic fallback color and description for unknown agents", () => {
		const c1 = getAgentColor("agent_custom_one");
		const c2 = getAgentColor("agent_custom_one");
		expect(c1).toBe(c2);
		expect(c1).toMatch(/^#[0-9a-f]{6}$/i);
		expect(getAgentDescription("agent_custom_one")).toContain("agent_custom_one");
	});
});

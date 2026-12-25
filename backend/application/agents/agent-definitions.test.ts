import { describe, expect, it } from 'vitest';
import type { CustomAgentDefinition } from '../../../shared/agent-definitions.js';
import { buildAgentConfigs } from './agent-definitions.js';

const CUSTOM_ESG: CustomAgentDefinition = {
	id: 'esg',
	label: 'ESG Analyst',
	perspective: 'Carbon footprint, supply-chain ethics, and sustainability governance',
	color: '#10b981',
	description: 'Evaluates environmental, social, and governance risks.',
};

const CUSTOM_CYBER: CustomAgentDefinition = {
	id: 'agent_cyber',
	label: 'Cybersecurity Specialist',
	perspective: 'Application security, incident history, and SOC2 posture',
	color: '#6366f1',
	description: 'Assesses security architecture and breach exposure.',
};

describe('buildAgentConfigs', () => {
	it('builds configs for built-in agents', () => {
		const configs = buildAgentConfigs(['financial', 'legal'], 'gemini-3.8-flash', 15);
		expect(configs).toHaveLength(2);
		expect(configs.map((c) => c.id)).toEqual(['financial', 'legal']);
		expect(configs[0].model).toBe('gemini-3.8-flash');
		expect(configs[0].maxTurnsPerRound).toBe(15);
		expect(configs[0].systemPrompt).toContain('one of 2 peer agents');
	});

	it('normalizes raw custom agent IDs and supports custom-only teams', () => {
		const configs = buildAgentConfigs(['esg', 'agent_cyber'], 'gemini-3.8-flash', 10, [CUSTOM_ESG, CUSTOM_CYBER]);
		expect(configs).toHaveLength(2);
		expect(configs.map((c) => c.id)).toEqual(['agent_esg', 'agent_cyber']);
	});

	it('interpolates custom agent perspective without duplicate role heading', () => {
		const configs = buildAgentConfigs(['financial', 'esg'], 'gemini-3.8-flash', 10, [CUSTOM_ESG]);
		const esg = configs.find((c) => c.id === 'agent_esg');
		expect(esg).toBeDefined();
		expect(esg?.systemPrompt).toContain(CUSTOM_ESG.perspective);
		const headingMatches = esg?.systemPrompt.match(/YOUR ROLE IN THE SWARM:/g) ?? [];
		expect(headingMatches).toHaveLength(1);
	});

	it('deduplicates selected agent IDs', () => {
		const configs = buildAgentConfigs(['financial', 'financial', 'legal'], 'gemini-3.8-flash', 15);
		expect(configs.map((c) => c.id)).toEqual(['financial', 'legal']);
	});

	it('throws when fewer than 2 unique valid agents remain', () => {
		expect(() => buildAgentConfigs(['financial'], 'gemini-3.8-flash', 15)).toThrow(/At least 2 agents required/);
		expect(() => buildAgentConfigs(['financial', 'financial'], 'gemini-3.8-flash', 15)).toThrow(
			/At least 2 agents required/,
		);
		expect(() => buildAgentConfigs(['financial', 'unknown_agent'], 'gemini-3.8-flash', 15)).toThrow(
			/At least 2 agents required/,
		);
	});
});

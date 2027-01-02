import { FunctionTool } from '@google/adk';
import { describe, expect, it } from 'vitest';
import { sanitizeReferences, schemas } from './tool-validator.js';

describe('tool-validator schemas', () => {
	describe('write_finding', () => {
		it('accepts valid input', () => {
			const result = schemas.write_finding.safeParse({
				category: 'revenue',
				title: 'Strong growth',
				description: 'Revenue grew 40% YoY',
				confidence: 0.85,
				tags: ['revenue', 'growth'],
			});
			expect(result.success).toBe(true);
		});

		it('rejects confidence > 1', () => {
			const result = schemas.write_finding.safeParse({
				category: 'revenue',
				title: 'Test',
				description: 'Test',
				confidence: 1.5,
				tags: [],
			});
			expect(result.success).toBe(false);
		});

		it('rejects confidence < 0', () => {
			const result = schemas.write_finding.safeParse({
				category: 'revenue',
				title: 'Test',
				description: 'Test',
				confidence: -0.1,
				tags: [],
			});
			expect(result.success).toBe(false);
		});

		it('rejects missing required fields', () => {
			const result = schemas.write_finding.safeParse({
				category: 'revenue',
			});
			expect(result.success).toBe(false);
		});

		it('accepts optional references', () => {
			const result = schemas.write_finding.safeParse({
				category: 'revenue',
				title: 'Test',
				description: 'Test',
				confidence: 0.5,
				tags: [],
				references: [{ title: 'Source', url: 'https://example.com' }],
			});
			expect(result.success).toBe(true);
		});

		it('sanitizes unsafe reference URLs while preserving titles and trimming valid URLs', () => {
			const result = schemas.write_finding.safeParse({
				category: 'revenue',
				title: 'Test',
				description: 'Test',
				confidence: 0.7,
				tags: ['revenue'],
				references: [
					{ title: 'Valid HTTPS', url: '  https://example.com/report  ', snippet: 'Q4 figures' },
					{ title: 'Valid HTTP', url: 'http://example.org/filing' },
					{ title: 'JS XSS', url: 'javascript:alert(1)', snippet: 'Should drop url only' },
					{ title: 'Data URI', url: 'data:text/html,<script>alert(1)</script>' },
					{ title: 'Control Chars', url: 'https://example.com/\npath' },
					{ title: 'File Scheme', url: 'file:///etc/passwd' },
					{ title: 'No URL' },
				],
			});
			expect(result.success).toBe(true);
			if (result.success) {
				expect(result.data.references).toEqual([
					{ title: 'Valid HTTPS', url: 'https://example.com/report', snippet: 'Q4 figures' },
					{ title: 'Valid HTTP', url: 'http://example.org/filing' },
					{ title: 'JS XSS', snippet: 'Should drop url only' },
					{ title: 'Data URI' },
					{ title: 'Control Chars' },
					{ title: 'File Scheme' },
					{ title: 'No URL' },
				]);
			}
		});

		it('keeps ADK FunctionTool OpenAPI declaration valid with reference URL transform', () => {
			const tool = new FunctionTool({
				name: 'write_finding',
				description: 'Write finding',
				parameters: schemas.write_finding,
				execute: async () => 'ok',
			});
			const declaration = tool._getDeclaration();
			expect(declaration.name).toBe('write_finding');
			expect(declaration.parameters).toBeDefined();
		});

		it('sanitizeReferences handles undefined and strips unsafe URLs directly', () => {
			expect(sanitizeReferences(undefined)).toBeUndefined();
			expect(
				sanitizeReferences([
					{ title: 'Safe', url: ' https://example.com/a ' },
					{ title: 'Unsafe', url: 'javascript:void(0)' },
				]),
			).toEqual([{ title: 'Safe', url: 'https://example.com/a' }, { title: 'Unsafe' }]);
		});
	});

	describe('create_connection', () => {
		it('accepts valid relationship types', () => {
			for (const rel of ['supports', 'contradicts', 'enables', 'amplifies']) {
				const result = schemas.create_connection.safeParse({
					from_finding_id: 'f-1',
					to_finding_id: 'f-2',
					relationship: rel,
					strength: 0.8,
					reasoning: 'Test reasoning',
				});
				expect(result.success).toBe(true);
			}
		});

		it('rejects invalid relationship type', () => {
			const result = schemas.create_connection.safeParse({
				from_finding_id: 'f-1',
				to_finding_id: 'f-2',
				relationship: 'invalidType',
				strength: 0.8,
				reasoning: 'Test',
			});
			expect(result.success).toBe(false);
		});

		it('rejects strength > 1', () => {
			const result = schemas.create_connection.safeParse({
				from_finding_id: 'f-1',
				to_finding_id: 'f-2',
				relationship: 'supports',
				strength: 1.5,
				reasoning: 'Test',
			});
			expect(result.success).toBe(false);
		});
	});

	describe('create_thesis', () => {
		it('requires at least 1 evidence finding', () => {
			const result = schemas.create_thesis.safeParse({
				title: 'Test thesis',
				thesis: 'Test',
				evidence_finding_ids: [],
				confidence: 0.8,
			});
			expect(result.success).toBe(false);
		});

		it('accepts valid thesis', () => {
			const result = schemas.create_thesis.safeParse({
				title: 'Test thesis',
				thesis: 'Test thesis body',
				evidence_finding_ids: ['f-1', 'f-2'],
				confidence: 0.8,
				risks: ['Market risk'],
			});
			expect(result.success).toBe(true);
		});
	});

	describe('vote_on_thesis', () => {
		it('accepts support vote', () => {
			const result = schemas.vote_on_thesis.safeParse({
				thesis_id: 't-1',
				vote: 'support',
				reasoning: 'Strong evidence',
			});
			expect(result.success).toBe(true);
		});

		it('accepts challenge vote', () => {
			const result = schemas.vote_on_thesis.safeParse({
				thesis_id: 't-1',
				vote: 'challenge',
				reasoning: 'Weak evidence',
			});
			expect(result.success).toBe(true);
		});

		it('rejects invalid vote type', () => {
			const result = schemas.vote_on_thesis.safeParse({
				thesis_id: 't-1',
				vote: 'abstain',
				reasoning: 'No opinion',
			});
			expect(result.success).toBe(false);
		});
	});

	describe('find_tensions', () => {
		it('accepts empty object', () => {
			expect(schemas.find_tensions.safeParse({}).success).toBe(true);
		});

		it('accepts limit within range', () => {
			expect(schemas.find_tensions.safeParse({ limit: 5 }).success).toBe(true);
		});

		it('rejects limit > 10', () => {
			expect(schemas.find_tensions.safeParse({ limit: 11 }).success).toBe(false);
		});

		it('rejects limit < 1', () => {
			expect(schemas.find_tensions.safeParse({ limit: 0 }).success).toBe(false);
		});
	});

	describe('read_findings', () => {
		it('accepts empty and filtered queries', () => {
			expect(schemas.read_findings.safeParse({}).success).toBe(true);
			expect(
				schemas.read_findings.safeParse({
					agent_id: 'financial',
					round: 2,
					category: 'revenue',
					tags: ['arr'],
					limit: 20,
				}).success,
			).toBe(true);
		});
	});

	describe('read_connections', () => {
		it('accepts empty or finding_id filter', () => {
			expect(schemas.read_connections.safeParse({}).success).toBe(true);
			expect(schemas.read_connections.safeParse({ finding_id: 'f-1' }).success).toBe(true);
		});
	});

	describe('react_to_finding', () => {
		it('accepts valid reaction with optional followup', () => {
			expect(
				schemas.react_to_finding.safeParse({
					reaction_id: 'r-1',
					reaction_text: 'Solid point, but margin risk remains.',
					create_followup_finding: true,
					followup: {
						category: 'margin',
						title: 'Margin compression risk',
						description: 'Gross margins dropped 4% YoY.',
						confidence: 0.75,
						tags: ['margins'],
					},
				}).success,
			).toBe(true);
		});

		it('rejects missing reaction_text', () => {
			expect(schemas.react_to_finding.safeParse({ reaction_id: 'r-1' }).success).toBe(false);
		});
	});

	describe('post_question', () => {
		it('accepts valid question and target_agents', () => {
			expect(
				schemas.post_question.safeParse({
					question: 'What is the regulatory timeline in the EU?',
					target_agents: ['legal'],
				}).success,
			).toBe(true);
		});

		it('rejects missing target_agents', () => {
			expect(schemas.post_question.safeParse({ question: 'Why?' }).success).toBe(false);
		});
	});

	describe('mark_round_ready and get_theses', () => {
		it('accept empty objects', () => {
			expect(schemas.mark_round_ready.safeParse({}).success).toBe(true);
			expect(schemas.get_theses.safeParse({}).success).toBe(true);
		});
	});

	describe('traverse_connections', () => {
		it('accepts valid integer max_depth within [1, 5]', () => {
			expect(schemas.traverse_connections.safeParse({ start_finding_id: 'f-1' }).success).toBe(true);
			expect(schemas.traverse_connections.safeParse({ start_finding_id: 'f-1', max_depth: 1 }).success).toBe(true);
			expect(schemas.traverse_connections.safeParse({ start_finding_id: 'f-1', max_depth: 5 }).success).toBe(true);
		});

		it('rejects max_depth out of bounds or non-integer', () => {
			expect(schemas.traverse_connections.safeParse({ start_finding_id: 'f-1', max_depth: 0 }).success).toBe(false);
			expect(schemas.traverse_connections.safeParse({ start_finding_id: 'f-1', max_depth: 6 }).success).toBe(false);
			expect(schemas.traverse_connections.safeParse({ start_finding_id: 'f-1', max_depth: 2.5 }).success).toBe(false);
		});
	});
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['backend/**/*.test.ts', 'shared/**/*.test.ts', 'frontend/src/**/*.test.ts'],
		coverage: {
			provider: 'v8',
			include: ['backend/**/*.ts', 'shared/**/*.ts', 'frontend/src/**/*.ts'],
			exclude: ['**/*.test.ts', '**/*.d.ts', '**/types.ts', 'backend/serve.ts'],
		},
	},
});

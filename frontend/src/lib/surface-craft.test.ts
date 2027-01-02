import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getGraphThemePalette } from "../components/graph/graphTheme";
import { THEME_COLORS } from "./theme";

const FRONTEND_DIR = resolve(process.cwd(), "frontend");
const STYLES_CSS = readFileSync(resolve(FRONTEND_DIR, "src/styles.css"), "utf8");
const KNOWLEDGE_GRAPH_TSX = readFileSync(resolve(FRONTEND_DIR, "src/components/graph/KnowledgeGraph.tsx"), "utf8");
const THEME_TOGGLE_TSX = readFileSync(resolve(FRONTEND_DIR, "src/components/common/ThemeToggle.tsx"), "utf8");
const REPLAY_CONTROLS_TSX = readFileSync(resolve(FRONTEND_DIR, "src/components/task/ReplayControlsBar.tsx"), "utf8");

function extractBlock(css: string, headerPattern: RegExp): string {
	const match = css.match(headerPattern);
	if (!match || match.index === undefined) return "";
	const openIdx = css.indexOf("{", match.index);
	if (openIdx === -1) return "";
	let depth = 0;
	for (let i = openIdx; i < css.length; i++) {
		const ch = css[i];
		if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth === 0) return css.slice(openIdx + 1, i);
		}
	}
	return "";
}

describe("observatory stage, surface craft, and accessibility CSS contracts", () => {
	const darkTokens = extractBlock(STYLES_CSS, /:root,\s*html\[data-theme="dark"\]\s*\{/);
	const lightTokens = extractBlock(STYLES_CSS, /html\[data-theme="light"\]\s*\{/);
	const reducedMotionBlock = extractBlock(STYLES_CSS, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/);
	const forcedColorsBlock = extractBlock(STYLES_CSS, /@media\s*\(forced-colors:\s*active\)\s*\{/);

	const REQUIRED_THEME_TOKENS = [
		"--panel-rim",
		"--panel-rim-strong",
		"--studio-glow-a",
		"--studio-glow-b",
		"--studio-glow-c",
		"--graph-grid-dot",
		"--graph-glow-primary",
		"--graph-glow-secondary",
		"--graph-vignette",
		"--graph-inner-rim",
		"--hud-glass-bg",
		"--hud-glass-border",
		"--hud-glass-shadow",
		"--card-hover-border",
		"--card-hover-glow",
		"--input-focus-halo",
		"--chat-focus-shadow",
	] as const;

	it("defines harmonized atmospheric, observatory, HUD, and focus tokens for both dark and light themes", () => {
		expect(darkTokens.length).toBeGreaterThan(0);
		expect(lightTokens.length).toBeGreaterThan(0);

		for (const token of REQUIRED_THEME_TOKENS) {
			expect(darkTokens, `dark theme missing ${token}`).toContain(`${token}:`);
			expect(lightTokens, `light theme missing ${token}`).toContain(`${token}:`);
		}

		expect(darkTokens).toContain("--ease-spring: cubic-bezier(0.22, 1, 0.36, 1);");
		expect(darkTokens).toContain("--hud-glass-bg: rgba(16, 16, 22, 0.88);");
		expect(lightTokens).toContain("--hud-glass-bg: rgba(255, 255, 255, 0.88);");
		expect(STYLES_CSS).toContain(`--color-bg: ${THEME_COLORS.dark};`);
		expect(lightTokens).toContain(`--color-bg: ${THEME_COLORS.light};`);
		expect(STYLES_CSS).toContain(`--color-graph-bg: ${getGraphThemePalette("dark").stageBg};`);
		expect(lightTokens).toContain(`--color-graph-bg: ${getGraphThemePalette("light").stageBg};`);
	});

	it("implements pure-CSS 24x24 observatory coordinate dot-grid, frosted HUD, micro-motion, and zero external CSS assets", () => {
		const stageBlock = extractBlock(STYLES_CSS, /@utility\s+graph-observatory-stage\s*\{/);
		expect(stageBlock).toContain("background-color: var(--color-graph-bg);");
		expect(stageBlock).toContain("radial-gradient(circle, var(--graph-grid-dot)");
		expect(stageBlock).toContain("24px 24px");
		expect(stageBlock).toContain("var(--graph-glow-primary)");
		expect(stageBlock).toContain("var(--graph-glow-secondary)");

		const vignetteBlock = extractBlock(STYLES_CSS, /@utility\s+graph-observatory-vignette\s*\{/);
		expect(vignetteBlock).toContain("var(--graph-vignette)");
		expect(vignetteBlock).toContain("var(--graph-inner-rim)");

		const hudBlock = extractBlock(STYLES_CSS, /@utility\s+hud-frosted\s*\{/);
		expect(hudBlock).toContain("backdrop-filter: blur(12px)");
		expect(hudBlock).toContain("var(--hud-glass-shadow)");

		const cardBlock = extractBlock(STYLES_CSS, /@utility\s+card-interactive\s*\{/);
		expect(cardBlock).toContain("var(--ease-spring)");
		expect(cardBlock).toContain("translateY(-1.5px)");
		expect(cardBlock.match(/&:hover:where\(:not\(:disabled\)\)/g)).toHaveLength(2);
		expect(cardBlock).not.toMatch(/&:hover\s*\{/);

		const pulseBlock = extractBlock(STYLES_CSS, /@utility\s+status-dot-pulse\s*\{/);
		expect(pulseBlock).toContain("status-ring-pulse");
		expect(STYLES_CSS).toContain("@keyframes status-ring-pulse");

		const inputHaloBlock = extractBlock(STYLES_CSS, /@utility\s+input-focus-halo\s*\{/);
		expect(inputHaloBlock).toContain(":focus-within");
		expect(inputHaloBlock).toContain("var(--input-focus-halo)");

		// CSP purity: purely CSS gradients, zero data: URIs or external CSS asset URLs
		expect(STYLES_CSS).not.toMatch(/data:image\//i);
		expect(STYLES_CSS).not.toMatch(/url\(\s*["']?https?:\/\//i);
	});

	it("hardens prefers-reduced-motion and forced-colors media queries", () => {
		expect(reducedMotionBlock).toContain(".status-dot-pulse::after");
		expect(reducedMotionBlock).toContain(".animate-pulse-slow");
		expect(reducedMotionBlock).toContain(".card-interactive:hover");
		expect(reducedMotionBlock).toContain("transform: none;");
		expect(reducedMotionBlock).toContain("scale: none;");

		expect(forcedColorsBlock).toContain(".bg-studio");
		expect(forcedColorsBlock).toContain(".graph-observatory-stage");
		expect(forcedColorsBlock).toContain(".graph-observatory-vignette");
		expect(forcedColorsBlock).toContain("background-image: none;");
		expect(forcedColorsBlock).toContain("box-shadow: none;");
		expect(forcedColorsBlock).toContain("backdrop-filter: none;");

		const forcedSurfaceBlock = extractBlock(
			forcedColorsBlock,
			/\.surface-card,\s*\.surface-panel,\s*\.hud-frosted\s*\{/,
		);
		expect(forcedSurfaceBlock).toContain("border-color: CanvasText;");
		expect(forcedSurfaceBlock).not.toMatch(/\bborder:\s*1px\s+solid\s+CanvasText/);

		const forcedStatusDotBlock = extractBlock(
			forcedColorsBlock,
			/\.status-dot,\s*\.status-dot-sm,\s*\.status-dot-pulse\s*\{/,
		);
		expect(forcedStatusDotBlock).toContain("border: 1px solid CanvasText;");

		expect(forcedColorsBlock).toContain("1px solid ButtonBorder");
		expect(forcedColorsBlock).toContain("2px solid Highlight");
	});

	it("guards active press scale motion and transitions standalone scale on toolbar icon buttons", () => {
		expect(THEME_TOGGLE_TSX).toContain("motion-safe:active:scale-95");
		expect(THEME_TOGGLE_TSX).not.toMatch(/(?<!motion-safe:)active:scale-95/);
		expect(THEME_TOGGLE_TSX).toMatch(/motion-safe:transition-\[[^\]]*\bscale\b[^\]]*\]/);
		expect(THEME_TOGGLE_TSX).not.toMatch(/motion-safe:transition-\[[^\]]*\btransform\b[^\]]*\]/);

		expect(REPLAY_CONTROLS_TSX.match(/motion-safe:active:scale-95/g)).toHaveLength(4);
		expect(REPLAY_CONTROLS_TSX).not.toMatch(/(?<!motion-safe:)active:scale-95/);
		expect(REPLAY_CONTROLS_TSX.match(/motion-safe:transition-\[[^\]]*\bscale\b[^\]]*\]/g)).toHaveLength(4);
		expect(REPLAY_CONTROLS_TSX).not.toMatch(/motion-safe:transition-\[[^\]]*\btransform\b[^\]]*\]/);
	});

	it("keeps Sigma canvas transparent above the observatory stage with pointer-safe vignette and frosted HUD controls", () => {
		expect(KNOWLEDGE_GRAPH_TSX).toContain("graph-observatory-stage");
		expect(KNOWLEDGE_GRAPH_TSX).toMatch(/ref=\{containerRef\}\s+className="absolute inset-0 bg-transparent"/);
		expect(KNOWLEDGE_GRAPH_TSX).not.toMatch(/ref=\{containerRef\}[^>]*bg-graph-bg/);
		expect(KNOWLEDGE_GRAPH_TSX).toMatch(/graph-observatory-vignette[^"]*pointer-events-none/);
		expect(KNOWLEDGE_GRAPH_TSX).toContain("hud-frosted");
		expect(KNOWLEDGE_GRAPH_TSX).toContain("input-focus-halo");
	});
});

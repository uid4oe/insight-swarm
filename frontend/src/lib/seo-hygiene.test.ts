import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const FRONTEND_DIR = resolve(REPO_ROOT, "frontend");
const PUBLIC_DIR = resolve(FRONTEND_DIR, "public");
const CANONICAL_ORIGIN = "https://insight-swarm.uid4oe.dev";

interface WebManifest {
	name?: string;
	short_name?: string;
	start_url?: string;
	icons?: Array<{ src?: string; sizes?: string; type?: string }>;
}

interface FirebaseConfig {
	hosting?: {
		headers?: Array<{
			source: string;
			headers: Array<{ key: string; value: string }>;
		}>;
	};
}

function parseHtmlAttributes(tag: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	for (const match of tag.matchAll(/([a-zA-Z0-9:_-]+)="([^"]*)"/g)) {
		attrs[match[1].toLowerCase()] = match[2];
	}
	return attrs;
}

function extractTags(html: string, tagName: "meta" | "link"): Array<Record<string, string>> {
	const re = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
	return [...html.matchAll(re)].map((m) => parseHtmlAttributes(m[0]));
}

describe("SEO metadata, static assets, and CSP parity", () => {
	const indexHtml = readFileSync(resolve(FRONTEND_DIR, "index.html"), "utf8");
	const metaTags = extractTags(indexHtml, "meta");
	const linkTags = extractTags(indexHtml, "link");

	const getMetaByName = (name: string) => metaTags.find((t) => t.name === name)?.content;
	const getMetaByProperty = (property: string) => metaTags.find((t) => t.property === property)?.content;

	it("includes required SEO, Open Graph, Twitter Card, favicon, and manifest tags in index.html", () => {
		const titleMatch = indexHtml.match(/<title>([^<]+)<\/title>/i);
		expect(titleMatch?.[1]?.trim()).toBe("Insight Swarm — Emergent Multi-Agent Intelligence");

		const description = getMetaByName("description");
		expect(description).toBeTruthy();
		expect(getMetaByName("color-scheme")).toBe("light dark");
		expect(getMetaByName("theme-color")).toBe("#070709");
		expect(indexHtml).toContain('<script src="/theme-init.js"></script>');
		// Strict CSP: zero inline scripts allowed in index.html
		const scriptTags = [...indexHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
		expect(scriptTags.length).toBeGreaterThanOrEqual(2);
		for (const match of scriptTags) {
			expect(match[0]).toMatch(/\bsrc="[^"]+"/i);
			expect(match[1].trim()).toBe("");
		}

		const canonical = linkTags.find((t) => t.rel === "canonical")?.href;
		expect(canonical).toBe(`${CANONICAL_ORIGIN}/`);

		expect(getMetaByProperty("og:type")).toBe("website");
		expect(getMetaByProperty("og:site_name")).toBe("Insight Swarm");
		expect(getMetaByProperty("og:title")).toBe("Insight Swarm — Emergent Multi-Agent Intelligence");
		expect(getMetaByProperty("og:description")).toBe(description);
		expect(getMetaByProperty("og:url")).toBe(`${CANONICAL_ORIGIN}/`);
		expect(getMetaByProperty("og:image")).toBe(`${CANONICAL_ORIGIN}/og-image.png`);
		expect(getMetaByProperty("og:image:width")).toBe("1200");
		expect(getMetaByProperty("og:image:height")).toBe("630");
		expect(getMetaByProperty("og:image:alt")).toBeTruthy();

		expect(getMetaByName("twitter:card")).toBe("summary_large_image");
		expect(getMetaByName("twitter:title")).toBe("Insight Swarm — Emergent Multi-Agent Intelligence");
		expect(getMetaByName("twitter:description")).toBe(description);
		expect(getMetaByName("twitter:image")).toBe(`${CANONICAL_ORIGIN}/og-image.png`);
		expect(getMetaByName("twitter:image:alt")).toBeTruthy();

		expect(linkTags.find((t) => t.rel === "manifest")?.href).toBe("/site.webmanifest");
		expect(linkTags.some((t) => t.rel === "icon" && t.href === "/favicon.svg")).toBe(true);
		expect(linkTags.some((t) => t.rel === "icon" && t.href === "/favicon.ico")).toBe(true);
		expect(linkTags.find((t) => t.rel === "apple-touch-icon")?.href).toBe("/apple-touch-icon.png");
		expect(indexHtml).not.toContain("data:image/svg+xml");
	});

	it("ensures every public asset referenced by index.html, site.webmanifest, and robots.txt exists with non-zero size", () => {
		const referencedPaths = new Set<string>();

		for (const link of linkTags) {
			if (link.href?.startsWith("/") && link.href.length > 1) {
				referencedPaths.add(link.href);
			}
		}

		for (const url of [getMetaByProperty("og:image"), getMetaByName("twitter:image")]) {
			if (url?.startsWith(`${CANONICAL_ORIGIN}/`)) {
				referencedPaths.add(url.slice(CANONICAL_ORIGIN.length));
			}
		}

		const manifestPath = resolve(PUBLIC_DIR, "site.webmanifest");
		expect(existsSync(manifestPath)).toBe(true);
		const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as WebManifest;
		expect(manifest.icons?.length).toBeGreaterThan(0);
		for (const icon of manifest.icons ?? []) {
			if (icon.src?.startsWith("/") && icon.src.length > 1) {
				referencedPaths.add(icon.src);
			}
		}

		expect(referencedPaths.size).toBeGreaterThanOrEqual(7);
		for (const assetPath of referencedPaths) {
			const fullPath = resolve(PUBLIC_DIR, assetPath.slice(1));
			expect(existsSync(fullPath), `Missing public asset: ${assetPath}`).toBe(true);
			expect(statSync(fullPath).size, `Empty public asset: ${assetPath}`).toBeGreaterThan(0);
		}

		const themeInitPath = resolve(PUBLIC_DIR, "theme-init.js");
		expect(existsSync(themeInitPath)).toBe(true);
		expect(statSync(themeInitPath).size).toBeGreaterThan(0);

		const robotsPath = resolve(PUBLIC_DIR, "robots.txt");
		expect(existsSync(robotsPath)).toBe(true);
		expect(statSync(robotsPath).size).toBeGreaterThan(0);
		const robotsTxt = readFileSync(robotsPath, "utf8");
		expect(robotsTxt).toMatch(/^User-agent:\s*\*/im);
		expect(robotsTxt).toMatch(/^Allow:\s*\//im);
		expect(robotsTxt).not.toMatch(/^Disallow:\s*\/\s*$/im);
	});

	it("enforces exact Content-Security-Policy parity across firebase.json, nginx/default.conf, and backend server.ts", () => {
		const firebaseConfig = JSON.parse(readFileSync(resolve(FRONTEND_DIR, "firebase.json"), "utf8")) as FirebaseConfig;
		const firebaseHeaderRules = firebaseConfig.hosting?.headers ?? [];
		const firebaseCsps = firebaseHeaderRules.flatMap((rule) =>
			rule.headers.filter((h) => h.key.toLowerCase() === "content-security-policy").map((h) => h.value),
		);
		expect(firebaseCsps).toHaveLength(1);
		const expectedCsp = firebaseCsps[0];
		expect(expectedCsp.length).toBeGreaterThan(20);

		expect(firebaseHeaderRules.some((rule) => rule.source === "**/*.html")).toBe(false);

		const nginxConf = readFileSync(resolve(REPO_ROOT, "nginx/default.conf"), "utf8");
		const nginxCsps = [
			...nginxConf.matchAll(/add_header\s+Content-Security-Policy\s+"([^"]+)"(?:\s+always)?\s*;/g),
		].map((m) => m[1]);
		expect(nginxCsps.length).toBeGreaterThanOrEqual(5);
		for (const nginxCsp of nginxCsps) {
			expect(nginxCsp).toBe(expectedCsp);
		}

		const serverTs = readFileSync(resolve(REPO_ROOT, "backend/infrastructure/http/server.ts"), "utf8");
		const backendCspMatch = serverTs.match(/const\s+SPA_CONTENT_SECURITY_POLICY\s*=\s*(["'`])([\s\S]*?)\1\s*;/);
		expect(backendCspMatch?.[2]).toBe(expectedCsp);
	});
});

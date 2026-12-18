import type { Component, Framework } from "../../../manifest/schema.ts";
import { compareStrings } from "./package-json.ts";

/**
 * Curated framework/tooling fingerprints. Names are the actual package names so
 * every entry is verifiable against `package.json`. ORMs and database drivers
 * are intentionally excluded here — they are reported under `database` instead
 * of being duplicated as frameworks.
 *
 * Component frameworks use `basis: "declared"` and the declared specifier
 * (catalog-resolved when applicable). The builder aggregates system frameworks
 * by name, first-seen wins.
 */
const FRAMEWORK_PACKAGES = new Set([
	"hono",
	"express",
	"fastify",
	"koa",
	"@nestjs/core",
	"next",
	"react",
	"vue",
	"svelte",
	"solid-js",
	"@tanstack/react-router",
	"@tanstack/solid-router",
	"@tanstack/vue-router",
	"astro",
	"@remix-run/react",
	"remix",
	"vite",
	"vitest",
	"jest",
	"playwright",
	"@playwright/test",
	"cypress",
	"tailwindcss",
	"electron",
	"expo",
	"react-native",
	"nuxt",
	"@sveltejs/kit",
	"@angular/core",
]);

export function detectFrameworks(
	dependencies: Component["dependencies"],
	redact: (value: string) => string,
): Framework[] {
	const specifiers = new Map<string, string>();
	for (const dependency of [...dependencies.runtime, ...dependencies.dev]) {
		if (
			!specifiers.has(dependency.name) &&
			dependency.specifier !== null &&
			dependency.specifier !== undefined
		) {
			specifiers.set(dependency.name, dependency.specifier);
		}
	}
	const frameworks: Framework[] = [];
	for (const name of [...specifiers.keys()].sort(compareStrings)) {
		if (!FRAMEWORK_PACKAGES.has(name)) {
			continue;
		}
		const specifier = specifiers.get(name);
		frameworks.push({
			name,
			version: specifier === undefined ? null : redact(specifier),
			basis: "declared",
		});
	}
	return frameworks;
}

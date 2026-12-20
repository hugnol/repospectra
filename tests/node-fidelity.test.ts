import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import type { Manifest } from "../src/manifest/schema.ts";
import { validateManifest } from "../src/manifest/validate.ts";
import {
	fixturesDir,
	makeTempDir,
	removeTempDir,
	runCli,
	writeFile,
} from "./support.ts";

const EXAMPLE_MONOREPO = path.join(fixturesDir, "node-full-monorepo");

async function scanJson(
	root: string,
	extraArgs: readonly string[] = [],
): Promise<{ manifest: Manifest; raw: string; stderr: string }> {
	const result = await runCli([
		"scan",
		root,
		"--format",
		"json",
		"--stdout",
		...extraArgs,
	]);
	assert.equal(result.code, 0, result.stderr);
	const manifest = validateManifest(JSON.parse(result.stdout));
	return { manifest, raw: result.stdout, stderr: result.stderr };
}

function component(manifest: Manifest, id: string) {
	const found = manifest.components.find((item) => item.id === id);
	assert.ok(found, `missing component ${id}`);
	return found;
}

const EXAMPLE_MONOREPO_SENTINELS = [
	"root-schema-sentinel-00001",
	"super-secret-denied-value-12345",
	"cred-sentinel-98765",
	"PRIVATE-SECRET-SENTINEL-55555",
	"unique-jwt-sentinel-11111",
	"unique-db-pass-sentinel-22222",
	"unique-mode-sentinel-33333",
	"deploy-secret-sentinel-54321",
	"hunter2",
	"topsecret-readme-value",
	"admin@example.invalid",
	"/home/alice",
	"AKIAIOSFODNN7EXAMPLE",
];

describe("Phase 3 fidelity", () => {
	it("scans the full monorepo fixture with provenance and no leaked values", async () => {
		const { manifest, raw, stderr } = await scanJson(EXAMPLE_MONOREPO);
		assert.equal(stderr, "");
		assert.deepEqual(
			manifest.components.map((item) => item.id),
			[".", "apps/server", "packages/db"],
		);

		assert.equal(manifest.system.id, "@fixture/example-monorepo");
		assert.equal(manifest.system.name, "@fixture/example-monorepo");
		assert.ok(manifest.system.description !== null);
		assert.match(
			manifest.system.description,
			/^Example Monorepo is a sample application/,
		);
		assert.match(manifest.system.description, /<email>/);
		assert.match(manifest.system.description, /~\/private\/notes/);
		assert.match(manifest.system.description, /\[REDACTED\]/);
		assert.ok(manifest.system.description.length <= 280);
		assert.deepEqual(manifest.system.packageManagers, ["pnpm@9.15.0"]);
		assert.deepEqual(manifest.system.buildSystems, ["turbo"]);
		assert.deepEqual(manifest.system.frameworks, [
			{ name: "hono", version: "^5.0.0", basis: "declared" },
			{ name: "vitest", version: "^3.0.0", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.databases, [
			{ engine: "sqlite", orm: "drizzle" },
		]);

		const root = component(manifest, ".");
		assert.deepEqual(root.docs, {
			readme: "README.md",
			files: ["README.md", "docs/guide.md"],
		});
		assert.deepEqual(root.env, [
			{
				name: "LOG_LEVEL",
				source: ".env.schema",
				sensitive: false,
				basis: "declared",
			},
			{
				name: "ROOT_TOKEN",
				source: ".env.schema",
				sensitive: true,
				basis: "declared",
			},
		]);
		assert.equal(root.dependencies.dev[0]?.resolved, "2.4.0");
		assert.equal(root.dependencies.dev[0]?.basis, "resolved");

		const server = component(manifest, "apps/server");
		assert.equal(server.kind, "application");
		assert.deepEqual(server.docs, {
			readme: "apps/server/README.md",
			files: ["apps/server/README.md"],
		});
		assert.deepEqual(
			server.env.map((item) => [
				item.name,
				item.source,
				item.sensitive,
				item.basis,
				item.confidence ?? null,
			]),
			[
				[
					"BUN_PORT",
					"apps/server/src/index.ts:14",
					false,
					"heuristic",
					"medium",
				],
				["DATABASE_URL", "apps/server/.env.example", true, "declared", null],
				["JWT_SECRET", "apps/server/.env.example", true, "declared", null],
				["PORT", "apps/server/.env.example", false, "declared", null],
				["VITE_MODE", "apps/server/.env.example", false, "declared", null],
			],
		);
		assert.deepEqual(
			server.dependencies.runtime.map((item) => [
				item.name,
				item.specifier,
				item.resolved,
				item.basis,
			]),
			[
				["hono", "^5.0.0", "5.2.0", "resolved"],
				["zod", "^4.0.0", "4.1.0", "resolved"],
			],
		);
		assert.deepEqual(
			server.dependencies.dev.map((item) => [
				item.name,
				item.resolved,
				item.basis,
			]),
			[["vitest", "3.2.0", "resolved"]],
		);
		assert.deepEqual(server.dependencies.internal, [
			{
				name: "@fixture/db",
				specifier: "workspace:*",
				basis: "declared",
			},
		]);
		assert.deepEqual(
			server.routes.map((item) => [
				item.method,
				item.path,
				item.framework,
				item.confidence,
				item.basis,
			]),
			[
				["GET", "/api/health", "hono", "medium", "heuristic"],
				["POST", "/api/items", "hono", "medium", "heuristic"],
				["GET", "/api/items/:param", "hono", "low", "heuristic"],
			],
		);
		assert.equal(server.routes[0]?.source, "apps/server/src/index.ts:5");
		assert.equal(server.database, null);
		assert.equal(
			server.scripts.deploy,
			"API_KEY=[REDACTED] ./scripts/deploy.sh",
		);
		assert.equal(
			server.scripts.start,
			"DATABASE_URL=[REDACTED] node src/index.ts",
		);

		const db = component(manifest, "packages/db");
		assert.deepEqual(db.docs, {
			readme: "packages/db/README.md",
			files: ["packages/db/README.md"],
		});
		assert.equal(db.database?.engine, "sqlite");
		assert.equal(db.database?.orm, "drizzle");
		assert.equal(db.database?.migrations, "drizzle");
		assert.deepEqual(
			db.database?.tables.map((table) => [
				table.name,
				table.source,
				table.basis,
			]),
			[
				["audit_log", "packages/db/migrations/0001_init.sql", "heuristic"],
				["session", "packages/db/src/schema.ts", "heuristic"],
				["user", "packages/db/src/schema.ts", "heuristic"],
			],
		);
		assert.deepEqual(
			db.dependencies.runtime.map((item) => [
				item.name,
				item.resolved,
				item.basis,
			]),
			[
				["better-sqlite3", "11.10.0", "resolved"],
				["drizzle-orm", "0.44.0", "resolved"],
			],
		);

		for (const sentinel of EXAMPLE_MONOREPO_SENTINELS) {
			assert.equal(raw.includes(sentinel), false, sentinel);
		}
		const serialized = JSON.stringify(manifest);
		for (const denied of [
			"credentials.json",
			"secrets.txt",
			'"source":".env"',
			'"docs":{"readme":"credentials',
		]) {
			assert.equal(serialized.includes(denied), false, denied);
		}
	});

	it("is deterministic and --strict drops low-confidence heuristic findings", async () => {
		const first = await scanJson(EXAMPLE_MONOREPO);
		const second = await scanJson(EXAMPLE_MONOREPO);
		assert.equal(first.raw, second.raw);

		const strict = await scanJson(EXAMPLE_MONOREPO, ["--strict"]);
		const routes = component(strict.manifest, "apps/server").routes;
		assert.deepEqual(
			routes.map((item) => `${item.method} ${item.path}`),
			["GET /api/health", "POST /api/items"],
		);
		assert.equal(
			component(strict.manifest, "apps/server").env.some(
				(item) => item.name === "BUN_PORT",
			),
			true,
		);
	});

	it("extracts Next.js and TanStack file routes", async () => {
		const next = await scanJson(path.join(fixturesDir, "node-next-routes"));
		assert.deepEqual(
			component(next.manifest, ".").routes.map((item) => [
				item.method,
				item.path,
				item.framework,
				item.confidence,
			]),
			[
				["GET", "/", "next", "medium"],
				["GET", "/about", "next", "medium"],
				["ALL", "/api/echo", "next", "medium"],
				["GET", "/api/health", "next", "medium"],
				["GET", "/legacy", "next", "medium"],
				["GET", "/users/:id", "next", "medium"],
			],
		);

		const tanstack = await scanJson(
			path.join(fixturesDir, "node-tanstack-routes"),
		);
		assert.deepEqual(
			component(tanstack.manifest, ".").routes.map((item) => [
				item.method,
				item.path,
				item.framework,
				item.confidence,
			]),
			[
				["GET", "/", "tanstack-router", "medium"],
				["GET", "/about", "tanstack-router", "medium"],
				["GET", "/files/*", "tanstack-router", "medium"],
				["GET", "/posts", "tanstack-router", "medium"],
				["GET", "/posts/:postId", "tanstack-router", "medium"],
			],
		);
	});

	it("extracts Next.js routes from src/app and src/pages", async () => {
		const root = await makeTempDir("repospectra-next-src-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({
					name: "next-src-app",
					dependencies: { next: "^16.0.0" },
				}),
			);
			await writeFile(
				root,
				"src/app/page.tsx",
				"export default function Page() { return null; }\n",
			);
			await writeFile(
				root,
				"src/app/api/health/route.ts",
				"export async function GET() { return new Response('ok'); }\n",
			);
			await writeFile(
				root,
				"src/pages/about.tsx",
				"export default function About() { return null; }\n",
			);
			await writeFile(
				root,
				"src/pages/api/items.ts",
				"export default function handler() {}\n",
			);

			const { manifest, stderr } = await scanJson(root);
			assert.equal(stderr, "");
			assert.deepEqual(
				component(manifest, ".").routes.map((item) => [
					item.method,
					item.path,
					item.framework,
				]),
				[
					["GET", "/", "next"],
					["GET", "/about", "next"],
					["GET", "/api/health", "next"],
					["ALL", "/api/items", "next"],
				],
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("extracts Express routes from a dependency-gated package", async () => {
		const { manifest } = await scanJson(path.join(fixturesDir, "node-express"));
		assert.deepEqual(
			component(manifest, ".").routes.map((item) => [
				item.method,
				item.path,
				item.framework,
				item.confidence,
			]),
			[
				["GET", "/", "express", "medium"],
				["POST", "/api/widgets", "express", "medium"],
			],
		);
		assert.deepEqual(manifest.system.frameworks, [
			{ name: "express", version: "^4.21.0", basis: "declared" },
		]);
	});

	it("extracts Prisma models, provider, and legacy SQL tables", async () => {
		const { manifest } = await scanJson(path.join(fixturesDir, "node-prisma"));
		const database = component(manifest, ".").database;
		assert.equal(database?.engine, "postgresql");
		assert.equal(database?.orm, "prisma");
		assert.equal(database?.migrations, "prisma");
		assert.deepEqual(
			database?.tables.map((table) => table.name),
			["Post", "legacy", "users"],
		);
		assert.equal(
			database?.tables.some((table) => table.name === "Fake"),
			false,
		);
		for (const table of database?.tables ?? []) {
			assert.equal(table.basis, "heuristic");
		}
		assert.deepEqual(manifest.system.databases, [
			{ engine: "postgresql", orm: "prisma" },
		]);
	});

	it("warns and keeps declared-only output for a malformed pnpm lockfile", async () => {
		const root = await makeTempDir("repospectra-lock-bad-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({
					name: "lock-bad",
					dependencies: { zod: "^4.0.0", linked: "link:../linked" },
				}),
			);
			await writeFile(root, "src/index.ts", "export const x = 1;\n");
			await writeFile(root, "pnpm-lock.yaml", "importers: [\n");
			const { manifest, stderr } = await scanJson(root);
			assert.match(stderr, /skipping pnpm-lock\.yaml resolution/);
			const deps = component(manifest, ".").dependencies.runtime;
			assert.deepEqual(
				deps.map((item) => [item.name, item.resolved, item.basis]),
				[
					["linked", null, "declared"],
					["zod", null, "declared"],
				],
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("resolves pnpm lockfiles split across multiple YAML documents", async () => {
		const root = await makeTempDir("repospectra-lock-multidoc-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({
					name: "lock-multidoc",
					dependencies: { zod: "^4.0.0" },
				}),
			);
			await writeFile(root, "src/index.ts", "export const x = 1;\n");
			await writeFile(
				root,
				"pnpm-lock.yaml",
				`lockfileVersion: '9.0'

importers:
  .:
    dependencies:
      zod:
        specifier: ^4.0.0
        version: 4.1.0
---
settings:
  autoInstallPeers: true
`,
			);
			const { manifest, stderr } = await scanJson(root);
			assert.equal(stderr, "");
			assert.deepEqual(
				component(manifest, ".").dependencies.runtime.map((item) => [
					item.name,
					item.resolved,
					item.basis,
				]),
				[["zod", "4.1.0", "resolved"]],
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("caps and redacts README summaries and lists docs files", async () => {
		const root = await makeTempDir("repospectra-docs-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "docs-fixture", main: "src/index.ts" }),
			);
			await writeFile(root, "src/index.ts", "export const x = 1;\n");
			const longParagraph = `Home inventory contact owner@example.com at /home/owner/app. ${"Home inventory ".repeat(30)}`;
			await writeFile(
				root,
				"README.md",
				`# Docs Fixture\n\n![badge](https://example.invalid/badge.svg)\n\n${longParagraph}\n\nSecond paragraph.\n`,
			);
			await writeFile(root, "docs/guide.md", "# Guide\n");
			await writeFile(root, "extra.txt", "not docs\n");
			await writeFile(root, "credentials.txt", "not docs\n");

			const { manifest, raw } = await scanJson(root);
			const docs = manifest.system.description;
			assert.ok(docs !== null);
			assert.ok(docs.length <= 280);
			assert.equal(docs.endsWith("…"), true);
			assert.equal(docs.includes("<email>"), true);
			assert.equal(docs.includes("~/app"), true);
			assert.equal(docs.includes("Second paragraph"), false);
			assert.deepEqual(component(manifest, ".").docs, {
				readme: "README.md",
				files: ["README.md", "docs/guide.md"],
			});
			assert.equal(raw.includes("owner@example.com"), false);
			assert.equal(raw.includes("/home/owner"), false);
			assert.equal(raw.includes("credentials.txt"), false);
		} finally {
			await removeTempDir(root);
		}
	});

	it("composes Express router mount prefixes across files", async () => {
		const root = await makeTempDir("repospectra-express-mount-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({
					name: "express-mount",
					main: "src/index.ts",
					dependencies: { express: "^4.21.0" },
				}),
			);
			await writeFile(
				root,
				"src/index.ts",
				`import express from "express";
import tasksRouter from "./routes/tasks.js";

const app = express();
const api = express.Router();

app.get("/health", (_req, res) => res.send("ok"));
app.use("/api", api);
api.use("/v1", tasksRouter);

export default app;
`,
			);
			await writeFile(
				root,
				"src/routes/tasks.ts",
				`import { Router } from "express";

const router = Router();

router.get("/", (_req, res) => res.send("ok"));
router.post("/", (_req, res) => res.send("ok"));
router.get("/:id", (_req, res) => res.send("ok"));

export default router;
`,
			);
			const { manifest, stderr } = await scanJson(root);
			assert.equal(stderr, "");
			assert.deepEqual(
				component(manifest, ".").routes.map((item) => [
					item.method,
					item.path,
					item.framework,
					item.confidence,
				]),
				[
					["GET", "/api/v1", "express", "medium"],
					["POST", "/api/v1", "express", "medium"],
					["GET", "/api/v1/:id", "express", "medium"],
					["GET", "/health", "express", "medium"],
				],
			);
		} finally {
			await removeTempDir(root);
		}
	});
});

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

const GO_FIXTURE = path.join(fixturesDir, "go-mod");

const GO_SENTINELS = [
	"go-declared-sentinel-33333",
	"go-denied-sentinel-11111",
	"go-credentials-sentinel-22222",
];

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

describe("Phase 4b Go detector", () => {
	it("scans the Go module fixture with provenance and no leaked values", async () => {
		const { manifest, raw, stderr } = await scanJson(GO_FIXTURE);
		assert.equal(stderr, "");
		assert.deepEqual(
			manifest.components.map((item) => item.id),
			[".", "internal/core"],
		);
		for (const sentinel of GO_SENTINELS) {
			assert.equal(raw.includes(sentinel), false, sentinel);
		}
		assert.equal(raw.includes('"source":".env"'), false);
		assert.equal(raw.includes("credentials.json"), false);
		assert.equal(raw.includes("test-only"), false);
		assert.equal(raw.includes("testdata-only"), false);
		assert.equal(raw.includes("TEST_ONLY_GO_SECRET"), false);
		assert.equal(raw.includes("TESTDATA_ONLY_SECRET"), false);

		assert.equal(manifest.system.id, "example.com/inventory");
		assert.equal(manifest.system.name, "example.com/inventory");
		assert.deepEqual(manifest.system.packageManagers, ["go"]);
		assert.deepEqual(manifest.system.buildSystems, ["go"]);
		assert.deepEqual(manifest.system.runtimes, [
			{ name: "go", version: "1.22", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.frameworks, [
			{ name: "gin", version: "v1.10.0", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.databases, [
			{ engine: "postgresql", orm: "gorm" },
		]);

		const root = component(manifest, ".");
		assert.equal(root.name, "example.com/inventory");
		assert.equal(root.kind, "application");
		assert.equal(root.ecosystem, "go");
		assert.equal(root.language, "go");
		assert.deepEqual(root.runtime, {
			name: "go",
			version: "1.22",
			basis: "declared",
		});
		assert.deepEqual(root.entrypoints, ["main.go"]);
		assert.deepEqual(root.frameworks, [
			{ name: "gin", version: "v1.10.0", basis: "declared" },
		]);
		assert.deepEqual(root.dependencies.runtime, [
			{
				name: "github.com/gin-gonic/gin",
				specifier: "v1.10.0",
				scope: "direct",
				basis: "declared",
			},
			{
				name: "github.com/jackc/pgx/v5",
				specifier: "v5.6.0",
				scope: "indirect",
				basis: "declared",
			},
			{
				name: "gorm.io/driver/postgres",
				specifier: "v1.5.9",
				scope: "direct",
				basis: "declared",
			},
			{
				name: "gorm.io/gorm",
				specifier: "v1.25.12",
				scope: "direct",
				basis: "declared",
			},
		]);
		assert.deepEqual(root.dependencies.internal, [
			{
				name: "example.com/inventory-core",
				specifier: "v0.1.0",
				basis: "declared",
			},
		]);
		assert.deepEqual(
			root.routes.map((item) => [
				item.method,
				item.path,
				item.framework,
				item.confidence,
				item.basis,
			]),
			[
				["GET", "/api/:dynamic", "gin", "low", "heuristic"],
				["GET", "/api/items", "gin", "medium", "heuristic"],
				["POST", "/api/items", "gin", "medium", "heuristic"],
				["GET", "/api/v2/ping", "gin", "medium", "heuristic"],
				["GET", "/health", "gin", "medium", "heuristic"],
			],
		);
		assert.equal(root.routes[0]?.source, "main.go:17");
		assert.equal(
			root.routes.some(
				(route) =>
					route.path.includes("test-only") ||
					route.path.includes("testdata-only"),
			),
			false,
		);
		assert.deepEqual(
			root.env.map((item) => [
				item.name,
				item.source,
				item.sensitive,
				item.basis,
				item.confidence ?? null,
			]),
			[
				["API_TOKEN", "main.go:23", true, "heuristic", "medium"],
				["APP_MODE", "main.go:24", false, "heuristic", "medium"],
				["DATABASE_URL", "main.go:22", true, "heuristic", "medium"],
				["GO_DECLARED_TOKEN", ".env.example", true, "declared", null],
				["LOG_LEVEL", ".env.example", false, "declared", null],
				["PORT", "main.go:21", false, "heuristic", "medium"],
			],
		);
		assert.equal(root.database?.engine, "postgresql");
		assert.equal(root.database?.orm, "gorm");
		assert.equal(root.database?.migrations, "sql");
		assert.deepEqual(
			root.database?.tables.map((table) => [
				table.name,
				table.source,
				table.basis,
			]),
			[
				["items", "migrations/0001_init.sql", "heuristic"],
				["users", "migrations/0001_init.sql", "heuristic"],
			],
		);
		assert.equal(
			root.database?.tables.some(
				(table) =>
					table.name === "ignored_commented" || table.name === "blocked_table",
			),
			false,
		);

		const core = component(manifest, "internal/core");
		assert.equal(core.name, "example.com/inventory-core");
		assert.equal(core.kind, "library");
		assert.deepEqual(core.dependencies, {
			runtime: [],
			dev: [],
			internal: [],
		});
		assert.equal(core.database, null);

		assert.deepEqual(manifest.graph.edges, [
			{ from: ".", to: "internal/core", type: "workspace" },
		]);
	});

	it("is deterministic and --strict drops low-confidence routes", async () => {
		const first = await scanJson(GO_FIXTURE);
		const second = await scanJson(GO_FIXTURE);
		assert.equal(first.raw, second.raw);
		const strict = await scanJson(GO_FIXTURE, ["--strict"]);
		assert.deepEqual(
			component(strict.manifest, ".").routes.map((route) => route.path),
			["/api/items", "/api/items", "/api/v2/ping", "/health"],
		);
	});

	it("fails on a malformed root go.mod and warns on malformed nested manifests and go.work", async () => {
		const rootBad = await makeTempDir("repospectra-go-bad-root-");
		try {
			await writeFile(rootBad, "go.mod", "go 1.22\n");
			const result = await runCli([
				"scan",
				rootBad,
				"--format",
				"json",
				"--stdout",
			]);
			assert.notEqual(result.code, 0);
			assert.match(result.stderr, /malformed go\.mod/);
		} finally {
			await removeTempDir(rootBad);
		}

		const nestedBad = await makeTempDir("repospectra-go-bad-nested-");
		try {
			await writeFile(
				nestedBad,
				"go.mod",
				`module example.com/root

go 1.22
`,
			);
			await writeFile(
				nestedBad,
				"go.work",
				`go 1.22

use (
`,
			);
			await writeFile(nestedBad, "broken/go.mod", "require (\n");
			await writeFile(
				nestedBad,
				"broken/main.go",
				"package main\nfunc main() {}\n",
			);
			const { manifest, stderr } = await scanJson(nestedBad);
			assert.match(stderr, /skipping malformed go\.work: unterminated block/);
			assert.match(
				stderr,
				/skipping malformed broken\/go\.mod: unterminated block/,
			);
			assert.deepEqual(
				manifest.components.map((item) => item.id),
				["."],
			);
		} finally {
			await removeTempDir(nestedBad);
		}
	});

	it("resolves go.work use directives, workspace replaces, and workspace requires", async () => {
		const root = await makeTempDir("repospectra-go-work-");
		try {
			await writeFile(
				root,
				"go.work",
				`go 1.22

use (
	.
	./service
)

replace example.com/shared => ./shared
`,
			);
			await writeFile(
				root,
				"go.mod",
				`module example.com/root

go 1.22

require (
	github.com/gin-gonic/gin v1.10.0
	example.com/shared v0.1.0
	example.com/service v0.0.0
)
`,
			);
			await writeFile(
				root,
				"service/go.mod",
				`module example.com/service

go 1.22

require (
	github.com/gin-gonic/gin v1.10.0
	example.com/shared v0.1.0
)
`,
			);
			await writeFile(
				root,
				"service/main.go",
				`package main

import "github.com/gin-gonic/gin"

func main() {
	r := gin.Default()
	r.GET("/service-health", func(c *gin.Context) {})
}
`,
			);
			await writeFile(
				root,
				"shared/go.mod",
				`module example.com/shared

go 1.22
`,
			);
			await writeFile(
				root,
				"shared/shared.go",
				'package shared\n\nfunc Name() string { return "shared" }\n',
			);

			const { manifest, stderr } = await scanJson(root);
			assert.equal(stderr, "");
			assert.deepEqual(
				manifest.components.map((item) => item.id),
				[".", "service", "shared"],
			);
			assert.equal(manifest.system.id, "example.com/root");
			assert.deepEqual(manifest.system.packageManagers, ["go"]);

			const rootComponent = component(manifest, ".");
			assert.equal(rootComponent.kind, "workspace-root");
			assert.deepEqual(
				rootComponent.dependencies.internal.map((item) => item.name),
				["example.com/service", "example.com/shared"],
			);
			const service = component(manifest, "service");
			assert.equal(service.kind, "application");
			assert.deepEqual(service.entrypoints, ["service/main.go"]);
			assert.deepEqual(
				service.routes.map((item) => [item.method, item.path, item.framework]),
				[["GET", "/service-health", "gin"]],
			);
			assert.deepEqual(service.dependencies.internal, [
				{
					name: "example.com/shared",
					specifier: "v0.1.0",
					basis: "declared",
				},
			]);
			assert.deepEqual(manifest.graph.edges, [
				{ from: ".", to: "service", type: "workspace" },
				{ from: ".", to: "shared", type: "workspace" },
				{ from: "service", to: "shared", type: "workspace" },
			]);
		} finally {
			await removeTempDir(root);
		}
	});

	it("extracts chi, fiber, gorilla/mux, and net/http routes", async () => {
		const root = await makeTempDir("repospectra-go-frameworks-");
		try {
			await writeFile(
				root,
				"go.mod",
				`module example.com/routes

go 1.22

require (
	github.com/go-chi/chi/v5 v5.1.0
	github.com/gofiber/fiber/v2 v2.52.5
	github.com/gorilla/mux v1.8.1
)
`,
			);
			await writeFile(
				root,
				"net_routes.go",
				`package routes

import "net/http"

func registerHTTP() {
	http.HandleFunc("GET /ping", func(w http.ResponseWriter, r *http.Request) {})
	http.HandleFunc("/legacy-http", func(w http.ResponseWriter, r *http.Request) {})
}
`,
			);
			await writeFile(
				root,
				"gorilla_routes.go",
				`package routes

import "github.com/gorilla/mux"

func registerGorilla(m *mux.Router) {
	m.HandleFunc("/widgets", func(w http.ResponseWriter, r *http.Request) {}).Methods("GET", "POST")
	m.HandleFunc("/legacy-mux", func(w http.ResponseWriter, r *http.Request) {})
}
`,
			);
			await writeFile(
				root,
				"chi_routes.go",
				`package routes

import "github.com/go-chi/chi/v5"

func registerChi(r chi.Router) {
	r.Get("/things", func(w http.ResponseWriter, r *http.Request) {})
	r.Post("/things", func(w http.ResponseWriter, r *http.Request) {})
}
`,
			);
			await writeFile(
				root,
				"fiber_routes.go",
				`package routes

import "github.com/gofiber/fiber/v2"

func registerFiber() {
	app := fiber.New()
	app.Get("/fiber", func(c *fiber.Ctx) error { return nil })
}
`,
			);
			const { manifest, stderr } = await scanJson(root);
			assert.equal(stderr, "");
			const app = component(manifest, ".");
			assert.deepEqual(
				app.routes.map((item) => [
					item.method,
					item.path,
					item.framework,
					item.confidence,
				]),
				[
					["GET", "/fiber", "fiber", "medium"],
					["ALL", "/legacy-http", "net/http", "medium"],
					["ALL", "/legacy-mux", "gorilla-mux", "medium"],
					["GET", "/ping", "net/http", "medium"],
					["GET", "/things", "chi", "medium"],
					["POST", "/things", "chi", "medium"],
					["GET", "/widgets", "gorilla-mux", "medium"],
					["POST", "/widgets", "gorilla-mux", "medium"],
				],
			);
			assert.deepEqual(manifest.system.frameworks, [
				{ name: "chi", version: "v5.1.0", basis: "declared" },
				{ name: "fiber", version: "v2.52.5", basis: "declared" },
				{ name: "gorilla-mux", version: "v1.8.1", basis: "declared" },
			]);
		} finally {
			await removeTempDir(root);
		}
	});

	it("respects detector flags for routes, database, and env extraction", async () => {
		const root = await makeTempDir("repospectra-go-flags-");
		try {
			await writeFile(
				root,
				"go.mod",
				`module example.com/flags

go 1.22

require github.com/gin-gonic/gin v1.10.0
`,
			);
			await writeFile(
				root,
				"main.go",
				`package main

import (
	"os"

	"github.com/gin-gonic/gin"
)

func main() {
	_ = os.Getenv("PORT")
	r := gin.Default()
	r.GET("/health", func(c *gin.Context) {})
}
`,
			);
			await writeFile(
				root,
				"migrations/0001_init.sql",
				"CREATE TABLE items (id INTEGER PRIMARY KEY);\n",
			);
			await writeFile(root, ".env.example", "PORT=3000\n");
			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({
					detectors: { routes: false, database: false, config: false },
				}),
			);
			const { manifest } = await scanJson(root);
			const app = component(manifest, ".");
			assert.deepEqual(app.routes, []);
			assert.equal(app.database, null);
			assert.deepEqual(app.env, []);
			assert.deepEqual(app.entrypoints, ["main.go"]);
		} finally {
			await removeTempDir(root);
		}
	});
});

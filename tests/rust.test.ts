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

const RUST_FIXTURE = path.join(fixturesDir, "rust-workspace");

const RUST_SENTINELS = [
	"root-schema-sentinel-99999",
	"rust-denied-env-sentinel-11111",
	"rust-credentials-sentinel-22222",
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

describe("Phase 4b Rust detector", () => {
	it("scans the Cargo workspace fixture with provenance and no leaked values", async () => {
		const { manifest, raw, stderr } = await scanJson(RUST_FIXTURE);
		assert.equal(stderr, "");
		assert.deepEqual(
			manifest.components.map((item) => item.id),
			[".", "crates/app", "crates/shared"],
		);
		for (const sentinel of RUST_SENTINELS) {
			assert.equal(raw.includes(sentinel), false, sentinel);
		}
		assert.equal(raw.includes('"source":".env"'), false);
		assert.equal(raw.includes("credentials.json"), false);

		assert.equal(manifest.system.id, "rust-workspace");
		assert.deepEqual(manifest.system.packageManagers, ["cargo"]);
		assert.deepEqual(manifest.system.buildSystems, ["cargo"]);
		assert.deepEqual(manifest.system.runtimes, [
			{ name: "rust", version: "1.79.0", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.frameworks, [
			{ name: "axum", version: "0.7.5", basis: "declared" },
			{ name: "tokio", version: "1.40.0", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.databases, [
			{ engine: "postgresql", orm: "sqlx" },
		]);

		const root = component(manifest, ".");
		assert.equal(root.name, "rust-workspace");
		assert.equal(root.kind, "workspace-root");
		assert.equal(root.ecosystem, "rust");
		assert.equal(root.language, "rust");
		assert.deepEqual(root.runtime, {
			name: "rust",
			version: "1.79.0",
			basis: "declared",
		});
		assert.deepEqual(root.env, [
			{
				name: "LOG_LEVEL",
				source: ".env.schema",
				sensitive: false,
				basis: "declared",
			},
			{
				name: "ROOT_API_TOKEN",
				source: ".env.schema",
				sensitive: true,
				basis: "declared",
			},
		]);
		assert.deepEqual(root.dependencies, {
			runtime: [],
			dev: [],
			internal: [],
		});
		assert.equal(root.database, null);

		const app = component(manifest, "crates/app");
		assert.equal(app.name, "inventory-api");
		assert.equal(app.kind, "application");
		assert.deepEqual(app.entrypoints, ["crates/app/src/main.rs"]);
		assert.deepEqual(app.frameworks, [
			{ name: "axum", version: "0.7.5", basis: "declared" },
			{ name: "tokio", version: "1.40.0", basis: "declared" },
		]);
		assert.deepEqual(
			app.dependencies.runtime.map((item) => [
				item.name,
				item.specifier,
				item.basis,
			]),
			[
				["axum", "0.7.5", "declared"],
				["sqlx", "0.8.2", "declared"],
				["tokio", "1.40.0", "declared"],
			],
		);
		assert.deepEqual(app.dependencies.internal, [
			{ name: "inventory-core", specifier: "0.2.0", basis: "declared" },
		]);
		assert.deepEqual(
			app.routes.map((item) => [
				item.method,
				item.path,
				item.framework,
				item.confidence,
				item.basis,
			]),
			[
				["GET", "/health", "axum", "medium", "heuristic"],
				["POST", "/items", "axum", "medium", "heuristic"],
				["GET", "/items/:id", "axum", "medium", "heuristic"],
				["GET", ":dynamic", "axum", "low", "heuristic"],
			],
		);
		assert.equal(app.routes[0]?.source, "crates/app/src/main.rs:17");
		assert.equal(
			app.routes.some(
				(route) =>
					route.path.includes("commented-out") ||
					route.path.includes("test-only"),
			),
			false,
		);
		assert.deepEqual(
			app.env.map((item) => [
				item.name,
				item.sensitive,
				item.basis,
				item.confidence,
			]),
			[
				["BUILD_API_KEY", true, "heuristic", "medium"],
				["DATABASE_URL", true, "heuristic", "medium"],
				["PORT", false, "heuristic", "medium"],
				["REDIS_CACHE_URL", true, "heuristic", "medium"],
			],
		);
		assert.equal(
			app.env.some((item) => item.name === "TEST_ONLY_SECRET"),
			false,
		);

		assert.equal(app.database?.engine, "postgresql");
		assert.equal(app.database?.orm, "sqlx");
		assert.equal(app.database?.migrations, "sqlx");
		assert.deepEqual(
			app.database?.tables.map((table) => [
				table.name,
				table.source,
				table.basis,
			]),
			[
				[
					"inventory_items",
					"crates/app/migrations/20240101000000_init.sql",
					"heuristic",
				],
				["users", "crates/app/migrations/20240101000000_init.sql", "heuristic"],
			],
		);
		assert.equal(
			app.database?.tables.some(
				(table) =>
					table.name === "commented_table" || table.name === "blocked_table",
			),
			false,
		);

		const shared = component(manifest, "crates/shared");
		assert.equal(shared.name, "inventory-core");
		assert.equal(shared.kind, "library");
		assert.deepEqual(shared.runtime, {
			name: "rust",
			version: "1.79.0",
			basis: "declared",
		});
		assert.deepEqual(shared.dependencies.runtime, [
			{ name: "serde", specifier: "1.0.210", basis: "declared" },
		]);
		assert.equal(shared.database, null);

		assert.deepEqual(manifest.graph.edges, [
			{ from: ".", to: "crates/app", type: "workspace" },
			{ from: ".", to: "crates/shared", type: "workspace" },
			{ from: "crates/app", to: "crates/shared", type: "workspace" },
		]);
	});

	it("is deterministic and --strict drops low-confidence routes", async () => {
		const first = await scanJson(RUST_FIXTURE);
		const second = await scanJson(RUST_FIXTURE);
		assert.equal(first.raw, second.raw);
		const strict = await scanJson(RUST_FIXTURE, ["--strict"]);
		assert.deepEqual(
			component(strict.manifest, "crates/app").routes.map(
				(route) => route.path,
			),
			["/health", "/items", "/items/:id"],
		);
	});

	it("fails on a malformed root Cargo.toml but warns and continues on a malformed member", async () => {
		const rootBad = await makeTempDir("repospectra-rust-bad-root-");
		try {
			await writeFile(rootBad, "Cargo.toml", "[package\nname = 'broken'");
			const result = await runCli([
				"scan",
				rootBad,
				"--format",
				"json",
				"--stdout",
			]);
			assert.notEqual(result.code, 0);
			assert.match(result.stderr, /malformed Cargo\.toml/);
		} finally {
			await removeTempDir(rootBad);
		}

		const memberBad = await makeTempDir("repospectra-rust-bad-member-");
		try {
			await writeFile(
				memberBad,
				"Cargo.toml",
				`[workspace]
members = ["good", "broken"]

[workspace.dependencies]
serde = "1.0.210"
`,
			);
			await writeFile(
				memberBad,
				"good/Cargo.toml",
				`[package]
name = "good"
version = "0.1.0"
edition = "2021"

[dependencies]
serde = { workspace = true }
`,
			);
			await writeFile(memberBad, "good/src/lib.rs", "pub fn ok() {}\n");
			await writeFile(memberBad, "broken/Cargo.toml", "[package\nname=");
			await writeFile(memberBad, "broken/src/lib.rs", "pub fn no() {}\n");
			const { manifest, stderr } = await scanJson(memberBad);
			assert.match(stderr, /skipping malformed broken\/Cargo\.toml/);
			assert.deepEqual(
				manifest.components.map((item) => item.id),
				[".", "good"],
			);
			assert.deepEqual(component(manifest, "good").dependencies.runtime, [
				{ name: "serde", specifier: "1.0.210", basis: "declared" },
			]);
		} finally {
			await removeTempDir(memberBad);
		}
	});

	it("extracts actix-web and Rocket routes and Diesel schema tables", async () => {
		const root = await makeTempDir("repospectra-rust-frameworks-");
		try {
			await writeFile(
				root,
				"Cargo.toml",
				`[package]
name = "frameworks-demo"
version = "0.1.0"
edition = "2021"

[dependencies]
actix-web = "4.9.0"
diesel = { version = "2.2.0", features = ["sqlite"] }
`,
			);
			await writeFile(
				root,
				"src/main.rs",
				`use actix_web::{get, route, App};

const DYN: &str = "/dynamic";

#[get("/hello")]
async fn hello() {}

#[get(DYN)]
async fn dynamic_route() {}

#[route("/multi", method = "GET", method = "POST")]
async fn multi() {}

fn main() {}
`,
			);
			await writeFile(
				root,
				"src/rocket_routes.rs",
				`use rocket::get;

#[get("/rocket")]
pub fn rocket_route() {}
`,
			);
			await writeFile(
				root,
				"src/schema.rs",
				`diesel::table! {
    users (id) {
        id -> Integer,
    }
}

table! {
    reports (id) {
        id -> Integer,
    }
}
`,
			);
			await writeFile(
				root,
				"migrations/0001_init/up.sql",
				"CREATE TABLE audit_logs (id INTEGER PRIMARY KEY);\n",
			);
			await writeFile(
				root,
				"tests/ignored.rs",
				'use actix_web::get;\n#[get("/ignored")]\npub fn ignored() {}\n',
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
					["GET", "/hello", "actix-web", "medium"],
					["GET", "/multi", "actix-web", "medium"],
					["POST", "/multi", "actix-web", "medium"],
					["GET", "/rocket", "rocket", "medium"],
					["GET", ":dynamic", "actix-web", "low"],
				],
			);
			assert.equal(app.database?.engine, "sqlite");
			assert.equal(app.database?.orm, "diesel");
			assert.equal(app.database?.migrations, "diesel");
			assert.deepEqual(
				app.database?.tables.map((table) => [table.name, table.source]),
				[
					["audit_logs", "migrations/0001_init/up.sql"],
					["reports", "src/schema.rs"],
					["users", "src/schema.rs"],
				],
			);
			assert.deepEqual(manifest.system.frameworks, [
				{ name: "actix-web", version: "4.9.0", basis: "declared" },
			]);
		} finally {
			await removeTempDir(root);
		}
	});

	it("extracts diesel-async engine and example workspace migrations", async () => {
		const root = await makeTempDir("repospectra-rust-example-db-");
		try {
			await writeFile(
				root,
				"Cargo.toml",
				`[workspace]
members = ["examples/*"]
resolver = "2"
`,
			);
			await writeFile(
				root,
				"examples/demo/Cargo.toml",
				`[package]
name = "example-demo"
version = "0.1.0"
edition = "2021"

[dependencies]
diesel = "2.2"
diesel-async = { version = "0.9", features = ["postgres"] }
`,
			);
			await writeFile(root, "examples/demo/src/main.rs", "fn main() {}\n");
			await writeFile(
				root,
				"examples/demo/migrations/0001_init/up.sql",
				"CREATE TABLE widgets (id INTEGER PRIMARY KEY);\n",
			);

			const { manifest, stderr } = await scanJson(root);
			assert.equal(stderr, "");
			const demo = component(manifest, "examples/demo");
			assert.deepEqual(demo.database, {
				engine: "postgresql",
				orm: "diesel",
				migrations: "diesel",
				tables: [
					{
						name: "widgets",
						source: "examples/demo/migrations/0001_init/up.sql",
						basis: "heuristic",
					},
				],
			});
		} finally {
			await removeTempDir(root);
		}
	});

	it("respects detector flags for routes, database, and env extraction", async () => {
		const root = await makeTempDir("repospectra-rust-flags-");
		try {
			await writeFile(
				root,
				"Cargo.toml",
				`[package]
name = "flag-demo"
version = "0.1.0"
edition = "2021"

[dependencies]
axum = "0.7.5"
`,
			);
			await writeFile(
				root,
				"src/main.rs",
				`use axum::{routing::get, Router};

fn main() {
    let _ = std::env::var("PORT");
    let _ = Router::new().route("/health", get(|| async { "ok" }));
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
		} finally {
			await removeTempDir(root);
		}
	});
});

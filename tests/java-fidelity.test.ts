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

const MAVEN_FIXTURE = path.join(fixturesDir, "java-maven-multimodule");
const GRADLE_FIXTURE = path.join(fixturesDir, "java-gradle-spring");

const MAVEN_SENTINELS = [
	"jdbc-url-sentinel-00001",
	"unique-db-pass-sentinel-22222",
	"unique-greeting-sentinel-33333",
	"tag-sentinel-44444",
	"tag-sentinel-55555",
	"dev-token-sentinel-66666",
	"test-key-sentinel-77777",
	"env-leak-sentinel-88888",
	"credentials-leak-sentinel-99999",
	"db-sentinel.invalid",
];

const GRADLE_SENTINELS = [
	"gradle-url-sentinel-00001",
	"gradle-db-pass-sentinel-22222",
	"gradle-key-sentinel-33333",
	"yml-profile-sentinel-44444",
	"gradle-test-key-sentinel-55555",
	"gradle-env-leak-sentinel-66666",
	"gradle-credentials-leak-sentinel-77777",
	"gradle-db-sentinel.invalid",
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

describe("Phase 4a fidelity", () => {
	it("scans the Maven multi-module Spring fixture with provenance and no leaked values", async () => {
		const { manifest, raw, stderr } = await scanJson(MAVEN_FIXTURE);
		assert.equal(stderr, "");
		assert.deepEqual(
			manifest.components.map((item) => item.id),
			[".", "app", "lib"],
		);

		for (const sentinel of MAVEN_SENTINELS) {
			assert.equal(
				raw.includes(sentinel),
				false,
				`sentinel leaked into output: ${sentinel}`,
			);
		}
		assert.equal(raw.includes(".env"), false);
		assert.equal(raw.includes("credentials.json"), false);

		assert.equal(manifest.system.id, "billing-platform");
		assert.equal(manifest.system.name, "billing-platform");
		assert.deepEqual(manifest.system.packageManagers, ["maven"]);
		assert.deepEqual(manifest.system.buildSystems, ["maven"]);
		assert.deepEqual(manifest.system.runtimes, [
			{ name: "java", version: "21", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.frameworks, [
			{ name: "flyway", version: "10.10.0", basis: "declared" },
			{ name: "spring-boot", version: "3.2.5", basis: "declared" },
			{ name: "spring-data-jpa", version: "3.2.5", basis: "declared" },
			{ name: "spring-web", version: "3.2.5", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.databases, [
			{ engine: "postgresql", orm: "jpa" },
		]);

		const root = component(manifest, ".");
		assert.equal(root.name, "billing-platform");
		assert.equal(root.kind, "workspace-root");
		assert.equal(root.ecosystem, "java");
		assert.equal(root.language, "java");
		assert.deepEqual(root.runtime, {
			name: "java",
			version: "21",
			basis: "declared",
		});
		assert.deepEqual(root.dependencies, {
			runtime: [],
			dev: [],
			internal: [],
		});
		assert.deepEqual(root.frameworks, [
			{ name: "spring-boot", version: "3.2.5", basis: "declared" },
		]);
		assert.deepEqual(root.routes, []);
		assert.equal(root.database, null);
		assert.deepEqual(root.entrypoints, []);

		const app = component(manifest, "app");
		assert.equal(app.name, "billing-api");
		assert.equal(app.kind, "application");
		assert.equal(app.ecosystem, "java");
		assert.equal(app.language, "java");
		assert.deepEqual(app.runtime, {
			name: "java",
			version: "21",
			basis: "declared",
		});
		assert.deepEqual(app.entrypoints, [
			"app/src/main/java/com/example/billing/BillingApplication.java",
		]);
		assert.deepEqual(app.frameworks, [
			{ name: "flyway", version: "10.10.0", basis: "declared" },
			{ name: "spring-boot", version: "3.2.5", basis: "declared" },
			{ name: "spring-data-jpa", version: "3.2.5", basis: "declared" },
			{ name: "spring-web", version: "3.2.5", basis: "declared" },
		]);

		const runtimeDeps = new Map(
			app.dependencies.runtime.map((item) => [item.name, item]),
		);
		assert.deepEqual([...runtimeDeps.keys()].sort(), [
			"org.flywaydb:flyway-core",
			"org.postgresql:postgresql",
			"org.springframework.boot:spring-boot-starter-data-jpa",
			"org.springframework.boot:spring-boot-starter-web",
		]);
		assert.deepEqual(runtimeDeps.get("org.flywaydb:flyway-core"), {
			name: "org.flywaydb:flyway-core",
			specifier: "10.10.0",
			resolved: null,
			scope: "compile",
			managed: true,
			basis: "declared",
		});
		assert.deepEqual(runtimeDeps.get("org.postgresql:postgresql"), {
			name: "org.postgresql:postgresql",
			specifier: "42.7.3",
			resolved: null,
			scope: "compile",
			managed: true,
			basis: "declared",
		});
		assert.equal(
			runtimeDeps.get("org.springframework.boot:spring-boot-starter-web")
				?.managed,
			true,
		);
		assert.equal(
			runtimeDeps.get("org.springframework.boot:spring-boot-starter-web")
				?.specifier,
			null,
		);
		assert.deepEqual(app.dependencies.dev, [
			{
				name: "org.springframework.boot:spring-boot-starter-test",
				specifier: null,
				resolved: null,
				scope: "test",
				managed: true,
				basis: "declared",
			},
		]);
		assert.deepEqual(app.dependencies.internal, [
			{
				name: "com.example:billing-core",
				specifier: "1.2.0",
				basis: "declared",
			},
		]);

		assert.deepEqual(app.config, {
			keys: [
				"app.greeting",
				"app.inventory.size",
				"app.inventory.token",
				"app.tags",
				"server.servlet.context-path",
				"spring.datasource.password",
				"spring.datasource.url",
				"spring.datasource.username",
				"spring.jpa.hibernate.ddl-auto",
			],
			profiles: ["dev"],
			basePath: "/billing",
		});

		assert.deepEqual(
			app.routes.map((route) => [
				route.method,
				route.path,
				route.confidence,
				route.framework,
				route.basis,
			]),
			[
				["GET", "/api/health", "high", "spring", "heuristic"],
				["GET", "/api/orders", "high", "spring", "heuristic"],
				["POST", "/api/orders", "high", "spring", "heuristic"],
				["GET", "/api/orders/:dynamic", "low", "spring", "heuristic"],
				["GET", "/api/orders/legacy", "high", "spring", "heuristic"],
				["POST", "/api/orders/legacy", "high", "spring", "heuristic"],
				["GET", "/api/orders/reports/daily", "low", "spring", "heuristic"],
				["GET", "/api/orders/{id}", "high", "spring", "heuristic"],
			],
		);
		for (const route of app.routes) {
			assert.match(
				route.source,
				/^app\/src\/main\/java\/com\/example\/billing\/web\/(?:OrderController|HealthController)\.java:\d+$/,
			);
		}
		assert.equal(
			app.routes.some((route) => route.path.includes("test-only")),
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
				["APP_API_KEY", true, "heuristic", "medium"],
				["APP_GREETING", false, "heuristic", "medium"],
				["APP_INVENTORY", false, "heuristic", "medium"],
				["BILLING_DB_PASSWORD", true, "heuristic", "medium"],
				["BILLING_FEATURE_FLAG", false, "heuristic", "medium"],
			],
		);
		for (const item of app.env) {
			assert.match(
				item.source,
				/^app\/src\/main\/java\/com\/example\/billing\/service\/GreetingService\.java:\d+$/,
			);
		}

		assert.equal(app.database?.engine, "postgresql");
		assert.equal(app.database?.orm, "jpa");
		assert.equal(app.database?.migrations, "flyway");
		assert.deepEqual(
			app.database?.tables.map((table) => [
				table.name,
				table.source,
				table.basis,
			]),
			[
				[
					"invoices",
					"app/src/main/resources/db/migration/V1__init.sql",
					"heuristic",
				],
				[
					"order_item",
					"app/src/main/java/com/example/billing/domain/OrderItem.java",
					"heuristic",
				],
				[
					"orders",
					"app/src/main/java/com/example/billing/domain/OrderEntity.java",
					"heuristic",
				],
			],
		);
		assert.equal(
			app.database?.tables.some(
				(table) =>
					table.name === "ignored_commented" ||
					table.name === "blocked_by_block_comment",
			),
			false,
		);

		const lib = component(manifest, "lib");
		assert.equal(lib.name, "billing-core");
		assert.equal(lib.kind, "library");
		assert.equal(lib.language, "java");
		assert.deepEqual(lib.runtime, {
			name: "java",
			version: "21",
			basis: "declared",
		});
		assert.deepEqual(lib.frameworks, []);
		assert.deepEqual(lib.dependencies, {
			runtime: [],
			dev: [],
			internal: [],
		});
		assert.equal(lib.database, null);

		assert.deepEqual(manifest.graph.edges, [
			{ from: ".", to: "app", type: "workspace" },
			{ from: ".", to: "lib", type: "workspace" },
			{ from: "app", to: "lib", type: "workspace" },
		]);
	});

	it("scans the Gradle Kotlin DSL Spring fixture with heuristic provenance and no leaked values", async () => {
		const { manifest, raw, stderr } = await scanJson(GRADLE_FIXTURE);
		assert.equal(stderr, "");
		assert.deepEqual(
			manifest.components.map((item) => item.id),
			[".", "app", "shared"],
		);

		for (const sentinel of GRADLE_SENTINELS) {
			assert.equal(
				raw.includes(sentinel),
				false,
				`sentinel leaked into output: ${sentinel}`,
			);
		}
		assert.equal(raw.includes(".env"), false);
		assert.equal(raw.includes("credentials.json"), false);

		assert.equal(manifest.system.id, "inventory-service");
		assert.equal(manifest.system.name, "inventory-service");
		assert.deepEqual(manifest.system.packageManagers, ["gradle"]);
		assert.deepEqual(manifest.system.buildSystems, ["gradle"]);
		assert.deepEqual(manifest.system.runtimes, [
			{ name: "kotlin", version: "2.0.20", basis: "heuristic" },
		]);
		assert.deepEqual(manifest.system.frameworks, [
			{ name: "flyway", version: "10.10.0", basis: "heuristic" },
			{ name: "spring-boot", version: "3.3.1", basis: "heuristic" },
			{ name: "spring-data-jpa", version: "3.3.1", basis: "heuristic" },
			{ name: "spring-web", version: "3.3.1", basis: "heuristic" },
		]);
		assert.deepEqual(manifest.system.databases, [
			{ engine: "postgresql", orm: "jpa" },
		]);

		const root = component(manifest, ".");
		assert.equal(root.name, "inventory-service");
		assert.equal(root.kind, "workspace-root");
		assert.equal(root.ecosystem, "java");
		assert.equal(root.language, "kotlin");
		assert.equal(root.runtime, undefined);
		assert.deepEqual(root.frameworks, []);
		assert.deepEqual(root.entrypoints, []);

		const app = component(manifest, "app");
		assert.equal(app.name, "app");
		assert.equal(app.kind, "application");
		assert.equal(app.ecosystem, "java");
		assert.equal(app.language, "kotlin");
		assert.deepEqual(app.runtime, {
			name: "kotlin",
			version: "2.0.20",
			basis: "heuristic",
		});
		assert.deepEqual(app.entrypoints, [
			"app/src/main/kotlin/com/example/inventory/InventoryApplication.kt",
		]);
		assert.deepEqual(app.frameworks, [
			{ name: "flyway", version: "10.10.0", basis: "heuristic" },
			{ name: "spring-boot", version: "3.3.1", basis: "heuristic" },
			{ name: "spring-data-jpa", version: "3.3.1", basis: "heuristic" },
			{ name: "spring-web", version: "3.3.1", basis: "heuristic" },
		]);

		const runtimeDeps = new Map(
			app.dependencies.runtime.map((item) => [item.name, item]),
		);
		assert.deepEqual(
			runtimeDeps.get("org.springframework.boot:spring-boot-starter-web"),
			{
				name: "org.springframework.boot:spring-boot-starter-web",
				specifier: "3.3.1",
				resolved: null,
				scope: "implementation",
				managed: false,
				basis: "heuristic",
			},
		);
		assert.deepEqual(
			runtimeDeps.get("org.springframework.boot:spring-boot-starter-data-jpa"),
			{
				name: "org.springframework.boot:spring-boot-starter-data-jpa",
				specifier: null,
				resolved: null,
				scope: "implementation",
				managed: true,
				basis: "heuristic",
			},
		);
		assert.deepEqual(runtimeDeps.get("org.postgresql:postgresql"), {
			name: "org.postgresql:postgresql",
			specifier: "42.7.3",
			resolved: null,
			scope: "runtimeOnly",
			managed: false,
			basis: "heuristic",
		});
		assert.deepEqual(runtimeDeps.get("org.flywaydb:flyway-core"), {
			name: "org.flywaydb:flyway-core",
			specifier: "10.10.0",
			resolved: null,
			scope: "implementation",
			managed: false,
			basis: "heuristic",
		});
		assert.equal(
			app.dependencies.runtime.some(
				(item) =>
					item.name === "org.springframework.boot:spring-boot-dependencies",
			),
			false,
		);
		assert.deepEqual(app.dependencies.dev, [
			{
				name: "org.junit.jupiter:junit-jupiter",
				specifier: "5.10.2",
				resolved: null,
				scope: "testImplementation",
				managed: false,
				basis: "heuristic",
			},
		]);
		assert.deepEqual(app.dependencies.internal, [
			{
				name: ":shared",
				specifier: null,
				basis: "heuristic",
			},
		]);

		assert.deepEqual(app.config, {
			keys: [
				"app.inventory.api-key",
				"app.inventory.flag",
				"logging.level.root",
				"logging.sentinel",
				"server.servlet.context-path",
				"spring.datasource.password",
				"spring.datasource.url",
				"spring.jackson.serialization.write-dates-as-timestamps",
			],
			profiles: ["prod"],
			basePath: "/inventory",
		});

		assert.deepEqual(
			app.routes.map((route) => [
				route.method,
				route.path,
				route.confidence,
				route.framework,
				route.basis,
			]),
			[
				["GET", "/api/items", "high", "spring", "heuristic"],
				["POST", "/api/items", "high", "spring", "heuristic"],
				["GET", "/api/items/{id}", "high", "spring", "heuristic"],
			],
		);
		for (const route of app.routes) {
			assert.match(
				route.source,
				/^app\/src\/main\/kotlin\/com\/example\/inventory\/ItemController\.kt:\d+$/,
			);
		}
		assert.equal(
			app.routes.some((route) => route.path.includes("test-only")),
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
				["APP_INVENTORY", false, "heuristic", "medium"],
				["APP_INVENTORY_FLAG", false, "heuristic", "medium"],
				["INVENTORY_API_SECRET", true, "heuristic", "medium"],
				["INVENTORY_MODE", false, "heuristic", "medium"],
			],
		);
		for (const item of app.env) {
			assert.match(
				item.source,
				/^app\/src\/main\/kotlin\/com\/example\/inventory\/EnvUsage\.kt:\d+$/,
			);
		}

		assert.equal(app.database?.engine, "postgresql");
		assert.equal(app.database?.orm, "jpa");
		assert.equal(app.database?.migrations, "flyway");
		assert.deepEqual(
			app.database?.tables.map((table) => [
				table.name,
				table.source,
				table.basis,
			]),
			[
				[
					"inventory_audit",
					"app/src/main/resources/db/migration/V1__init.sql",
					"heuristic",
				],
				[
					"items",
					"app/src/main/kotlin/com/example/inventory/ItemEntity.kt",
					"heuristic",
				],
			],
		);

		const shared = component(manifest, "shared");
		assert.equal(shared.name, "shared");
		assert.equal(shared.kind, "library");
		assert.equal(shared.language, "kotlin");
		assert.deepEqual(shared.runtime, {
			name: "kotlin",
			version: "2.0.20",
			basis: "heuristic",
		});
		assert.deepEqual(shared.frameworks, []);
		assert.deepEqual(shared.dependencies, {
			runtime: [],
			dev: [],
			internal: [],
		});
		assert.equal(shared.database, null);

		assert.deepEqual(manifest.graph.edges, [
			{ from: ".", to: "app", type: "workspace" },
			{ from: ".", to: "shared", type: "workspace" },
			{ from: "app", to: "shared", type: "workspace" },
		]);
	});

	it("is deterministic and drops low-confidence routes in --strict mode", async () => {
		const first = await scanJson(MAVEN_FIXTURE);
		const second = await scanJson(MAVEN_FIXTURE);
		assert.equal(first.raw, second.raw);

		const strict = await scanJson(MAVEN_FIXTURE, ["--strict"]);
		const app = component(strict.manifest, "app");
		assert.deepEqual(
			app.routes.map((route) => [route.method, route.path, route.confidence]),
			[
				["GET", "/api/health", "high"],
				["GET", "/api/orders", "high"],
				["POST", "/api/orders", "high"],
				["GET", "/api/orders/legacy", "high"],
				["POST", "/api/orders/legacy", "high"],
				["GET", "/api/orders/{id}", "high"],
			],
		);
		assert.equal(app.env.length, 5);
		assert.equal(app.config.basePath, "/billing");
	});

	it("gates routes, database, and config sub-extractors via detector flags", async () => {
		const temp = await makeTempDir("repospectra-java-config-");
		try {
			const configPath = path.join(temp, "repospectra.json");
			await writeFile(
				temp,
				"repospectra.json",
				JSON.stringify({
					detectors: { routes: false, database: false, config: false },
				}),
			);
			const { manifest } = await scanJson(MAVEN_FIXTURE, [
				"--config",
				configPath,
			]);
			assert.deepEqual(manifest.system.databases, []);
			const app = component(manifest, "app");
			assert.deepEqual(app.routes, []);
			assert.deepEqual(app.env, []);
			assert.deepEqual(app.config, {
				keys: [],
				profiles: [],
				basePath: null,
			});
			assert.equal(app.database, null);
			assert.equal(app.dependencies.runtime.length, 4);
			assert.deepEqual(app.entrypoints, [
				"app/src/main/java/com/example/billing/BillingApplication.java",
			]);
			const root = component(manifest, ".");
			assert.equal(root.frameworks.length, 1);
		} finally {
			await removeTempDir(temp);
		}
	});
});

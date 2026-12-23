import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { createFileIndex } from "../src/detect/files.ts";
import { auditManifest } from "../src/manifest/audit.ts";
import { buildManifest } from "../src/manifest/builder.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { validateManifest } from "../src/manifest/validate.ts";
import {
	fixturesDir,
	makeTempDir,
	removeTempDir,
	runCli,
	writeFile,
} from "./support.ts";

async function fixtureManifest(): Promise<Manifest> {
	const root = path.join(fixturesDir, "node-pnpm-monorepo");
	const config = await loadConfig({ scanRoot: root });
	const files = await createFileIndex({
		root,
		ignore: config.ignore,
		limits: config.limits,
	});
	return buildManifest({
		root,
		git: null,
		config,
		files,
		components: [],
		edges: [],
		generator: { name: "repospectra", version: "0.1.0" },
	});
}

const SENTINEL = "leak-sentinel-DO-NOT-PUBLISH";

describe("manifest audit", () => {
	it("flags each leak rule family with JSON paths and rule IDs only", async () => {
		const base = await fixtureManifest();
		const cases: Array<[string, string, string]> = [
			[
				"pem-private-key",
				`-----BEGIN PRIVATE KEY-----\n${SENTINEL}\n-----END PRIVATE KEY-----`,
				"pem-private-key",
			],
			["aws-access-key", "AKIAIOSFODNN7EXAMPLE", "aws-access-key"],
			[
				"github-token",
				"ghp_aeaeadbeadbeadbeadbeadbeadbeadbead",
				"github-token",
			],
			["slack-token", `xoxb-${SENTINEL}`, "slack-token"],
			[
				"jwt",
				"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
				"jwt",
			],
			[
				"url-userinfo",
				`https://user:${SENTINEL}@example.com/path`,
				"url-userinfo",
			],
			["sensitive-assignment", `password=${SENTINEL}`, "sensitive-assignment"],
			["home-path", `/home/${SENTINEL}/repo`, "home-path"],
			["windows-home-path", `C:\\Users\\${SENTINEL}\\repo`, "home-path"],
			[
				// Hosts with email-like domains must not double-report as email
				// once the userinfo span is masked.
				"url-userinfo-email-host",
				`https://user:${SENTINEL}@db.example.com/path`,
				"url-userinfo",
			],
			["email", `someone+${SENTINEL}@example.com`, "email"],
		];
		for (const [name, value, rule] of cases) {
			const manifest = structuredClone(base);
			manifest.system.description = value;
			const findings = auditManifest(manifest);
			assert.deepEqual(
				findings,
				[{ path: "system.description", rule }],
				`unexpected findings for ${name}`,
			);
		}
	});

	it("does not flag clean manifests, key names, placeholders, or normal identifiers", async () => {
		const base = await fixtureManifest();
		assert.deepEqual(auditManifest(base), []);

		const manifest = structuredClone(base);
		manifest.system.description = [
			"DB_PASSWORD",
			"spring.datasource.password",
			"password=[REDACTED]",
			"contact <email>",
			"~",
			"see repospectra.json",
			"commit 54dc36c and 863c7c5",
			"3f2504e0-4f89-41d3-9a0c-0305e82c3301",
			"src/index.ts:10",
			"packages/db/src/index.ts",
			"postgresql",
			"pnpm build",
		].join("\n");
		const component = manifest.components[0];
		assert.ok(component);
		component.scripts = { build: "pnpm build", check: "node --test" };
		component.config = {
			keys: ["DB_PASSWORD", "spring.datasource.password"],
			profiles: [],
			basePath: null,
		};
		assert.deepEqual(auditManifest(manifest), []);
	});

	it("sorts findings deterministically by path then rule and caps output", async () => {
		const base = await fixtureManifest();
		const component = base.components[0];
		assert.ok(component);
		const manifest = structuredClone(base);
		manifest.system.description = "AKIAZZZZZZZZZZZZZZZZ";
		const extra = structuredClone(component);
		extra.id = "leaky";
		extra.path = "leaky";
		extra.scripts = {
			a: "password=one",
			b: "AKIAAAAAAAAAAAAAAAAA",
			c: "token: two",
		};
		manifest.components = [extra, component];
		const findings = auditManifest(manifest);
		assert.deepEqual(findings, [
			{ path: "components[0].scripts.a", rule: "sensitive-assignment" },
			{ path: "components[0].scripts.b", rule: "aws-access-key" },
			{ path: "components[0].scripts.c", rule: "sensitive-assignment" },
			{ path: "system.description", rule: "aws-access-key" },
		]);

		const capped = structuredClone(base);
		const root = capped.components[0];
		assert.ok(root);
		const many = [];
		for (let index = 0; index < 250; index += 1) {
			const clone = structuredClone(root);
			const suffix = String(index).padStart(3, "0");
			clone.id = `leaky-${suffix}`;
			clone.path = `leaky-${suffix}`;
			clone.scripts = { leak: `password=value-${suffix}` };
			many.push(clone);
		}
		capped.components = many;
		assert.equal(auditManifest(capped).length, 200);
	});

	it("announces truncation when findings reach the cap", async () => {
		const root = await makeTempDir("repospectra-audit-cap-");
		try {
			const base = await fixtureManifest();
			const component = base.components[0];
			assert.ok(component);
			const capped = structuredClone(base);
			const many = [];
			for (let index = 0; index < 250; index += 1) {
				const clone = structuredClone(component);
				const suffix = String(index).padStart(3, "0");
				clone.id = `leaky-${suffix}`;
				clone.path = `leaky-${suffix}`;
				clone.scripts = { leak: `password=value-${suffix}` };
				many.push(clone);
			}
			capped.components = many;
			const cappedPath = path.join(root, "capped.json");
			await writeFile(
				root,
				"capped.json",
				`${JSON.stringify(capped, null, 2)}\n`,
			);
			const result = await runCli(["validate", cappedPath, "--audit"], {
				cwd: root,
			});
			assert.equal(result.code, 1);
			assert.match(result.stderr, /capped at 200 findings/);
			assert.equal(result.stderr.includes("value-000"), false);
		} finally {
			await removeTempDir(root);
		}
	});

	it("exits 0 for clean manifests and 1 for findings without printing values", async () => {
		const root = await makeTempDir("repospectra-audit-");
		try {
			const base = await fixtureManifest();
			const cleanPath = path.join(root, "clean.json");
			await writeFile(root, "clean.json", `${JSON.stringify(base, null, 2)}\n`);
			const clean = await runCli(["validate", cleanPath, "--audit"], {
				cwd: root,
			});
			assert.equal(clean.code, 0);
			assert.match(clean.stdout, /is a valid manifest/);
			assert.match(clean.stdout, /audit found no suspected leaks/);

			const leaky = structuredClone(base);
			leaky.system.description = `password=${SENTINEL}`;
			const leakyPath = path.join(root, "leaky.json");
			await writeFile(
				root,
				"leaky.json",
				`${JSON.stringify(leaky, null, 2)}\n`,
			);
			const findings = await runCli(["validate", leakyPath, "--audit"], {
				cwd: root,
			});
			assert.equal(findings.code, 1);
			assert.match(
				findings.stderr,
				/system\.description: sensitive-assignment/,
			);
			assert.equal(findings.stdout.includes(SENTINEL), false);
			assert.equal(findings.stderr.includes(SENTINEL), false);

			// Without --audit the manifest still validates normally.
			const plain = await runCli(["validate", leakyPath], { cwd: root });
			assert.equal(plain.code, 0);
			assert.equal(plain.stdout.includes(SENTINEL), false);
		} finally {
			await removeTempDir(root);
		}
	});

	it("keeps invalid input at exit 2 ahead of audit findings", async () => {
		const root = await makeTempDir("repospectra-audit-invalid-");
		try {
			const badJson = path.join(root, "bad.json");
			await writeFile(root, "bad.json", "{ not json");
			const invalidJson = await runCli(["validate", badJson, "--audit"], {
				cwd: root,
			});
			assert.equal(invalidJson.code, 2);

			const base = await fixtureManifest();
			const invalidManifest = structuredClone(base);
			(invalidManifest as unknown as { schemaVersion: number }).schemaVersion =
				99;
			const invalidPath = path.join(root, "invalid.json");
			await writeFile(
				root,
				"invalid.json",
				`${JSON.stringify(invalidManifest, null, 2)}\n`,
			);
			const invalid = await runCli(["validate", invalidPath, "--audit"], {
				cwd: root,
			});
			assert.equal(invalid.code, 2);
			assert.equal(invalid.stderr.includes(SENTINEL), false);

			// A schema-invalid manifest that also carries a leak must still
			// report validation errors (exit 2), not audit findings (exit 1).
			const leakyInvalid = structuredClone(base);
			(leakyInvalid as unknown as { schemaVersion: number }).schemaVersion = 99;
			leakyInvalid.system.description = `password=${SENTINEL}`;
			const leakyInvalidPath = path.join(root, "leaky-invalid.json");
			await writeFile(
				root,
				"leaky-invalid.json",
				`${JSON.stringify(leakyInvalid, null, 2)}\n`,
			);
			const leakyInvalidResult = await runCli(
				["validate", leakyInvalidPath, "--audit"],
				{ cwd: root },
			);
			assert.equal(leakyInvalidResult.code, 2);
			assert.match(leakyInvalidResult.stderr, /invalid manifest/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("rejects --audit on other commands", async () => {
		const root = await makeTempDir("repospectra-audit-flag-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "audit-flag-fixture" }),
			);
			const scan = await runCli(["scan", root, "--audit", "--stdout"], {
				cwd: root,
			});
			assert.equal(scan.code, 1);
			assert.match(scan.stderr, /unknown option "--audit" for scan/);

			const init = await runCli(["init", root, "--audit"], { cwd: root });
			assert.equal(init.code, 1);
			assert.match(init.stderr, /unknown option "--audit" for init/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("is deterministic across repeated audits", async () => {
		const base = await fixtureManifest();
		const manifest = structuredClone(base);
		manifest.system.description = "AKIAZZZZZZZZZZZZZZZZ";
		const first = auditManifest(manifest);
		const second = auditManifest(structuredClone(manifest));
		assert.deepEqual(first, [
			{ path: "system.description", rule: "aws-access-key" },
		]);
		assert.deepEqual(first, second);
		assert.doesNotThrow(() => validateManifest(manifest));
	});
});

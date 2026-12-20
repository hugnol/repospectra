#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const packageJson = JSON.parse(
	fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
);
const expectedVersion = packageJson.version;
const pnpmStore = run("pnpm", ["store", "path"]).stdout.trim();
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "repospectra-smoke-"));

function fail(message) {
	throw new Error(`package smoke failed: ${message}`);
}

function run(command, args, options = {}) {
	const result = spawnSync(command, args, {
		cwd: options.cwd ?? repoRoot,
		encoding: "utf8",
		env: { ...process.env, LC_ALL: "C" },
	});
	if (options.expectStatus === undefined) {
		if (result.status !== 0) {
			fail(
				`${command} ${args.join(" ")} exited ${result.status}\n${result.stderr ?? ""}${result.stdout ?? ""}`,
			);
		}
	} else if (result.status !== options.expectStatus) {
		fail(
			`${command} ${args.join(" ")} exited ${result.status}, expected ${options.expectStatus}\n${result.stderr ?? ""}${result.stdout ?? ""}`,
		);
	}
	return result;
}

function assert(condition, message) {
	if (!condition) {
		fail(message);
	}
}

function inspectTarball(tarball) {
	const entries = execFileSync("tar", ["-tzf", tarball], {
		encoding: "utf8",
	})
		.split("\n")
		.map((entry) => entry.trim())
		.filter(Boolean)
		.sort();
	for (const required of [
		"package/package.json",
		"package/dist/cli.js",
		"package/README.md",
		"package/LICENSE",
		"package/CHANGELOG.md",
	]) {
		assert(entries.includes(required), `tarball is missing ${required}`);
	}
	const unexpected = entries.filter(
		(entry) =>
			!(
				entry === "package/" ||
				entry === "package/package.json" ||
				entry === "package/README.md" ||
				entry === "package/LICENSE" ||
				entry === "package/CHANGELOG.md" ||
				entry === "package/dist/" ||
				entry.startsWith("package/dist/")
			),
	);
	assert(
		unexpected.length === 0,
		`tarball contains unexpected files: ${unexpected.join(", ")}`,
	);
}

function packTarball() {
	const packDir = path.join(tempRoot, "pack");
	fs.mkdirSync(packDir, { recursive: true });
	run("pnpm", ["pack", "--pack-destination", packDir]);
	const tarballs = fs
		.readdirSync(packDir)
		.filter((entry) => entry.endsWith(".tgz"));
	assert(
		tarballs.length === 1,
		`expected one tarball, found ${tarballs.length}`,
	);
	return path.join(packDir, tarballs[0]);
}

function installConsumer(tarball) {
	const consumer = path.join(tempRoot, "consumer");
	fs.mkdirSync(consumer, { recursive: true });
	fs.writeFileSync(
		path.join(consumer, "package.json"),
		`${JSON.stringify({ name: "repospectra-smoke-consumer", version: "0.0.0", private: true }, null, 2)}\n`,
	);
	run(
		"pnpm",
		[
			"add",
			"--offline",
			"--ignore-scripts",
			"--save-exact",
			"--store-dir",
			pnpmStore,
			"--package-import-method=copy",
			tarball,
		],
		{ cwd: consumer },
	);
	return consumer;
}

function runInstalledBinary(consumer) {
	const sample = path.join(consumer, "sample");
	fs.mkdirSync(path.join(sample, "src"), { recursive: true });
	fs.writeFileSync(
		path.join(sample, "package.json"),
		`${JSON.stringify({ name: "smoke-app", version: "0.1.0", main: "src/index.js", scripts: { test: "node --test" } }, null, 2)}\n`,
	);
	fs.writeFileSync(
		path.join(sample, "src", "index.js"),
		"export const ok = true;\n",
	);
	fs.writeFileSync(
		path.join(sample, "README.md"),
		"# Smoke App\n\nInstalled package smoke fixture.\n",
	);
	const bin = path.join(
		consumer,
		"node_modules",
		".bin",
		process.platform === "win32" ? "repospectra.cmd" : "repospectra",
	);
	assert(fs.existsSync(bin), `installed binary missing at ${bin}`);

	const version = run(bin, ["--version"], { cwd: consumer }).stdout.trim();
	assert(version === expectedVersion, `version mismatch: ${version}`);

	const help = run(bin, ["--help"], { cwd: consumer }).stdout;
	assert(
		help.includes("Usage:") && help.includes("scan"),
		"help output invalid",
	);

	const scan = run(bin, ["scan", "sample", "--format", "json", "--stdout"], {
		cwd: consumer,
	}).stdout;
	const manifest = JSON.parse(scan);
	assert(manifest.schemaVersion === 1, "scan manifest schemaVersion mismatch");
	assert(
		manifest.components?.[0]?.name === "smoke-app",
		"scan manifest component mismatch",
	);
	assert(scan.endsWith("\n"), "JSON output lacks trailing newline");

	const manifestPath = path.join(consumer, "manifest.json");
	fs.writeFileSync(manifestPath, scan);
	const validate = run(bin, ["validate", manifestPath], {
		cwd: consumer,
	}).stdout;
	assert(validate.includes("is a valid manifest"), "validate output invalid");

	const strict = JSON.parse(
		run(bin, ["scan", "sample", "--format", "json", "--stdout", "--strict"], {
			cwd: consumer,
		}).stdout,
	);
	assert(strict.schemaVersion === 1, "strict scan failed");

	const markdown = run(
		bin,
		["scan", "sample", "--format", "markdown", "--stdout"],
		{ cwd: consumer },
	).stdout;
	assert(markdown.includes("# smoke-app"), "Markdown output invalid");
	assert(markdown.endsWith("\n"), "Markdown output lacks trailing newline");

	const check = run(bin, ["scan", "sample", "--check"], {
		cwd: consumer,
		expectStatus: 1,
	});
	assert(
		check.stderr.includes("missing output: repospectra.json"),
		"check should report missing outputs",
	);
	for (const generated of ["repospectra.json", "repospectra.md"]) {
		assert(
			!fs.existsSync(path.join(sample, generated)),
			`scan wrote ${generated} into the sample repository`,
		);
	}
}

try {
	const tarball = process.argv[2]
		? path.resolve(process.argv[2])
		: packTarball();
	assert(fs.existsSync(tarball), `tarball not found: ${tarball}`);
	inspectTarball(tarball);
	const consumer = installConsumer(tarball);
	runInstalledBinary(consumer);
	console.log(
		`package smoke passed: ${path.basename(tarball)} v${expectedVersion}`,
	);
} finally {
	fs.rmSync(tempRoot, { recursive: true, force: true });
}

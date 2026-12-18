import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Manifest } from "../src/manifest/schema.ts";
import { validateManifest } from "../src/manifest/validate.ts";
import { makeTempDir, removeTempDir, runCli, writeFile } from "./support.ts";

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

async function writeBaseApp(root: string): Promise<void> {
	await writeFile(
		root,
		"package.json",
		JSON.stringify({
			name: "helm-app",
			main: "src/index.ts",
			dependencies: { express: "^4.21.0" },
		}),
	);
	await writeFile(
		root,
		"src/index.ts",
		`import express from "express";

const app = express();
app.get("/health", (_req, res) => res.json({ ok: true }));
export default app;
`,
	);
}

const CHART = `apiVersion: v2
name: demo-service
description: Demo chart
type: application
version: 0.1.0
appVersion: "1.0.0"
`;

const VALUES = `replicaCount: 2
image:
  repository: ghcr.io/acme/demo-service
  tag: "1.0.0"
env:
  ORDERS_API_TOKEN: helm-values-sentinel-abc
service:
  port: 80
`;

const DEPLOYMENT = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: demo
spec:
  template:
    spec:
      containers:
        - name: demo
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          env:
            - name: SPRING_PROFILES_ACTIVE
              value: "{{ .Values.env.MODE }}"
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: demo-db
                  key: url
            - name: ORDERS_API_TOKEN
              value: "helm-template-sentinel-def"
          ports:
            - name: http
              containerPort: 8080
`;

describe("Helm chart enrichment", () => {
	it("adds helm tooling, values config keys, and declared template env names without leaking values", async () => {
		const root = await makeTempDir("repospectra-helm-");
		try {
			await writeBaseApp(root);
			await writeFile(root, "charts/demo/Chart.yaml", CHART);
			await writeFile(root, "charts/demo/values.yaml", VALUES);
			await writeFile(
				root,
				"charts/demo/templates/deployment.yaml",
				DEPLOYMENT,
			);
			await writeFile(
				root,
				"charts/demo/templates/service.yaml",
				`apiVersion: v1
kind: Service
metadata:
  name: {{ include "demo.fullname" . }}
spec:
  ports:
    - name: http
      port: {{ .Values.service.port }}
`,
			);

			const first = await scanJson(root);
			assert.equal(first.stderr, "");
			const second = await scanJson(root);
			assert.equal(first.raw, second.raw);
			const { manifest, raw } = first;

			assert.deepEqual(manifest.system.buildSystems, ["helm"]);
			assert.deepEqual(manifest.system.frameworks, [
				{ name: "express", version: "^4.21.0", basis: "declared" },
				{ name: "helm", version: null, basis: "declared" },
			]);
			const component = manifest.components[0];
			assert.ok(component);
			assert.deepEqual(component.frameworks, [
				{ name: "express", version: "^4.21.0", basis: "declared" },
				{ name: "helm", version: null, basis: "declared" },
			]);
			assert.deepEqual(component.config.keys, [
				"env.ORDERS_API_TOKEN",
				"image.repository",
				"image.tag",
				"replicaCount",
				"service.port",
			]);
			assert.deepEqual(
				component.env.map((item) => [
					item.name,
					item.source,
					item.sensitive,
					item.basis,
				]),
				[
					[
						"DATABASE_URL",
						"charts/demo/templates/deployment.yaml",
						true,
						"declared",
					],
					[
						"ORDERS_API_TOKEN",
						"charts/demo/templates/deployment.yaml",
						true,
						"declared",
					],
					[
						"SPRING_PROFILES_ACTIVE",
						"charts/demo/templates/deployment.yaml",
						false,
						"declared",
					],
				],
			);
			assert.equal(raw.includes("helm-values-sentinel-abc"), false);
			assert.equal(raw.includes("helm-template-sentinel-def"), false);
			assert.equal(raw.includes("ghcr.io/acme/demo-service"), false);
			assert.equal(raw.includes("helm-template-sentinel-def"), false);
			assert.equal(component.routes.length, 1);
			assert.equal(component.routes[0]?.path, "/health");
			assert.deepEqual(validateManifest(manifest), manifest);
		} finally {
			await removeTempDir(root);
		}
	});

	it("warns and skips malformed chart YAML while keeping valid detection", async () => {
		const root = await makeTempDir("repospectra-helm-bad-");
		try {
			await writeBaseApp(root);
			await writeFile(root, "chart/Chart.yaml", CHART);
			await writeFile(root, "chart/values.yaml", "image: [\n");
			await writeFile(
				root,
				"chart/templates/deployment.yaml",
				`apiVersion: apps/v1
kind: Deployment
spec:
  template:
    spec:
      containers:
        - name: demo
          env:
            - name: API_TOKEN
              value: "value-sentinel"
`,
			);
			const { manifest, raw, stderr } = await scanJson(root);
			assert.match(
				stderr,
				/skipping malformed chart\/values\.yaml: invalid YAML/,
			);
			const component = manifest.components[0];
			assert.ok(component);
			assert.equal(
				component.frameworks.some((item) => item.name === "helm"),
				true,
			);
			assert.deepEqual(component.config.keys, []);
			assert.deepEqual(
				component.env.map((item) => [item.name, item.basis]),
				[["API_TOKEN", "declared"]],
			);
			assert.equal(raw.includes("value-sentinel"), false);
		} finally {
			await removeTempDir(root);
		}
	});

	it("skips malformed Chart.yaml and respects the config detector flag", async () => {
		const badChart = await makeTempDir("repospectra-helm-badchart-");
		try {
			await writeBaseApp(badChart);
			await writeFile(badChart, "chart/Chart.yaml", "apiVersion: [\n");
			const { manifest, stderr } = await scanJson(badChart);
			assert.match(
				stderr,
				/skipping malformed chart\/Chart\.yaml: invalid YAML/,
			);
			assert.deepEqual(manifest.system.buildSystems, []);
			assert.equal(
				manifest.components[0]?.frameworks.some((item) => item.name === "helm"),
				false,
			);
		} finally {
			await removeTempDir(badChart);
		}

		const disabled = await makeTempDir("repospectra-helm-disabled-");
		try {
			await writeBaseApp(disabled);
			await writeFile(disabled, "charts/demo/Chart.yaml", CHART);
			await writeFile(disabled, "charts/demo/values.yaml", VALUES);
			await writeFile(
				disabled,
				"charts/demo/templates/deployment.yaml",
				DEPLOYMENT,
			);
			await writeFile(
				disabled,
				"repospectra.config.json",
				JSON.stringify({ detectors: { config: false } }),
			);
			const { manifest } = await scanJson(disabled);
			assert.deepEqual(manifest.system.buildSystems, []);
			assert.equal(
				manifest.components[0]?.frameworks.some((item) => item.name === "helm"),
				false,
			);
			assert.deepEqual(manifest.components[0]?.config.keys, []);
			assert.deepEqual(manifest.components[0]?.env, []);
		} finally {
			await removeTempDir(disabled);
		}
	});
});

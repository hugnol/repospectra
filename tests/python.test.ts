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

const PYTHON_FIXTURE = path.join(fixturesDir, "python-uv");

const PYTHON_SENTINELS = [
	"python-root-sentinel-11111",
	"python-denied-sentinel-22222",
	"python-declared-sentinel-33333",
	"python-credentials-sentinel-44444",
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

describe("Phase 4b Python detector", () => {
	it("scans the uv workspace fixture with provenance and no leaked values", async () => {
		const { manifest, raw, stderr } = await scanJson(PYTHON_FIXTURE);
		assert.equal(stderr, "");
		assert.deepEqual(
			manifest.components.map((item) => item.id),
			[".", "packages/api", "packages/core"],
		);
		for (const sentinel of PYTHON_SENTINELS) {
			assert.equal(raw.includes(sentinel), false, sentinel);
		}
		assert.equal(raw.includes('"source":".env"'), false);
		assert.equal(raw.includes("credentials.json"), false);
		assert.equal(raw.includes("test-only"), false);
		assert.equal(raw.includes("venv-only"), false);
		assert.equal(raw.includes("TEST_ONLY_PY_SECRET"), false);
		assert.equal(raw.includes("VENV_ONLY_SECRET"), false);

		assert.equal(manifest.system.id, "inventory-suite");
		assert.deepEqual(manifest.system.packageManagers, ["uv"]);
		assert.deepEqual(manifest.system.runtimes, [
			{ name: "python", version: "3.12", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.frameworks, [
			{ name: "fastapi", version: ">=0.115.0", basis: "declared" },
			{ name: "pydantic", version: ">=2.9.0", basis: "declared" },
			{ name: "pytest", version: ">=8.0", basis: "declared" },
			{ name: "ruff", version: ">=0.6.0", basis: "declared" },
			{ name: "uvicorn", version: ">=0.30.0", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.databases, [
			{ engine: "sqlite", orm: "sqlalchemy" },
		]);

		const root = component(manifest, ".");
		assert.equal(root.name, "inventory-suite");
		assert.equal(root.kind, "workspace-root");
		assert.equal(root.ecosystem, "python");
		assert.equal(root.language, "python");
		assert.deepEqual(root.runtime, {
			name: "python",
			version: "3.12",
			basis: "declared",
		});
		assert.deepEqual(root.dependencies, {
			runtime: [
				{ name: "fastapi", specifier: ">=0.115.0", basis: "declared" },
				{ name: "uvicorn", specifier: ">=0.30.0", basis: "declared" },
			],
			dev: [
				{ name: "pytest", specifier: ">=8.0", basis: "declared" },
				{ name: "ruff", specifier: ">=0.6.0", basis: "declared" },
			],
			internal: [],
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
		assert.equal(root.database, null);

		const api = component(manifest, "packages/api");
		assert.equal(api.name, "inventory-api");
		assert.equal(api.kind, "application");
		assert.deepEqual(api.entrypoints, [
			"packages/api/src/inventory_api/main.py",
		]);
		assert.deepEqual(api.frameworks, [
			{ name: "fastapi", version: ">=0.115.0", basis: "declared" },
			{ name: "uvicorn", version: ">=0.30.0", basis: "declared" },
		]);
		assert.deepEqual(
			api.dependencies.runtime.map((item) => [
				item.name,
				item.specifier,
				item.basis,
			]),
			[
				["aiosqlite", ">=0.20.0", "declared"],
				["alembic", ">=1.13.0", "declared"],
				["fastapi", ">=0.115.0", "declared"],
				["sqlalchemy", ">=2.0.35", "declared"],
				["uvicorn", ">=0.30.0", "declared"],
			],
		);
		assert.deepEqual(api.dependencies.internal, [
			{ name: "inventory-core", specifier: null, basis: "declared" },
		]);
		assert.deepEqual(
			api.routes.map((item) => [
				item.method,
				item.path,
				item.framework,
				item.confidence,
				item.basis,
			]),
			[
				["GET", "/api/:dynamic", "fastapi", "low", "heuristic"],
				["GET", "/api/items", "fastapi", "medium", "heuristic"],
				["POST", "/api/items", "fastapi", "medium", "heuristic"],
				["GET", "/api/items/{item_id}", "fastapi", "medium", "heuristic"],
				["GET", "/health", "fastapi", "medium", "heuristic"],
			],
		);
		assert.equal(
			api.routes.some(
				(route) =>
					route.path.includes("commented-out") ||
					route.path.includes("test-only") ||
					route.path.includes("venv-only"),
			),
			false,
		);
		assert.match(
			api.routes[0]?.source ?? "",
			/^packages\/api\/src\/inventory_api\/main\.py:\d+$/,
		);
		assert.deepEqual(
			api.env.map((item) => [
				item.name,
				item.source,
				item.sensitive,
				item.basis,
				item.confidence ?? null,
			]),
			[
				[
					"API_TOKEN",
					"packages/api/src/inventory_api/main.py:45",
					true,
					"heuristic",
					"medium",
				],
				[
					"APP_MODE",
					"packages/api/src/inventory_api/main.py:46",
					false,
					"heuristic",
					"medium",
				],
				[
					"DATABASE_URL",
					"packages/api/src/inventory_api/main.py:44",
					true,
					"heuristic",
					"medium",
				],
				[
					"DECLARED_REGION",
					"packages/api/.env.example",
					false,
					"declared",
					null,
				],
				[
					"PORT",
					"packages/api/src/inventory_api/main.py:43",
					false,
					"heuristic",
					"medium",
				],
				["SERVICE_NAME", "packages/api/.env.example", false, "declared", null],
			],
		);
		assert.equal(api.database?.engine, "sqlite");
		assert.equal(api.database?.orm, "sqlalchemy");
		assert.equal(api.database?.migrations, "alembic");
		assert.deepEqual(
			api.database?.tables.map((table) => [
				table.name,
				table.source,
				table.basis,
			]),
			[
				[
					"audit_logs",
					"packages/api/migrations/versions/0001_init.sql",
					"heuristic",
				],
				["items", "packages/api/src/inventory_api/models.py:17", "heuristic"],
				[
					"users",
					"packages/api/migrations/versions/0001_init.sql",
					"heuristic",
				],
			],
		);
		assert.equal(
			api.database?.tables.some((table) => table.name === "commented_table"),
			false,
		);

		const core = component(manifest, "packages/core");
		assert.equal(core.name, "inventory-core");
		assert.equal(core.kind, "library");
		assert.deepEqual(core.dependencies.runtime, [
			{ name: "pydantic", specifier: ">=2.9.0", basis: "declared" },
		]);
		assert.deepEqual(core.frameworks, [
			{ name: "pydantic", version: ">=2.9.0", basis: "declared" },
		]);
		assert.equal(core.database, null);

		assert.deepEqual(manifest.graph.edges, [
			{ from: ".", to: "packages/api", type: "workspace" },
			{ from: ".", to: "packages/core", type: "workspace" },
			{ from: "packages/api", to: "packages/core", type: "workspace" },
		]);
	});

	it("is deterministic and --strict drops low-confidence routes", async () => {
		const first = await scanJson(PYTHON_FIXTURE);
		const second = await scanJson(PYTHON_FIXTURE);
		assert.equal(first.raw, second.raw);
		const strict = await scanJson(PYTHON_FIXTURE, ["--strict"]);
		assert.deepEqual(
			component(strict.manifest, "packages/api").routes.map(
				(route) => route.path,
			),
			["/api/items", "/api/items", "/api/items/{item_id}", "/health"],
		);
	});

	it("fails on a malformed root pyproject.toml but warns on a malformed member", async () => {
		const rootBad = await makeTempDir("repospectra-py-bad-root-");
		try {
			await writeFile(rootBad, "pyproject.toml", "[project\nname='bad'");
			const result = await runCli([
				"scan",
				rootBad,
				"--format",
				"json",
				"--stdout",
			]);
			assert.notEqual(result.code, 0);
			assert.match(result.stderr, /malformed pyproject\.toml/);
		} finally {
			await removeTempDir(rootBad);
		}

		const memberBad = await makeTempDir("repospectra-py-bad-member-");
		try {
			await writeFile(
				memberBad,
				"pyproject.toml",
				`[project]
name = "root-app"
version = "0.1.0"

[tool.uv.workspace]
members = ["packages/*"]
`,
			);
			await writeFile(memberBad, "app.py", "print('root')\n");
			await writeFile(
				memberBad,
				"packages/good/pyproject.toml",
				`[project]
name = "good"
version = "0.1.0"
dependencies = ["fastapi>=0.115.0"]
`,
			);
			await writeFile(
				memberBad,
				"packages/good/main.py",
				"from fastapi import FastAPI\napp = FastAPI()\n",
			);
			await writeFile(
				memberBad,
				"packages/broken/pyproject.toml",
				"[project\nname=",
			);
			const { manifest, stderr } = await scanJson(memberBad);
			assert.match(
				stderr,
				/skipping malformed packages\/broken\/pyproject\.toml/,
			);
			assert.deepEqual(
				manifest.components.map((item) => item.id),
				[".", "packages/good"],
			);
			assert.deepEqual(
				component(manifest, "packages/good").dependencies.runtime,
				[{ name: "fastapi", specifier: ">=0.115.0", basis: "declared" }],
			);
		} finally {
			await removeTempDir(memberBad);
		}
	});

	it("extracts Flask routes, blueprints, requirements, and Poetry path deps", async () => {
		const flaskRoot = await makeTempDir("repospectra-py-flask-");
		try {
			await writeFile(
				flaskRoot,
				"pyproject.toml",
				`[project]
name = "flask-demo"
version = "0.1.0"
dependencies = ["flask>=3.0", "psycopg[binary]>=3.2"]
`,
			);
			await writeFile(
				flaskRoot,
				"requirements.txt",
				`# runtime requirements
flask>=3.0
requests==2.32.3  # pinned
-r other.txt
`,
			);
			await writeFile(flaskRoot, "requirements-dev.txt", "pytest>=8.0\n");
			await writeFile(
				flaskRoot,
				"app.py",
				`"""Docstring decoy.
@app.get("/docstring-only")
"""

from flask import Blueprint, Flask

app = Flask(__name__)
bp = Blueprint("api", __name__, url_prefix="/api")

CONST_PATH = "/dynamic"


@app.route("/health")
def health():
    return "ok"


@bp.route("/items", methods=["GET", "POST"])
def items():
    return "items"


@bp.route(CONST_PATH)
def dynamic():
    return "dynamic"


@bp.get("/ping")
def ping():
    return "pong"


# @app.get("/commented-out")
# def commented_out():
#     pass
`,
			);
			const { manifest, stderr } = await scanJson(flaskRoot);
			assert.equal(stderr, "");
			const app = component(manifest, ".");
			assert.equal(app.kind, "application");
			assert.deepEqual(app.entrypoints, ["app.py"]);
			assert.deepEqual(
				app.routes.map((item) => [
					item.method,
					item.path,
					item.framework,
					item.confidence,
				]),
				[
					["GET", "/api/:dynamic", "flask", "low"],
					["GET", "/api/items", "flask", "medium"],
					["POST", "/api/items", "flask", "medium"],
					["GET", "/api/ping", "flask", "medium"],
					["GET", "/health", "flask", "medium"],
				],
			);
			assert.equal(
				app.routes.some(
					(route) =>
						route.path.includes("docstring-only") ||
						route.path.includes("commented-out"),
				),
				false,
			);
			assert.deepEqual(
				app.dependencies.runtime.map((item) => [item.name, item.specifier]),
				[
					["flask", ">=3.0"],
					["psycopg", ">=3.2"],
					["requests", "==2.32.3"],
				],
			);
			assert.deepEqual(
				app.dependencies.dev.map((item) => [item.name, item.specifier]),
				[["pytest", ">=8.0"]],
			);
			assert.equal(app.database?.engine, "postgresql");
			assert.equal(app.database?.orm, null);
			assert.equal(app.database?.migrations, null);
			assert.deepEqual(app.database?.tables, []);
		} finally {
			await removeTempDir(flaskRoot);
		}

		const poetryRoot = await makeTempDir("repospectra-py-poetry-");
		try {
			await writeFile(
				poetryRoot,
				"core/pyproject.toml",
				`[project]
name = "local-core"
version = "0.1.0"
`,
			);
			await writeFile(
				poetryRoot,
				"core/src/local_core.py",
				"def ok():\n    return True\n",
			);
			await writeFile(
				poetryRoot,
				"service/pyproject.toml",
				`[tool.poetry]
name = "poetry-demo"
version = "0.1.0"
description = "demo"

[tool.poetry.dependencies]
python = "^3.11"
fastapi = "^0.115"
local-core = { path = "../core" }

[tool.poetry.group.dev.dependencies]
pytest = "^8.0"
`,
			);
			await writeFile(
				poetryRoot,
				"service/app.py",
				"def main():\n    return 'ok'\n",
			);
			const { manifest, stderr } = await scanJson(poetryRoot);
			assert.equal(stderr, "");
			assert.deepEqual(
				manifest.components.map((item) => item.id),
				[".", "core", "service"],
			);
			assert.deepEqual(manifest.system.packageManagers, ["poetry"]);
			const service = component(manifest, "service");
			assert.deepEqual(service.dependencies.runtime, [
				{ name: "fastapi", specifier: "^0.115", basis: "declared" },
			]);
			assert.deepEqual(service.dependencies.dev, [
				{ name: "pytest", specifier: "^8.0", basis: "declared" },
			]);
			assert.deepEqual(service.dependencies.internal, [
				{ name: "local-core", specifier: null, basis: "declared" },
			]);
			assert.deepEqual(manifest.graph.edges, [
				{ from: "service", to: "core", type: "workspace" },
			]);
			assert.deepEqual(service.frameworks, [
				{ name: "fastapi", version: "^0.115", basis: "declared" },
				{ name: "pytest", version: "^8.0", basis: "declared" },
			]);
		} finally {
			await removeTempDir(poetryRoot);
		}
	});

	it("respects detector flags for routes, database, and env extraction", async () => {
		const root = await makeTempDir("repospectra-py-flags-");
		try {
			await writeFile(
				root,
				"pyproject.toml",
				`[project]
name = "flag-demo"
version = "0.1.0"
dependencies = ["fastapi>=0.115.0"]
`,
			);
			await writeFile(
				root,
				"main.py",
				`import os
from fastapi import FastAPI

app = FastAPI()


@app.get("/health")
def health():
    return os.getenv("PORT")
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

	it("composes FastAPI include_router prefixes across modules", async () => {
		const root = await makeTempDir("repospectra-py-include-");
		try {
			await writeFile(
				root,
				"pyproject.toml",
				`[project]
name = "gateway"
version = "0.1.0"
dependencies = ["fastapi>=0.115.0"]
`,
			);
			await writeFile(root, "src/gateway/__init__.py", "");
			await writeFile(root, "src/gateway/routers/__init__.py", "");
			await writeFile(
				root,
				"src/gateway/routers/users.py",
				`from fastapi import APIRouter

router = APIRouter(prefix="/users")


@router.get("")
async def list_users():
    return []


@router.get("/{user_id}")
async def get_user(user_id: int):
    return {"id": user_id}
`,
			);
			await writeFile(
				root,
				"src/gateway/routers/admin.py",
				`from fastapi import APIRouter

router = APIRouter()


@router.get("/metrics")
async def metrics():
    return {}
`,
			);
			await writeFile(
				root,
				"src/gateway/main.py",
				`from fastapi import FastAPI
from gateway.routers import users
from gateway.routers.admin import router as admin_router

app = FastAPI()
app.include_router(users.router, prefix="/api/v2")
app.include_router(admin_router, prefix="/internal")


@app.get("/health")
async def health():
    return {"ok": True}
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
					["GET", "/api/v2/users", "fastapi", "medium"],
					["GET", "/api/v2/users/{user_id}", "fastapi", "medium"],
					["GET", "/health", "fastapi", "medium"],
					["GET", "/internal/metrics", "fastapi", "medium"],
				],
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("skips documentation examples and tests for routes, entrypoints, and env", async () => {
		const root = await makeTempDir("repospectra-python-noise-");
		try {
			await writeFile(
				root,
				"pyproject.toml",
				`[project]
name = "example-service"
version = "0.1.0"
requires-python = ">=3.11"
dependencies = ["fastapi>=0.115"]
`,
			);
			const app = (routePath: string, envName: string) =>
				`import os
from fastapi import FastAPI

app = FastAPI()


@app.get("${routePath}")
async def handler():
    return {"value": os.getenv("${envName}")}
`;
			await writeFile(root, "package/main.py", app("/api/real", "REAL_ENV"));
			await writeFile(
				root,
				"docs_src/app_testing/main.py",
				app("/docs-route", "DOCS_SECRET"),
			);
			await writeFile(
				root,
				"examples/demo/main.py",
				app("/example-route", "EXAMPLE_SECRET"),
			);
			await writeFile(
				root,
				"tests/test_app.py",
				app("/test-route", "TEST_SECRET"),
			);
			await writeFile(root, "docs/requirements.txt", "sphinx==7.0.0\n");
			await writeFile(root, "tests/requirements.txt", "pytest==8.0.0\n");
			await writeFile(root, "cmd/s3tests/requirements.txt", "boto3==1.0.0\n");

			const { manifest, stderr } = await scanJson(root);
			assert.equal(stderr, "");
			const rootComponent = component(manifest, ".");
			assert.equal(rootComponent.kind, "application");
			assert.deepEqual(rootComponent.entrypoints, ["package/main.py"]);
			assert.deepEqual(
				rootComponent.dependencies.runtime.map((item) => item.name),
				["fastapi"],
			);
			assert.deepEqual(
				rootComponent.routes.map((item) => item.path),
				["/api/real"],
			);
			assert.deepEqual(
				rootComponent.env.map((item) => item.name),
				["REAL_ENV"],
			);
			assert.deepEqual(
				rootComponent.frameworks.map((item) => item.name),
				["fastapi"],
			);
		} finally {
			await removeTempDir(root);
		}
	});
});

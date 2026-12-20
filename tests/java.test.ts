import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzeSource } from "../src/detect/ecosystems/java/source.ts";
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

function component(manifest: Manifest, id: string) {
	const found = manifest.components.find((item) => item.id === id);
	assert.ok(found, `missing component ${id}`);
	return found;
}

describe("Java detector", () => {
	it("associates nested class annotations without regex backtracking", {
		timeout: 2000,
	}, () => {
		const analysis = analyzeSource(`@Deprecated
class Outer {
  @Override
  public final Object precomputed() {
    return this;
  }

  /** {@link FastMatcher} which overrides {@code toString()} with a custom name. */
  @GwtIncompatible
  private static class Inner {}
}`);

		const inner = analysis.classes.find((item) => item.name === "Inner");
		assert.ok(inner);
		assert.deepEqual(
			inner.annotations.map((item) => item.simpleName),
			["GwtIncompatible"],
		);
		const outer = analysis.classes.find((item) => item.name === "Outer");
		assert.ok(outer);
		assert.deepEqual(
			outer.annotations.map((item) => item.simpleName),
			["Deprecated"],
		);
	});

	it("warns and skips malformed Maven POMs while keeping valid modules", async () => {
		const temp = await makeTempDir("repospectra-java-malformed-");
		try {
			await writeFile(
				temp,
				"pom.xml",
				"<project><modelVersion>4.0.0</modelVersion>",
			);
			await writeFile(
				temp,
				"app/pom.xml",
				`<?xml version="1.0"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.demo</groupId>
  <artifactId>demo-app</artifactId>
  <version>0.1.0</version>
  <properties>
    <java.version>17</java.version>
  </properties>
  <dependencies>
    <dependency>
      <groupId>com.h2database</groupId>
      <artifactId>h2</artifactId>
      <version>2.2.224</version>
    </dependency>
  </dependencies>
</project>`,
			);
			await writeFile(
				temp,
				"app/src/main/java/demo/App.java",
				`package demo;
import org.springframework.boot.autoconfigure.SpringBootApplication;
@SpringBootApplication
public class App {
    public static void main(String[] args) {}
}`,
			);
			await writeFile(
				temp,
				"lib/pom.xml",
				`<?xml version="1.0"?>
<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.demo</groupId>
  <artifactId>demo-lib</artifactId>
  <version>0.1.0</version>
</project>`,
			);

			const { manifest, stderr } = await scanJson(temp);
			assert.match(stderr, /skipping malformed pom\.xml: invalid XML/);
			assert.deepEqual(
				manifest.components.map((item) => item.id),
				[".", "app", "lib"],
			);
			assert.equal(component(manifest, ".").kind, "workspace-root");
			const app = component(manifest, "app");
			assert.equal(app.kind, "application");
			assert.deepEqual(app.runtime, {
				name: "java",
				version: "17",
				basis: "declared",
			});
			assert.deepEqual(app.dependencies.runtime, [
				{
					name: "com.h2database:h2",
					specifier: "2.2.224",
					resolved: null,
					scope: "compile",
					managed: false,
					basis: "declared",
				},
			]);
			assert.equal(app.database?.engine, "h2");
			assert.equal(component(manifest, "lib").name, "demo-lib");
			assert.deepEqual(manifest.system.packageManagers, ["maven"]);
		} finally {
			await removeTempDir(temp);
		}
	});

	it("interpolates Maven properties, applies default profiles, and warns on non-default profiles", async () => {
		const temp = await makeTempDir("repospectra-java-profiles-");
		try {
			await writeFile(
				temp,
				"pom.xml",
				`<?xml version="1.0"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.acme</groupId>
  <artifactId>parent</artifactId>
  <version>4.5.6</version>
  <packaging>pom</packaging>
  <properties>
    <managed.version>2.3.4</managed.version>
    <java.version>17</java.version>
  </properties>
  <modules>
    <module>service</module>
  </modules>
  <dependencyManagement>
    <dependencies>
      <dependency>
        <groupId>org.example</groupId>
        <artifactId>managed-lib</artifactId>
        <version>\${managed.version}</version>
      </dependency>
    </dependencies>
  </dependencyManagement>
  <profiles>
    <profile>
      <id>active-default</id>
      <activation>
        <activeByDefault>true</activeByDefault>
      </activation>
      <properties>
        <java.version>21</java.version>
      </properties>
    </profile>
    <profile>
      <id>prod</id>
      <properties>
        <managed.version>9.9.9</managed.version>
      </properties>
    </profile>
  </profiles>
</project>`,
			);
			await writeFile(
				temp,
				"service/pom.xml",
				`<?xml version="1.0"?>
<project>
  <modelVersion>4.0.0</modelVersion>
  <parent>
    <groupId>com.acme</groupId>
    <artifactId>parent</artifactId>
    <version>4.5.6</version>
  </parent>
  <artifactId>service</artifactId>
  <dependencies>
    <dependency>
      <groupId>org.example</groupId>
      <artifactId>managed-lib</artifactId>
    </dependency>
    <dependency>
      <groupId>com.acme</groupId>
      <artifactId>project-version-lib</artifactId>
      <version>\${project.version}</version>
    </dependency>
  </dependencies>
  <build>
    <plugins>
      <plugin>
        <groupId>org.apache.maven.plugins</groupId>
        <artifactId>maven-compiler-plugin</artifactId>
        <configuration>
          <release>\${java.version}</release>
        </configuration>
      </plugin>
    </plugins>
  </build>
</project>`,
			);

			const { manifest, stderr } = await scanJson(temp);
			assert.match(
				stderr,
				/ignoring non-default Maven profile "prod" in pom\.xml/,
			);
			const service = component(manifest, "service");
			assert.deepEqual(service.runtime, {
				name: "java",
				version: "21",
				basis: "declared",
			});
			const byName = new Map(
				service.dependencies.runtime.map((item) => [item.name, item]),
			);
			assert.equal(byName.get("org.example:managed-lib")?.specifier, "2.3.4");
			assert.equal(byName.get("org.example:managed-lib")?.managed, true);
			assert.equal(
				byName.get("com.acme:project-version-lib")?.specifier,
				"4.5.6",
			);
			assert.equal(byName.get("com.acme:project-version-lib")?.managed, false);
			assert.deepEqual(manifest.graph.edges, [
				{ from: ".", to: "service", type: "workspace" },
			]);
		} finally {
			await removeTempDir(temp);
		}
	});

	it("parses Groovy Gradle settings, custom projectDir, plugins, platforms, and project dependencies", async () => {
		const temp = await makeTempDir("repospectra-java-groovy-");
		try {
			await writeFile(
				temp,
				"settings.gradle",
				`rootProject.name = 'groovy-app'
include ':api', ':core'
project(':core').projectDir = file('modules/core')
`,
			);
			await writeFile(
				temp,
				"build.gradle",
				`plugins {
    id 'org.springframework.boot' version '3.2.0' apply false
    id 'java'
}
`,
			);
			await writeFile(
				temp,
				"api/build.gradle",
				`plugins {
    id 'org.springframework.boot' version '3.2.0'
    id 'io.spring.dependency-management' version '1.1.4'
}
sourceCompatibility = '17'
dependencies {
    implementation platform('org.springframework.boot:spring-boot-dependencies:3.2.0')
    implementation 'org.springframework.boot:spring-boot-starter-web'
    implementation project(':core')
    testImplementation 'org.junit.jupiter:junit-jupiter:5.10.0'
}
`,
			);
			await writeFile(
				temp,
				"modules/core/build.gradle",
				`plugins {
    id 'java-library'
}
dependencies {
    implementation 'com.example:explicit-lib:1.0.0'
}
`,
			);

			const { manifest, stderr } = await scanJson(temp);
			assert.equal(stderr, "");
			assert.deepEqual(
				manifest.components.map((item) => item.id),
				[".", "api", "modules/core"],
			);
			const root = component(manifest, ".");
			assert.equal(root.name, "groovy-app");
			assert.equal(root.kind, "workspace-root");
			assert.deepEqual(root.frameworks, []);

			const api = component(manifest, "api");
			assert.equal(api.kind, "application");
			assert.equal(api.language, "java");
			assert.deepEqual(api.runtime, {
				name: "java",
				version: "17",
				basis: "heuristic",
			});
			assert.deepEqual(api.frameworks, [
				{ name: "spring-boot", version: "3.2.0", basis: "heuristic" },
				{ name: "spring-web", version: "3.2.0", basis: "heuristic" },
			]);
			const runtimeByName = new Map(
				api.dependencies.runtime.map((item) => [item.name, item]),
			);
			assert.equal(
				runtimeByName.get("org.springframework.boot:spring-boot-starter-web")
					?.managed,
				true,
			);
			assert.equal(
				runtimeByName.get("org.springframework.boot:spring-boot-starter-web")
					?.specifier,
				null,
			);
			assert.equal(
				runtimeByName.has("org.springframework.boot:spring-boot-dependencies"),
				false,
			);
			assert.deepEqual(api.dependencies.dev, [
				{
					name: "org.junit.jupiter:junit-jupiter",
					specifier: "5.10.0",
					resolved: null,
					scope: "testImplementation",
					managed: false,
					basis: "heuristic",
				},
			]);
			assert.deepEqual(api.dependencies.internal, [
				{ name: ":core", specifier: null, basis: "heuristic" },
			]);

			const core = component(manifest, "modules/core");
			assert.equal(core.name, "core");
			assert.equal(core.kind, "library");
			assert.deepEqual(core.dependencies.runtime, [
				{
					name: "com.example:explicit-lib",
					specifier: "1.0.0",
					resolved: null,
					scope: "implementation",
					managed: false,
					basis: "heuristic",
				},
			]);
			assert.deepEqual(manifest.graph.edges, [
				{ from: ".", to: "api", type: "workspace" },
				{ from: ".", to: "modules/core", type: "workspace" },
				{ from: "api", to: "modules/core", type: "workspace" },
			]);
		} finally {
			await removeTempDir(temp);
		}
	});

	it("warns and continues on a malformed Gradle version catalog", async () => {
		const temp = await makeTempDir("repospectra-java-catalog-");
		try {
			await writeFile(
				temp,
				"settings.gradle.kts",
				`rootProject.name = "broken-catalog"
include(":app")
`,
			);
			await writeFile(
				temp,
				"gradle/libs.versions.toml",
				'[versions\nbroken = "1.0"\n',
			);
			await writeFile(
				temp,
				"app/build.gradle.kts",
				`plugins {
    alias(libs.plugins.spring.boot)
}
dependencies {
    implementation(libs.spring.boot.starter.web)
    implementation("com.example:plain")
}
`,
			);

			const { manifest, stderr } = await scanJson(temp);
			assert.match(
				stderr,
				/skipping malformed gradle\/libs\.versions\.toml: invalid TOML/,
			);
			assert.match(
				stderr,
				/unresolved Gradle version catalog reference "libs\.plugins\.spring\.boot"/,
			);
			const root = component(manifest, ".");
			assert.equal(root.name, "broken-catalog");
			const app = component(manifest, "app");
			assert.equal(app.kind, "library");
			assert.equal(app.entrypoints.length, 0);
			assert.deepEqual(app.dependencies.runtime, [
				{
					name: "com.example:plain",
					specifier: null,
					resolved: null,
					scope: "implementation",
					managed: false,
					basis: "heuristic",
				},
			]);
		} finally {
			await removeTempDir(temp);
		}
	});

	it("extracts route arrays, method arrays, low-confidence dynamic routes, config keys, entities, and Flyway tables", async () => {
		const temp = await makeTempDir("repospectra-java-scan-");
		try {
			await writeFile(
				temp,
				"pom.xml",
				`<?xml version="1.0"?>
<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.acme</groupId>
  <artifactId>scan-demo</artifactId>
  <version>1.0.0</version>
  <dependencies>
    <dependency>
      <groupId>com.h2database</groupId>
      <artifactId>h2</artifactId>
      <version>2.2.224</version>
    </dependency>
  </dependencies>
</project>`,
			);
			await writeFile(
				temp,
				"src/main/java/com/acme/RouteController.java",
				`package com.acme;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping({"/v1", "/v2"})
public class RouteController {
    private static final String BASE = "/const";

    @GetMapping({"/a", "/b"})
    public String ab() { return "ab"; }

    @RequestMapping(value = "/multi", method = {RequestMethod.PUT, RequestMethod.DELETE})
    public String multi() { return "multi"; }

    @GetMapping(BASE + "/c")
    public String constant() { return "c"; }

    @GetMapping(dynamicPath())
    public String dynamic() { return "d"; }

    private String dynamicPath() { return "/runtime"; }
}`,
			);
			await writeFile(
				temp,
				"src/main/java/com/acme/OrderLine.java",
				`package com.acme;
import jakarta.persistence.Entity;
@Entity
public class OrderLine {}`,
			);
			await writeFile(
				temp,
				"src/main/java/com/acme/App.java",
				`package com.acme;
public class App {
    public static void main(String[] args) {
        String mode = System.getenv("DEMO_MODE");
    }
}`,
			);
			await writeFile(
				temp,
				"src/main/resources/application.yml",
				"server:\n  servlet: [unclosed\n",
			);
			await writeFile(
				temp,
				"src/main/resources/application.properties",
				`server.servlet.context-path=/demo
demo.name=config-secret-sentinel-11111
demo.password=config-password-sentinel-33333
`,
			);
			await writeFile(
				temp,
				"src/main/resources/application-stage.yml",
				`demo:
  stage: stage-secret-sentinel-22222
  items:
    - list-sentinel-44444
    - list-sentinel-55555
`,
			);
			await writeFile(
				temp,
				"src/main/resources/db/migration/V2__tables.sql",
				`-- create table commented_out (id int);
create table if not exists \`customer_orders\` (id bigint);
CREATE TABLE public.order_line (id bigint);
`,
			);

			const { manifest, raw, stderr } = await scanJson(temp);
			assert.match(
				stderr,
				/skipping malformed src\/main\/resources\/application\.yml: invalid YAML config/,
			);
			for (const sentinel of [
				"config-secret-sentinel-11111",
				"config-password-sentinel-33333",
				"stage-secret-sentinel-22222",
				"list-sentinel-44444",
				"list-sentinel-55555",
			]) {
				assert.equal(raw.includes(sentinel), false);
			}

			const root = component(manifest, ".");
			assert.equal(root.name, "scan-demo");
			assert.equal(root.kind, "application");
			assert.deepEqual(root.entrypoints, ["src/main/java/com/acme/App.java"]);
			assert.deepEqual(root.config, {
				keys: [
					"demo.items",
					"demo.name",
					"demo.password",
					"demo.stage",
					"server.servlet.context-path",
				],
				profiles: ["stage"],
				basePath: "/demo",
			});
			assert.deepEqual(
				root.routes.map((route) => [
					route.method,
					route.path,
					route.confidence,
				]),
				[
					["GET", "/v1/:dynamic", "low"],
					["GET", "/v1/a", "high"],
					["GET", "/v1/b", "high"],
					["GET", "/v1/const/c", "low"],
					["DELETE", "/v1/multi", "high"],
					["PUT", "/v1/multi", "high"],
					["GET", "/v2/:dynamic", "low"],
					["GET", "/v2/a", "high"],
					["GET", "/v2/b", "high"],
					["GET", "/v2/const/c", "low"],
					["DELETE", "/v2/multi", "high"],
					["PUT", "/v2/multi", "high"],
				],
			);
			assert.deepEqual(
				root.env.map((item) => [
					item.name,
					item.sensitive,
					item.basis,
					item.confidence,
				]),
				[["DEMO_MODE", false, "heuristic", "medium"]],
			);
			assert.equal(root.database?.engine, "h2");
			assert.equal(root.database?.orm, "jpa");
			assert.equal(root.database?.migrations, "flyway");
			assert.deepEqual(
				root.database?.tables.map((table) => [
					table.name,
					table.source,
					table.basis,
				]),
				[
					[
						"customer_orders",
						"src/main/resources/db/migration/V2__tables.sql",
						"heuristic",
					],
					["order_line", "src/main/java/com/acme/OrderLine.java", "heuristic"],
				],
			);
			assert.equal(
				root.database?.tables.some((table) => table.name === "commented_out"),
				false,
			);
		} finally {
			await removeTempDir(temp);
		}
	});

	it("returns no Java components or system hints for repositories without Java markers", async () => {
		const temp = await makeTempDir("repospectra-java-empty-");
		try {
			await writeFile(temp, "README.md", "# Not a JVM repository\n");
			const { manifest } = await scanJson(temp);
			assert.deepEqual(
				manifest.components.map((item) => [item.id, item.ecosystem, item.kind]),
				[[".", "unknown", "unknown"]],
			);
			assert.deepEqual(manifest.system.packageManagers, []);
			assert.deepEqual(manifest.system.buildSystems, []);
			assert.deepEqual(manifest.system.frameworks, []);
			assert.deepEqual(manifest.system.databases, []);
			assert.equal(manifest.system.runtimes, undefined);
		} finally {
			await removeTempDir(temp);
		}
	});

	it("extracts uppercase env placeholders from Spring config files without values", async () => {
		const temp = await makeTempDir("repospectra-java-placeholders-");
		try {
			await writeFile(
				temp,
				"pom.xml",
				`<?xml version="1.0"?>
<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.acme</groupId>
  <artifactId>placeholder-demo</artifactId>
  <version>1.0.0</version>
  <properties>
    <java.version>21</java.version>
  </properties>
</project>`,
			);
			await writeFile(
				temp,
				"src/main/resources/application.yml",
				`spring:
  datasource:
    url: \${DATABASE_URL}
    username: \${DATABASE_USERNAME}
    password: \${DATABASE_PASSWORD:config-placeholder-sentinel}
app:
  greeting: \${app.greeting}
`,
			);
			await writeFile(
				temp,
				"src/main/resources/application-prod.properties",
				`management.endpoint.health.show-details=\${HEALTH_DETAILS_MODE:never}\n`,
			);
			const { manifest, raw, stderr } = await scanJson(temp);
			assert.equal(stderr, "");
			const env = component(manifest, ".").env;
			assert.deepEqual(
				env.map((item) => [
					item.name,
					item.source,
					item.sensitive,
					item.basis,
					item.confidence,
				]),
				[
					[
						"DATABASE_PASSWORD",
						"src/main/resources/application.yml:5",
						true,
						"heuristic",
						"medium",
					],
					[
						"DATABASE_URL",
						"src/main/resources/application.yml:3",
						true,
						"heuristic",
						"medium",
					],
					[
						"DATABASE_USERNAME",
						"src/main/resources/application.yml:4",
						false,
						"heuristic",
						"medium",
					],
					[
						"HEALTH_DETAILS_MODE",
						"src/main/resources/application-prod.properties:1",
						false,
						"heuristic",
						"medium",
					],
				],
			);
			assert.equal(
				env.some((item) => item.name === "APP_GREETING"),
				false,
			);
			assert.equal(raw.includes("config-placeholder-sentinel"), false);
		} finally {
			await removeTempDir(temp);
		}
	});
});

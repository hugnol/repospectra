import type { Framework, RuntimeInfo } from "../../../manifest/schema.ts";
import { compareStrings, type JavaBuildFacts } from "./common.ts";

/**
 * Java/Kotlin runtime and curated framework fingerprints derived from build
 * facts. Maven-derived facts are `declared`; Gradle-derived facts are
 * `heuristic` because Gradle files are parsed as text.
 */

function basisFor(facts: JavaBuildFacts): "declared" | "heuristic" {
	return facts.maven ? "declared" : "heuristic";
}

function allDependencies(facts: JavaBuildFacts) {
	return [...facts.dependencies.runtime, ...facts.dependencies.dev];
}

function artifactOf(coordinate: string): string {
	const colon = coordinate.lastIndexOf(":");
	return colon === -1 ? coordinate : coordinate.slice(colon + 1);
}

function groupOf(coordinate: string): string {
	const colon = coordinate.indexOf(":");
	return colon === -1 ? "" : coordinate.slice(0, colon);
}

function findVersion(
	facts: JavaBuildFacts,
	predicate: (group: string, artifact: string) => boolean,
): string | null {
	let found: string | null = null;
	for (const dependency of allDependencies(facts)) {
		const group = groupOf(dependency.name);
		const artifact = artifactOf(dependency.name);
		if (!predicate(group, artifact)) {
			continue;
		}
		if (dependency.specifier !== null && dependency.specifier !== undefined) {
			found = dependency.specifier;
			break;
		}
	}
	return found;
}

export function detectFrameworksFor(facts: JavaBuildFacts): Framework[] {
	const basis = basisFor(facts);
	const frameworks: Framework[] = [];
	const add = (name: string, version: string | null) => {
		frameworks.push({ name, version, basis });
	};

	const has = (predicate: (group: string, artifact: string) => boolean) =>
		allDependencies(facts).some((dependency) =>
			predicate(groupOf(dependency.name), artifactOf(dependency.name)),
		);

	const hasSpringDependency = allDependencies(facts).some(({ name }) => {
		const group = groupOf(name);
		return (
			group === "org.springframework.boot" ||
			group === "org.springframework" ||
			group === "org.springframework.data" ||
			group === "org.springframework.security"
		);
	});
	const bootSignals =
		hasSpringDependency ||
		facts.hasSpringBootPlugin ||
		((facts.aggregator || facts.packaging === "pom") &&
			facts.springBootVersion !== null);
	if (bootSignals) {
		add("spring-boot", facts.springBootVersion);
	}
	if (
		has(
			(group, artifact) =>
				(group === "org.springframework.boot" &&
					(artifact === "spring-boot-starter-web" ||
						artifact === "spring-boot-starter-webmvc")) ||
				(group === "org.springframework" &&
					(artifact === "spring-webmvc" || artifact === "spring-web")),
		)
	) {
		add(
			"spring-web",
			findVersion(
				facts,
				(group, artifact) =>
					(group === "org.springframework.boot" &&
						(artifact === "spring-boot-starter-web" ||
							artifact === "spring-boot-starter-webmvc")) ||
					(group === "org.springframework" &&
						(artifact === "spring-webmvc" || artifact === "spring-web")),
			) ?? facts.springBootVersion,
		);
	}
	if (
		has(
			(group, artifact) =>
				(group === "org.springframework.boot" &&
					artifact === "spring-boot-starter-webflux") ||
				(group === "org.springframework" && artifact === "spring-webflux"),
		)
	) {
		add(
			"spring-webflux",
			findVersion(
				facts,
				(group, artifact) =>
					(group === "org.springframework.boot" &&
						artifact === "spring-boot-starter-webflux") ||
					(group === "org.springframework" && artifact === "spring-webflux"),
			) ?? facts.springBootVersion,
		);
	}
	if (
		has(
			(group, artifact) =>
				(group === "org.springframework.boot" &&
					artifact === "spring-boot-starter-data-jpa") ||
				(group === "org.springframework.data" &&
					artifact === "spring-data-jpa"),
		)
	) {
		add(
			"spring-data-jpa",
			findVersion(
				facts,
				(group, artifact) =>
					(group === "org.springframework.boot" &&
						artifact === "spring-boot-starter-data-jpa") ||
					(group === "org.springframework.data" &&
						artifact === "spring-data-jpa"),
			) ?? facts.springBootVersion,
		);
	}
	if (
		has(
			(group, artifact) =>
				(group === "org.springframework.boot" &&
					artifact === "spring-boot-starter-security") ||
				(group === "org.springframework.security" &&
					artifact.startsWith("spring-security-")),
		)
	) {
		add(
			"spring-security",
			findVersion(
				facts,
				(group, artifact) =>
					(group === "org.springframework.boot" &&
						artifact === "spring-boot-starter-security") ||
					(group === "org.springframework.security" &&
						artifact.startsWith("spring-security-")),
			),
		);
	}
	if (
		has(
			(group, artifact) =>
				group === "org.flywaydb" && artifact.startsWith("flyway"),
		)
	) {
		add(
			"flyway",
			findVersion(
				facts,
				(group, artifact) =>
					group === "org.flywaydb" && artifact.startsWith("flyway"),
			),
		);
	}

	return frameworks.sort((left, right) =>
		compareStrings(left.name, right.name),
	);
}

export function detectRuntime(
	facts: JavaBuildFacts,
	language: string | null,
): RuntimeInfo | null {
	const basis = basisFor(facts);
	if (language === "kotlin") {
		const version = facts.kotlinVersion ?? facts.javaVersion;
		return version === null ? null : { name: "kotlin", version, basis };
	}
	if (facts.javaVersion !== null) {
		return { name: "java", version: facts.javaVersion, basis };
	}
	return null;
}

export function inferDatabaseEngine(facts: JavaBuildFacts): string | null {
	const engines: Array<[RegExp, string]> = [
		[/(^|:)postgresql$/, "postgresql"],
		[/(^|:)mysql-connector-(?:j|java)$/, "mysql"],
		[/(^|:)mariadb-java-client$/, "mariadb"],
		[/(^|:)h2$/, "h2"],
		[/(^|:)mssql-jdbc$/, "mssql"],
		[/(^|:)sqlite-jdbc$/, "sqlite"],
		[/(^|:)ojdbc\d*$/, "oracle"],
	];
	for (const dependency of facts.dependencies.runtime) {
		for (const [pattern, engine] of engines) {
			if (pattern.test(dependency.name)) {
				return engine;
			}
		}
	}
	return null;
}

export function hasJpaSignals(facts: JavaBuildFacts): boolean {
	return facts.dependencies.runtime.some(
		({ name }) =>
			name === "org.springframework.boot:spring-boot-starter-data-jpa" ||
			name === "org.springframework.data:spring-data-jpa" ||
			name === "jakarta.persistence:jakarta.persistence-api" ||
			name === "javax.persistence:javax.persistence-api" ||
			name === "org.hibernate.orm:hibernate-core" ||
			name === "org.hibernate:hibernate-core",
	);
}

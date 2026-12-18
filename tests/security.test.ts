import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFileIndex, DeniedFileError } from "../src/detect/files.ts";
import { isDeniedPath, isEnvKeySource } from "../src/util/deny.ts";
import {
	EMAIL_TOKEN,
	HOME_TOKEN,
	isSensitiveName,
	MAX_REDACT_LENGTH,
	REDACTED_TOKEN,
	redact,
} from "../src/util/redact.ts";
import { makeTempDir, removeTempDir, writeFile } from "./support.ts";

describe("redaction", () => {
	it("redacts PEM private key blocks", () => {
		const pem = [
			"before",
			"-----BEGIN RSA PRIVATE KEY-----",
			"MIIEowIBAAKCAQEA",
			"-----END RSA PRIVATE KEY-----",
			"after",
		].join("\n");
		const output = redact(pem);
		assert.equal(output, `before\n${REDACTED_TOKEN}\nafter`);
		assert.equal(output.includes("MIIEowIBAAKCAQEA"), false);
	});

	it("redacts token shapes", () => {
		const input = [
			"aws=AKIAIOSFODNN7EXAMPLE",
			"github=ghp_1234567890abcdefghijKLMNOPQRSTUV",
			"pat=github_pat_1234567890abcdefghijKLMNO",
			"slack=xoxb-1234567890-abcdefghij",
			"jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuv",
		].join(" ");
		const output = redact(input);
		for (const token of [
			"AKIAIOSFODNN7EXAMPLE",
			"ghp_1234567890abcdefghijKLMNOPQRSTUV",
			"github_pat_1234567890abcdefghijKLMNO",
			"xoxb-1234567890-abcdefghij",
			"eyJhbGciOiJIUzI1NiJ9",
		]) {
			assert.equal(output.includes(token), false, token);
		}
		assert.equal(output.match(/\[REDACTED\]/g)?.length, 5);
	});

	it("redacts URL credentials and sensitive assignments", () => {
		assert.equal(
			redact("connect to postgres://admin:hunter2@db.internal/app now"),
			"connect to postgres://[REDACTED]@db.internal/app now",
		);
		assert.equal(
			redact("API_KEY=topsecret-value and NODE_ENV=production"),
			"API_KEY=[REDACTED] and NODE_ENV=production",
		);
		assert.equal(
			redact('password: "hunter2" port: 3000'),
			"password: [REDACTED] port: 3000",
		);
		assert.equal(
			redact("DATABASE_URL=postgres://admin:hunter2@db.internal/app"),
			"DATABASE_URL=[REDACTED]",
		);
	});

	it("does not leave a stray bracket after token redaction", () => {
		assert.equal(
			redact("Token: AKIAIOSFODNN7EXAMPLE"),
			`Token: ${REDACTED_TOKEN}`,
		);
	});

	it("does not treat colon-delimited command names as secret assignments", () => {
		assert.equal(
			redact("cd apps/server && pnpm run auth:generate"),
			"cd apps/server && pnpm run auth:generate",
		);
	});

	it("redacts home paths and emails", () => {
		const output = redact(
			"contact admin@example.com, see /home/alice/private/notes and /Users/bob/file",
		);
		assert.equal(
			output,
			`contact ${EMAIL_TOKEN}, see ${HOME_TOKEN}/private/notes and ${HOME_TOKEN}/file`,
		);
	});

	it("caps input before applying patterns", () => {
		const huge = `${"a".repeat(MAX_REDACT_LENGTH)} AKIAIOSFODNN7EXAMPLE`;
		const output = redact(huge);
		assert.equal(output.length, MAX_REDACT_LENGTH);
		assert.equal(output.endsWith("AKIAIOSFODNN7EXAMPLE"), false);
	});

	it("classifies sensitive names by token", () => {
		for (const name of [
			"JWT_SECRET",
			"DB_PASSWORD",
			"api-key",
			"spring.datasource.password",
			"DATABASE_URL",
			"REDIS_URL",
			"SERVICE_TOKEN",
		]) {
			assert.equal(isSensitiveName(name), true, name);
		}
		for (const name of ["PORT", "NODE_ENV", "MONKEY", "API_URL"]) {
			assert.equal(isSensitiveName(name), false, name);
		}
	});
});

describe("deny list", () => {
	it("denies secret-bearing basenames and allows env key sources", () => {
		for (const denied of [
			".env",
			".ENV",
			"apps/server/.env.local",
			".npmrc",
			".pypirc",
			"certs/server.pem",
			"certs/server.key",
			"certs/server.p12",
			"certs/server.jks",
			"certs/server.keystore",
			"id_rsa",
			"id_rsa.pub",
			"credentials.json",
			"secrets.txt",
		]) {
			assert.equal(isDeniedPath(denied), true, denied);
		}
		for (const allowed of [
			".env.example",
			"apps/server/.env.schema",
			"readme.txt",
		]) {
			assert.equal(isDeniedPath(allowed), false, allowed);
		}
		assert.equal(isEnvKeySource("apps/server/.env.example"), true);
		assert.equal(isEnvKeySource(".env.schema"), true);
		assert.equal(isEnvKeySource(".env"), false);
	});

	it("refuses reads of denied files while allowing .env.example", async () => {
		const root = await makeTempDir("repospectra-deny-");
		try {
			await writeFile(root, ".env", "SECRET=denied-value\n");
			await writeFile(root, "credentials.json", '{"token":"x"}\n');
			await writeFile(root, "apps/web/.env.example", "PORT=3000\n");
			const files = await createFileIndex({ root });

			await assert.rejects(() => files.readText(".env"), DeniedFileError);
			await assert.rejects(
				() => files.readJson("credentials.json"),
				DeniedFileError,
			);
			assert.equal(
				await files.readText("apps/web/.env.example"),
				"PORT=3000\n",
			);
		} finally {
			await removeTempDir(root);
		}
	});
});

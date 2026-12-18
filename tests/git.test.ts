import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGitClient, normalizeRemote } from "../src/detect/git.ts";
import { makeTempDir, removeTempDir } from "./support.ts";

describe("normalizeRemote", () => {
	const cases: Array<[string | null, string | null]> = [
		["git@github.com:owner/repo.git", "github.com/owner/repo"],
		["https://github.com/owner/repo.git", "github.com/owner/repo"],
		["https://github.com/owner/repo", "github.com/owner/repo"],
		["ssh://git@github.com/owner/repo.git", "github.com/owner/repo"],
		["git://github.com/owner/repo.git", "github.com/owner/repo"],
		["https://user:secret@github.com/owner/repo.git", "github.com/owner/repo"],
		[
			"git@gitlab.com:group/subgroup/repo.git",
			"gitlab.com/group/subgroup/repo",
		],
		["", null],
		[null, null],
	];

	for (const [input, expected] of cases) {
		it(`normalizes ${JSON.stringify(input)}`, () => {
			assert.equal(normalizeRemote(input), expected);
		});
	}
});

describe("createGitClient", () => {
	it("returns null outside a git repository", async () => {
		const directory = await makeTempDir("repospectra-git-");
		try {
			const metadata = await createGitClient(directory).getMetadata();
			assert.equal(metadata, null);
		} finally {
			await removeTempDir(directory);
		}
	});
});

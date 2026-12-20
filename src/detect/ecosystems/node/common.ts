const TEST_DIRECTORIES = new Set([
	"test",
	"tests",
	"testing",
	"__tests__",
	"__mocks__",
	"spec",
	"specs",
]);

const NON_PRODUCT_DIRECTORIES = new Set([
	...TEST_DIRECTORIES,
	"docs",
	"doc",
	"examples",
	"example",
	"samples",
	"sample",
	"demos",
	"demo",
	"benchmarks",
	"benchmark",
	"perf-measures",
	"runtime-tests",
	"fixtures",
	"__fixtures__",
	"testdata",
	"dist",
	"build",
	"coverage",
	".next",
	".turbo",
	".cache",
]);

const TEST_SOURCE = /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/i;

/**
 * True for tests, documentation snippets, examples, benchmarks, fixtures, and
 * build output. Product extraction (routes/env/database) must ignore these so
 * repository test apps do not become the scanned system's routes or tables.
 */
export function isNodeNonProductSource(relativePath: string): boolean {
	if (TEST_SOURCE.test(relativePath)) {
		return true;
	}
	return relativePath
		.split("/")
		.slice(0, -1)
		.some((segment) => NON_PRODUCT_DIRECTORIES.has(segment.toLowerCase()));
}

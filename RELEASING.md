# Releasing repospectra

Releases are published to public npm as `repospectra` by the tag-triggered
GitHub Actions workflow in `.github/workflows/release.yml`.

## One-time setup

1. Confirm the npm package name is available and your maintainer account has
   publish access:

   ```bash
   npm view repospectra version
   ```

   A `404`/not-found response means the name is available. If the name is no
   longer available, switch to a scoped package before updating docs and the
   release workflow.

2. Add a repository secret named `NPM_TOKEN` under **Settings → Secrets and
   variables → Actions**. Use an npm automation/granular token with publish
   rights for `repospectra` (and 2FA bypass appropriate for CI publishing).

3. Ensure the repository has GitHub Actions enabled for tags.

## Release preflight

1. Confirm the working tree is clean and `main` is up to date with the release
   commit.
2. Set the version in `package.json` and ensure there is a matching heading in
   `CHANGELOG.md` (for example `## [0.1.0] - 2026-12-20`). For the first release,
   keep `0.1.0`.
3. Update CI template pins in `docs/integrations.md` and `examples/ci/` if the
   release version changed.
4. Run the local verification:

   ```bash
   pnpm install --frozen-lockfile
   pnpm lint
   pnpm typecheck
   pnpm test
   pnpm build
   pnpm smoke:package
   ```

   `pnpm smoke:package` builds and packs the tarball, checks its contents,
   installs it offline into a clean temporary consumer, and exercises the
   installed `repospectra` binary. It uses the local pnpm store populated by
   `pnpm install`.
5. Optionally inspect the tarball contents:

   ```bash
   mkdir -p /tmp/opencode/release-pack
   pnpm pack --pack-destination /tmp/opencode/release-pack
   tar -tzf /tmp/opencode/release-pack/repospectra-0.1.0.tgz
   ```

## Tag and publish

1. Create and push an annotated tag matching `package.json` exactly:

   ```bash
   git tag -a v0.1.0 -m "repospectra v0.1.0"
   git push origin v0.1.0
   ```

2. Watch the **Release** workflow. It verifies `v<version>` matches
   `package.json`, runs lint/typecheck/test/build, packs and smoke-tests the
   exact tarball, publishes it with provenance, and verifies the published
   version with `npm view`.

3. Create or update the GitHub release from the tag and summarize the
   corresponding `CHANGELOG.md` section.

## Post-publish verification

In a clean environment:

```bash
npm view repospectra@0.1.0 version
npx --yes repospectra@0.1.0 --version
npx --yes repospectra@0.1.0 scan --help
npm install -g repospectra@0.1.0
repospectra --version
```

If the workflow fails before publication, fix the issue and re-run the failed
workflow job from the GitHub Actions UI. If a published artifact is broken,
bump the patch version rather than overwriting the existing npm version.

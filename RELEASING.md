# Releasing repospectra

Releases are published to public npm as `repospectra` by the tag-triggered
GitHub Actions workflow in `.github/workflows/release.yml`. The workflow uses
npm Trusted Publishing (GitHub Actions OIDC) with staged publishing: CI stages
the tagged version, and a maintainer approves it with 2FA before it becomes
installable. The workflow skips staging when the package version already exists
on npm.

## One-time setup

1. Confirm the package exists and your npm maintainer account has publish
   access:

   ```bash
   npm view repospectra version
   ```

2. On npmjs.com, open the `repospectra` package → **Settings → Trusted
   publishing** → **Add trusted publisher** → **GitHub Actions** and configure:
   - Organization or user: `hugnol`
   - Repository: `repospectra`
   - Workflow filename: `release.yml`
   - Environment name: leave blank
   - Allowed actions: leave direct **`npm publish`** unchecked; staged
     publishing is always allowed

3. Do **not** add a long-lived `NPM_TOKEN` secret or a 2FA-bypass automation
   token. The release workflow has `id-token: write` and stages with OIDC.
   Do not configure a classic token in the publish job; an empty or placeholder
   `_authToken` entry can prevent npm from attempting the OIDC exchange.

4. Ensure GitHub Actions is enabled for tags.

> npm requires a newly created trusted publisher configuration to complete its
> first successful trusted-publish within 2 days. If the configuration expires
> before the next release, delete and recreate it when preparing that release.

If npm returns `404 Not Found` on `PUT https://registry.npmjs.org/<package>`,
the OIDC identity was not accepted: recreate an expired or mismatched trusted
publisher, confirm the workflow filename (`release.yml`) and environment, and
verify the job runs a current npm 11 without a classic `NODE_AUTH_TOKEN` or
`.npmrc` `_authToken` entry.

## First release bootstrap

Trusted Publishing cannot create a package that does not yet exist, so the very
first version (`0.1.0`) is published interactively with a security key/2FA:

```bash
npm login --auth-type=web
npm whoami
npm publish --access public
```

The release workflow skips staging when the version is already on npm, so the
`v0.1.0` tag can be pushed afterward without requiring a token.

## Release preflight

1. Confirm the working tree is clean and `main` is up to date with the release
   commit.
2. Set the version in `package.json` and ensure there is a matching heading in
   `CHANGELOG.md` (for example `## [0.1.1] - 2026-12-21`).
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
   tar -tzf /tmp/opencode/release-pack/repospectra-0.1.1.tgz
   ```

## Tag and publish

1. Create and push an annotated tag matching `package.json` exactly:

   ```bash
   git tag -a v0.1.1 -m "repospectra v0.1.1"
   git push origin v0.1.1
   ```

2. Watch the **Release** workflow. It verifies `v<version>` matches
   `package.json`, runs lint/typecheck/test/build, packs and smoke-tests the
   exact tarball, ensures npm supports staged trusted publishing, and stages
   the version with Trusted Publishing/provenance using the local absolute
   tarball path when that version is not already on npm. If the version is
   already published, the stage step is skipped.

3. Approve the staged package with 2FA. On npmjs.com open the package's
   **Staged Packages** tab and approve it, or use the CLI:

   ```bash
   npm stage list repospectra
   npm stage view <stage-id>
   npm stage download <stage-id>
   npm stage approve <stage-id>
   ```

   `npm stage publish` does not require 2FA; approval does.

4. Create or update the GitHub release from the tag and summarize the
   corresponding `CHANGELOG.md` section.

## Post-publish verification

In a clean environment:

```bash
npm view repospectra@0.2.0 version
npx --yes repospectra@0.2.0 --version
npx --yes repospectra@0.2.0 scan --help
npm install -g repospectra@0.2.0
repospectra --version
```

If the workflow fails before staging, fix the issue and re-run the failed
workflow job from the GitHub Actions UI. If a staged or published artifact is
broken, reject or bump the patch version rather than overwriting the existing
npm version.

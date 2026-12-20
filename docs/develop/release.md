# Release

This page explains how to cut a new release of `@life-and-dev/mdsite`. For the contributor overview, start at [Developing mdsite](../develop.md).

Releases are **tag-driven**: a local script synchronizes versions, verifies the package, pushes the renderer, then commits, tags, and pushes the root release. Pushing the tag triggers a GitHub Actions workflow that publishes to npm with provenance and creates the GitHub Release.

## 1. Prerequisites

Before cutting a release, confirm:

- You have push access to [`life-and-dev/mdsite`](https://github.com/life-and-dev/mdsite) and the renderer repository.
- The root and `mdsite-nuxt` working trees are clean, including untracked files.
- The renderer submodule is initialized and checked out on a branch, not a detached HEAD.
- The renderer `origin` push URL exactly matches its URL in `.gitmodules`. The matching remote branch exists, and its tip is an ancestor of local HEAD.
- The renderer can fetch from `origin` and a push dry run succeeds.
- npm **Trusted Publisher** is configured for `@life-and-dev/mdsite` (see section 5 below).
- `npm publish --provenance` will work from GitHub Actions — the workflow needs `id-token: write` permission (already set in `.github/workflows/npm-publish.yml`).

The script does not check that the root branch is `main` or up to date with `origin/main`. Check both before releasing.

## 2. Cut the release locally

From the repository root, choose a semantic-version bump:

```bash
npm run release:version -- patch    # 0.0.x bugfix
npm run release:version -- minor    # 0.x.0 feature
npm run release:version -- major    # x.0.0 breaking
npm run release:version -- 1.2.3    # exact version
```

[The `release:version` script](https://github.com/life-and-dev/mdsite/blob/main/scripts/release-version.ts) performs these steps:

1. Validates the argument and runs preflight checks.
2. Bumps root and renderer versions and verifies their manifests and lockfiles.
3. Runs type-checking (`npm run typecheck`), builds `dist/` (`npm run build`), and verifies the package layout (`npm run verify:package`). It does not run tests.
4. Commits renderer manifests if changed, then pushes renderer HEAD to its current `origin` branch.
5. Verifies the renderer branch through the URL in `.gitmodules`.
6. Stages the root manifests and submodule gitlink, commits as `chore: release v<version>`, and creates an annotated `v<version>` tag.
7. Pushes root HEAD to `origin/main` and follows tags with `git push --follow-tags origin HEAD:main`.

The renderer push happens before the root push. Failures do not roll back changes; a push can partially succeed. Inspect both repositories and remotes before retrying (see section 6).

### What gets published

The published package contains only the paths listed in `package.json`'s `files` field:

```json
"files": [
  "bin/",
  "dist/",
  "mdsite-nuxt/",
  "README.md"
]
```

`scripts/verify-package-artifacts.ts` enforces this — release will fail if `bin/`, `dist/`, or `mdsite-nuxt/` are missing or misconfigured.

### The `prepublishOnly` safety net

`package.json` defines:

## 3. Review the local commit and tag

After the script completes, inspect what was created and pushed. CI may already have started:

```bash
git log -1 --stat                    # the chore: release v<version> commit
git show v<version>                  # the annotated tag
git tag --list 'v*' | tail           # recent tags
git ls-remote origin 'refs/tags/v*'  # confirm the tag reached origin
```

If anything looks wrong, inspect both repositories and remotes before recovery (see section 6).

## What the script pushed

The script pushes renderer HEAD to its current `origin` branch first, then pushes root HEAD and the `v<version>` tag to `origin/main` using `git push --follow-tags origin HEAD:main`. On success, there is nothing to push manually.

```bash
git ls-remote origin 'refs/tags/v*'  # confirm the tag reached origin
git fetch origin main
git log --oneline -1 origin/main     # inspect the remote-tracking branch
```

> [!WARNING]
> Pushing the `v<version>` tag triggers the GitHub Actions `npm publish` workflow. The workflow checks out the tag (with submodules), runs `npm ci`, and publishes to the npm registry with `--provenance --access public`. It also creates a GitHub Release using `softprops/action-gh-release@v3` with auto-generated notes.

Watch the workflow run:

```
https://github.com/life-and-dev/mdsite/actions/workflows/npm-publish.yml
```

A successful run publishes `<version>` to [npmjs.com/package/@life-and-dev/mdsite](https://www.npmjs.com/package/@life-and-dev/mdsite).

## 5. One-time setup: npm Trusted Publisher

The publish workflow uses [npm provenance](https://docs.npmjs.com/generating-provenance-statements) and Trusted Publisher instead of a long-lived `NPM_TOKEN`. To (re)configure it:

1. Sign in to [npmjs.com](https://www.npmjs.com/) as an owner of `@life-and-dev`.
2. Open the package settings for `@life-and-dev/mdsite`.
3. Add a Trusted Publisher linking to `life-and-dev/mdsite` and the workflow file `.github/workflows/npm-publish.yml`.
4. Confirm the workflow's `id-token: write` and `contents: write` permissions match what's in the repo.

Once configured, no secrets are needed — GitHub Actions obtains a short-lived OIDC token signed by GitHub, and npm verifies it against the Trusted Publisher config.

## 6. Recover from a failure

The release script does not roll back on failure. Before retrying, inspect the working trees, commits, branches, and remotes in both the root repository and `mdsite-nuxt`, as well as local and remote tags. The renderer may already be pushed, and a remote push can partially succeed. Reconcile the actual state before choosing how to continue; do not assume a failed push left the remote unchanged.

If CI fails after the tag was pushed:

1. Check whether the version was published on npm. Published versions cannot be overwritten.
2. Read the failed step's logs. If Trusted Publisher is not configured, fix it on npmjs.com.
3. If the existing tag is correct, re-run the workflow using its `workflow_dispatch` input and the existing tag name. If the tag needs changes, inspect and reconcile the local and remote release state before cutting another release; do not blindly re-tag or reset.

## 7. Release checklist

A quick summary you can paste into a PR description:

- [ ] All tests pass (`npm test`); the release script does not run them.
- [ ] Root and renderer working trees are clean, including untracked files; root branch is `main` and up to date.
- [ ] Renderer is initialized on the desired branch, and its remote URL, branch, fetch, and push dry run meet the prerequisites.
- [ ] `npm run release:version -- <bump>` succeeded locally.
- [ ] GitHub Actions `npm publish` workflow went green.
- [ ] New version is visible on [npmjs.com](https://www.npmjs.com/package/@life-and-dev/mdsite).

---

> [!TIP]
> Releases are immutable on npm. Once a version is published it cannot be overwritten — only deprecated or bumped. That is why the release script verifies everything locally before tagging, and why CI re-verifies before publishing.

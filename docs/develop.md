# Developing mdsite

This page is for contributors working on `mdsite` itself. End users do not need to read this; they should follow [Install](index.md) and the user-facing tutorials.

`mdsite` is a small repo made of two parts:

1. A **TypeScript CLI** (`src/`) that orchestrates a content directory.
2. A **Nuxt renderer** (`mdsite-nuxt/`), pulled in as a git submodule, that turns Markdown into a static site.

The rest of this page maps the repository, explains how the two parts integrate, and links to deeper topics.

- [Renderer (mdsite-nuxt submodule)](develop/nuxt) — what the submodule is, how to customize it, how to add Nuxt components.
- [Testing](develop/tests) — how to run the test suite and how it is configured.
- [Release](develop/release) — how to publish a new version of `@life-and-dev/mdsite`.

---

> [!TIP]
> MDsite is intentionally a thin CLI on top of Nuxt. If you find yourself adding rendering logic inside `src/`, it probably belongs in the [mdsite-nuxt submodule](develop/nuxt) instead.

## 0. First-time setup

After a fresh clone, initialise the renderer submodule and install the CLI dependencies from the repo root:

```sh
git submodule update --init --recursive
npm ci
npm run build
```

`npm run build` compiles the CLI into `dist/`, including `dist/index.js`, declarations, and source maps. It does not build a static site. `bin/mdsite.js` launches the compiled CLI.

From the repo root, run:

```sh
node bin/mdsite.js help
node bin/mdsite.js live
```

To run against another content directory containing `mdsite.yml`, change to that directory and use the absolute path to the checkout:

```sh
node /absolute/path/to/mdsite/bin/mdsite.js live
```

Use `node bin/mdsite.js generate` from the repo root to build the configured static site. The output goes to `paths.output` (default `.output/`), rather than `dist/`. The CLI installs renderer dependencies when needed; the checked-out `mdsite-nuxt/` submodule is required for local development.

## 1. Repository layout

```sh
mdsite/
├── bin/                # npm "bin" entry — thin launcher that imports dist/index.js
├── src/                # CLI source (TypeScript)
│   ├── index.ts        # CLI entrypoint + command dispatch
│   ├── commands/       # One module per CLI command (init, start, generate, ...)
│   ├── config/         # mdsite.yml schema, defaults, and menu parsing
│   ├── process/        # Foreground/background child-process and runtime-state helpers
│   └── renderer/       # Renderer preparation: env, compat files, npm install, run
├── scripts/            # Repo scripts in TypeScript: dev alias, release versioning, package verification
├── tsconfig.scripts.json # Type-checks scripts/*.ts (extends tsconfig.json, noEmit)
├── mdsite-nuxt/        # git submodule — the Nuxt renderer (see below)
├── docs/               # This documentation, served as the demo content
├── mdsite.yml          # Config for the docs/ content directory
├── package.json        # CLI package (@life-and-dev/mdsite)
├── tsconfig.json
└── vitest.config.ts    # CLI test config (includes src/**/*.test.ts)
```

The published npm package contains only `bin/`, `dist/`, `mdsite-nuxt/`, and `README.md` (see the `files` field in `package.json`). Everything else is repo-only. Packaged installs materialize the bundled renderer into `<paths.build>` and run that copy.

## 2. The mdsite-nuxt git submodule

`mdsite-nuxt/` is a git submodule pinned in [`.gitmodules`](https://github.com/life-and-dev/mdsite/blob/main/.gitmodules):

```ini
[submodule "mdsite-nuxt"]
    path = mdsite-nuxt
    url = https://github.com/life-and-dev/mdsite-nuxt
```

The submodule lives in its own repository at [life-and-dev/mdsite-nuxt](https://github.com/life-and-dev/mdsite-nuxt) and is pinned to a specific commit by the parent repo. The CLI never clones or pulls it at runtime — it expects the submodule to already be checked out in the working tree (or vendored into the published package).

```bash
git clone --recurse-submodules https://github.com/life-and-dev/mdsite.git
# or, if already cloned:
git submodule update --init --recursive
```

To update the renderer to a newer version:

```bash
cd mdsite-nuxt
git fetch origin
git checkout <desired-commit-or-tag>
cd ..
git add mdsite-nuxt
git commit -m "chore: bump mdsite-nuxt submodule"
```

The parent repo records the submodule by commit SHA, so this bump is a normal commit on the parent.

See [Renderer (mdsite-nuxt submodule)](develop/nuxt) for how to customize the renderer or extend it with custom Nuxt components.

## 3. CLI architecture

The CLI is a thin orchestrator. It does not contain any rendering logic — all rendering happens inside `mdsite-nuxt`. The CLI's job is to:

1. Read `mdsite.yml` from the content directory.
2. Resolve which renderer directory to use.
3. Write compatibility artifacts into that renderer directory.
4. Spawn the renderer's npm scripts (`dev`, `generate`, `preview`) with the right environment.

Each module ships next to a `*.test.ts` file (for example `src/index.test.ts`, `src/commands/prepare.test.ts`). See [Testing](develop/tests) for the full picture.

### Module breakdown

| Path | Responsibility |
| --- | --- |
| `src/index.ts` | CLI entrypoint. Parses `process.argv`, dispatches to a command handler. |
| `src/commands/` | One file per command. Each handler takes a content directory (and options) and returns a status string. |
| `src/config/` | Defines the `MdsiteConfig` schema, default values produced by `init`, and the `menu` and `footer` parsers for `mdsite.yml`'s `menu:` and `footer:` sections. |
| `src/process/` | `child-process.ts` wraps foreground and background spawning. `runtime-state.ts` writes tracked-detached runtime state (PIDs/logs) into `<paths.build>`. |
| `src/renderer/` | `mdsite-nuxt.ts` is the bridge: it resolves the renderer directory, installs its dependencies if missing, writes `.env` and `content.config.yml`, and invokes the right npm script. |

## 4. How the CLI and Nuxt integrate

When a user runs `mdsite live`, `mdsite generate`, or `mdsite static` from a content directory, the CLI performs the same preparation phase before invoking the renderer:

```mermaid
graph TB
    A[mdsite.yml + Markdown] --> B[Read MdsiteConfig]
    B --> C[Resolve renderer dir]
    C --> D[Write content.config.yml + .env]
    D --> E[Install renderer deps if missing]
    E --> F[Run npm script: dev / generate / preview]
    F --> G[Browser or configured output directory]
```

| CLI command | Renderer script | Foreground | Background |
| --- | --- | --- | --- |
| `mdsite live` | `dev` | yes | with `-d` |
| `mdsite generate` | `generate` | yes | — |
| `mdsite static` | `preview` | yes | with `-d` |

Background runs are tracked via state files in `<paths.build>` so `mdsite stop` can find and terminate them, including when the local renderer runs in place.

When the configured port is occupied, Nuxt falls back to the next free one. The CLI detects the actual port by tailing `live.log`/`static.log` for the `Local:` (dev) or `Listening on` (Nitro preview) URL line, then waits for and opens that port instead of the configured one. If the log line never appears before the readiness timeout, the CLI falls back to the configured port.

### Step 1: Read config

`src/config/mdsite-config.ts` parses `mdsite.yml` into a typed `MdsiteConfig`. Defaults come from `src/config/default-mdsite-config.ts`, which `init` uses to seed a new file.

### Step 2: Resolve the renderer directory

Renderer resolution is **dev-aware**:

- **Local checkout** — the CLI runs the checked-out `mdsite-nuxt/` submodule in place, allowing live edits to the renderer.
- **Packaged install** — the CLI materializes the bundled renderer into `<paths.build>` (default `.mdsite/`) in the content directory and runs it there.

If the renderer directory has no `node_modules`, the CLI installs its dependencies as described below. `mdsite prepare github` does not clone or pull the renderer.

### Step 3: Write compatibility artifacts

The CLI writes two files into the resolved renderer directory so the renderer can find the content:

- `content.config.yml` — serialized site name, canonical URL, content path, git repo, features, and themes.
- `.env` — `NUXT_CONTENT_PATH`, `CONTENT_DIR`, and `MDSITE_CONFIG_PATH` so the renderer reads directly from the user's content directory without copying files.

The renderer reads the `menu:` section directly from `mdsite.yml` (via `MDSITE_CONFIG_PATH`).

### Step 4: Ensure dependencies

If the renderer directory has no `node_modules`, the CLI runs `npm ci` (when a lockfile is present) or `npm install` inside it. This is why the published package ships `mdsite-nuxt/` without `node_modules` — the install happens on first run.

### Step 5: Run the renderer script

Finally, the CLI spawns the renderer's npm script: `dev` for `live`, `generate` for `generate`, or `preview` for `static`.

## 5. Configuration model

`mdsite.yml` is the only configuration file end users edit. The full schema is documented in the user-facing docs. From a developer perspective, the interesting pieces are:

- `src/config/mdsite-config.ts` — the TypeScript schema and parser.
- `src/config/default-mdsite-config.ts` — defaults applied by `init`, including theme palette and feature flags.
- `src/config/menu.ts` — the menu parser. Menu items are markdown file references; submenu keys (like `features:` or `develop:`) double as folder prefixes, so `features:` with item `bible-tooltips` resolves to `docs/features/bible-tooltips.md`.
- `src/config/mdsite-config.ts` `features.footer` — the footer parser. The footer lives under the `features` block in `mdsite.yml` (i.e. `features.footer: [...]`) and mirrors the `menu` item shape (`FooterItem = string | null | { [key: string]: string | null }`) but **without** the recursive sub-menu case — values inside an object entry are always a `string` (file path or `http(s)://` URL) or `null` (separator). Internal files listed here are also removed from the generated `menu` tree by `mdsite-nuxt/scripts/generate-indices.ts` (see `filterTreeByExcludedPaths` and `extractInternalPath`); the two parsers must therefore stay in sync. External URLs and separators are ignored by the exclusion pass.

## 6. Build artifacts and runtime state

| Path | Written by | Purpose |
| --- | --- | --- |
| `dist/` | `npm run build` | Compiled CLI, declarations, and source maps. `bin/mdsite.js` launches `dist/index.js`. |
| Resolved renderer directory | CLI renderer preparation | `.env` and `content.config.yml` connect the renderer to the active content directory. |
| `<paths.build>` (default `.mdsite/`) | Detached `live` / `static` | `live.json`, `static.json`, `live.log`, and `static.log` track background processes, including in local checkouts. |
| `<paths.build>` (default `.mdsite/`) | Renderer preparation | Working directory for the materialized renderer in packaged installs. |
| `<paths.output>` (default `.output/`) | `mdsite generate` | Generated static site for deployment. |

`<paths.build>` and `<paths.output>` are resolved relative to the directory containing `mdsite.yml`. With `paths.input: docs`, Markdown sources live in `docs/`, while the default build and output directories are alongside `mdsite.yml`.

In a local checkout, the resolved renderer directory is the `mdsite-nuxt/` submodule; packaged installs use the materialized renderer in `<paths.build>`. Compatibility files are written in the resolved renderer directory. Detached-process state and logs are written in `<paths.build>` in both cases.

`mdsite clean` deletes the configured build and output directories. It refuses to run while a tracked detached process is alive; run `mdsite stop` first.

### Generated CI workflow (`mdsite prepare github`)

`mdsite prepare github` writes `.github/workflows/deploy.yml` for the current content directory.

## 7. Technology stack

- **CLI**: TypeScript, Node.js standard library, `yaml` for config parsing.
- **Renderer**: Nuxt 4 (Vue 3), Vuetify (Material Design), `@nuxt/content`, Vite.
- **Tests**: Vitest for the CLI; the renderer has its own Vitest and Playwright configs.
- **Build**: `tsc` for the CLI; Nuxt/Vite for the renderer.

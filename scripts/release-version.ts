#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";

const versionArg: string | undefined = process.argv[2];
const validVersionArgPattern = /^(patch|minor|major|(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/;
const scriptDir = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(scriptDir, "..");
const packageJsonPath = resolve(projectRoot, "package.json");
const rendererRoot = resolve(projectRoot, "mdsite-nuxt");

function runCommand(command: string, args: string[], cwd = projectRoot): void {
  const result: SpawnSyncReturns<Buffer> = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  if (result.error !== undefined) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed in ${cwd} (exit ${result.status ?? "unknown"}).`);
  }
}

function gitOutput(args: string[], cwd = projectRoot): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

function preflightRenderer(): string {
  if (gitOutput(["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"]) !== "") {
    throw new Error("Root working tree and submodule must be clean before release.");
  }
  if (gitOutput(["rev-parse", "--show-toplevel"], rendererRoot) !== rendererRoot) {
    throw new Error("Initialize the mdsite-nuxt submodule before release.");
  }
  if (gitOutput(["status", "--porcelain", "--untracked-files=normal"], rendererRoot) !== "") {
    throw new Error("mdsite-nuxt working tree must be clean before release.");
  }
  const branch = gitOutput(["symbolic-ref", "--quiet", "--short", "HEAD"], rendererRoot);
  const configuredUrl = gitOutput(["config", "-f", ".gitmodules", "--get", "submodule.mdsite-nuxt.url"]);
  const pushUrl = gitOutput(["remote", "get-url", "--push", "--all", "origin"], rendererRoot);
  if (configuredUrl !== pushUrl) {
    throw new Error("mdsite-nuxt origin push URL must match the submodule URL used by checkout.");
  }
  const ref = `refs/heads/${branch}`;
  if (gitOutput(["ls-remote", "--heads", configuredUrl, ref], rendererRoot) === "") {
    throw new Error(`mdsite-nuxt remote branch ${branch} must exist before release.`);
  }
  runCommand("git", ["fetch", configuredUrl, ref], rendererRoot);
  runCommand("git", ["merge-base", "--is-ancestor", "FETCH_HEAD", "HEAD"], rendererRoot);
  runCommand("git", ["push", "--dry-run", "origin", `HEAD:${ref}`], rendererRoot);
  return branch;
}

function verifyVersion(directory: string, version: string): void {
  const manifest = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(resolve(directory, "package-lock.json"), "utf8"));
  if (manifest.version !== version || lock.version !== version || lock.packages?.[""]?.version !== version) {
    throw new Error(`Package and lockfile versions do not match ${version} in ${directory}.`);
  }
}

function readPackageVersion(): string {
  const packageJson: { version?: string } = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  if (typeof packageJson.version !== "string") {
    throw new Error("package.json is missing a string version field");
  }
  return packageJson.version;
}

if (process.argv.length !== 3 || versionArg === undefined || !validVersionArgPattern.test(versionArg)) {
  console.error("Usage: npm run release:version -- <patch|minor|major|x.y.z>");
  process.exit(1);
}

try {
const rendererBranch = preflightRenderer();
runCommand("npm", ["version", versionArg, "--no-git-tag-version"]);
const version = readPackageVersion();
runCommand("npm", ["version", version, "--no-git-tag-version", "--allow-same-version"], rendererRoot);
verifyVersion(projectRoot, version);
verifyVersion(rendererRoot, version);
runCommand("npm", ["run", "typecheck"]);
runCommand("npm", ["run", "build"]);
runCommand("npm", ["run", "verify:package"]);

runCommand("git", ["add", "package.json", "package-lock.json"], rendererRoot);
if (gitOutput(["diff", "--cached", "--name-only"], rendererRoot) !== "") {
  runCommand("git", ["commit", "-m", `chore(release): v${version}`, "--", "package.json", "package-lock.json"], rendererRoot);
}
const rendererCommit = gitOutput(["rev-parse", "HEAD"], rendererRoot);
runCommand("git", ["push", "origin", `HEAD:refs/heads/${rendererBranch}`], rendererRoot);
const checkoutUrl = gitOutput(["config", "-f", ".gitmodules", "--get", "submodule.mdsite-nuxt.url"]);
const remoteCommit = gitOutput(["ls-remote", "--heads", checkoutUrl, `refs/heads/${rendererBranch}`], rendererRoot).split(/\s+/)[0];
if (remoteCommit !== rendererCommit) {
  throw new Error("Renderer commit is not available on the configured remote branch; parent release was not published.");
}

runCommand("git", ["add", "package.json", "package-lock.json", "mdsite-nuxt"]);
runCommand("git", ["commit", "-m", `chore(release): v${version}`, "--", "package.json", "package-lock.json", "mdsite-nuxt"]);
runCommand("git", ["tag", "-a", `v${version}`, `-m`, `@life-and-dev/mdsite v${version}`]);

console.log(`\nRelease v${version} prepared. Pushing branch and tag to origin...`);
runCommand("git", ["push", "--follow-tags", "origin", "HEAD:main"]);
} catch (error) {
  console.error(`Release failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

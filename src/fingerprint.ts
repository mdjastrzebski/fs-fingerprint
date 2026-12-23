import { existsSync, type Stats, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import * as nodePath from "node:path";

import { filterGitIgnoredDirs, getGitIgnoredPaths } from "./git.js";
import { calculateContentHash } from "./inputs/content.js";
import { calculateFileHash, calculateFileHashSync } from "./inputs/file.js";
import type { Config, Fingerprint, FingerprintOptions } from "./types.js";
import {
  getInputFiles,
  type GetInputFilesOptions,
  getInputFilesSync,
  getParentPrefix,
  isNegatedPattern,
  mergeHashes,
  mergePaths,
  partitionGitIgnores,
} from "./utils.js";

/**
 * Calculates a deterministic fingerprint hash from filesystem state and content inputs.
 *
 * @param basePath - Root directory to resolve file paths against
 * @param options - Glob patterns, content inputs, and hashing options
 * @returns A fingerprint containing the combined hash and per-file/content details
 */
export async function calculateFingerprint(
  basePath: string,
  options?: FingerprintOptions,
): Promise<Fingerprint> {
  assertBasePathString(basePath);
  let stats: Stats;
  try {
    stats = await stat(basePath);
  } catch (error) {
    throw basePathStatError(basePath, error);
  }
  assertBasePathDirectory(basePath, stats);

  const { hashAlgorithm, contentInputs } = options ?? {};
  const config: Config = {
    basePath,
    hashAlgorithm,
  };

  const globs = resolveGlobs(basePath, options);
  const inputFiles = mergePaths(await Promise.all(globs.map((g) => getInputFiles(basePath, g))));
  const fileHashes = await Promise.all(inputFiles.map((path) => calculateFileHash(path, config)));

  const contentHashes = contentInputs?.map((input) => calculateContentHash(input, config)) ?? [];
  return mergeHashes(fileHashes, contentHashes, config);
}

/**
 * Synchronous version of {@link calculateFingerprint}.
 *
 * @param basePath - Root directory to resolve file paths against
 * @param options - Glob patterns, content inputs, and hashing options
 * @returns A fingerprint containing the combined hash and per-file/content details
 */
export function calculateFingerprintSync(
  basePath: string,
  options?: FingerprintOptions,
): Fingerprint {
  assertBasePathString(basePath);
  let stats: Stats;
  try {
    stats = statSync(basePath);
  } catch (error) {
    throw basePathStatError(basePath, error);
  }
  assertBasePathDirectory(basePath, stats);

  const { hashAlgorithm, contentInputs } = options ?? {};
  const config: Config = {
    basePath,
    hashAlgorithm,
  };

  const globs = resolveGlobs(basePath, options);
  const inputFiles = mergePaths(globs.map((g) => getInputFilesSync(basePath, g)));
  const fileHashes = inputFiles.map((path) => calculateFileHashSync(path, config));

  const contentHashes = contentInputs?.map((input) => calculateContentHash(input, config)) ?? [];
  return mergeHashes(fileHashes, contentHashes, config);
}

function assertBasePathString(basePath: unknown): asserts basePath is string {
  if (typeof basePath !== "string" || basePath === "") {
    throw new TypeError("basePath must be a non-empty string");
  }
}

function basePathStatError(basePath: string, error: unknown): Error {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") {
    return new Error(`basePath does not exist: ${basePath}`, { cause: error });
  }

  return new Error(`Failed to access basePath: ${basePath}`, { cause: error });
}

function assertBasePathDirectory(basePath: string, stats: Stats): void {
  if (!stats.isDirectory()) {
    throw new Error(`basePath is not a directory: ${basePath}`);
  }
}

/**
 * Returns the globs to run. Literal `files` entries that git ignores get globs of their own,
 * so they are included without lifting the same git ignores for the other patterns.
 * If git ignores `basePath` itself, git ignores apply only to patterns that lead outside of it.
 * Negated `files` patterns apply to every glob.
 */
function resolveGlobs(basePath: string, options?: FingerprintOptions): GetInputFilesOptions[] {
  const { files, ignores = [] } = options ?? {};
  const gitIgnores = options?.gitIgnore === false ? [] : getGitIgnores(basePath, files);
  const mainGlob = { files, ignores: [...gitIgnores, ...ignores] };

  const explicitGlobs = partitionGitIgnores(basePath, files, gitIgnores, (dirs) =>
    filterIgnoredDirs(basePath, dirs),
  ).map(({ explicitFiles, remainingGitIgnores }) => ({
    files: [...explicitFiles, ...(files?.filter(isNegatedPattern) ?? [])],
    ignores: [...remainingGitIgnores, ...ignores],
  }));
  const globs: GetInputFilesOptions[] = [mainGlob, ...explicitGlobs];

  if (gitIgnores.length === 0 || filterIgnoredDirs(basePath, ["."]).length === 0) {
    return globs;
  }

  const isOutside = (pattern: string) =>
    !isNegatedPattern(pattern) && getParentPrefix(basePath, pattern) !== "";
  const insideGlob = { files: files?.filter((pattern) => !isOutside(pattern)), ignores };
  // Without outside patterns, `insideGlob` finds everything that the other globs can find
  return files?.some(isOutside) ? [...globs, insideGlob] : [insideGlob];
}

function getGitIgnores(basePath: string, files?: readonly string[]): string[] {
  const hasOutsidePaths =
    files?.some((pattern) => getParentPrefix(basePath, pattern) !== "") ?? false;
  try {
    return getGitIgnoredPaths(basePath, { entireRepo: hasOutsidePaths });
  } catch (error) {
    // `git ls-files` fails deep inside an ignored directory, where git ignores do not apply
    if (isWithoutGit(basePath, error) || (!hasOutsidePaths && isBasePathIgnored(basePath))) {
      return [];
    }
    throw gitIgnoreError(error);
  }
}

function filterIgnoredDirs(basePath: string, dirs: readonly string[]): string[] {
  try {
    return filterGitIgnoredDirs(basePath, dirs);
  } catch (error) {
    // Git cannot check paths beyond a symlink, so their git ignores stay
    if (getGitError(error).message.includes("is beyond a symbolic link")) {
      return [];
    }
    throw gitIgnoreError(error);
  }
}

function isBasePathIgnored(basePath: string): boolean {
  try {
    return filterGitIgnoredDirs(basePath, ["."]).length > 0;
  } catch {
    // The caller reports the error that led here
    return false;
  }
}

/** Whether git is not installed, or there is no git work tree to read ignore rules from. */
function isWithoutGit(basePath: string, error: unknown): boolean {
  const { code, message } = getGitError(error);
  // A missing working directory is reported as `ENOENT` too
  if (code === "ENOENT") {
    return existsSync(nodePath.resolve(basePath));
  }

  // Without the Xcode Command Line Tools, `git` on macOS is a stub that fails with these messages
  if (
    /^(?:xcrun: error: invalid active developer path|xcode-select: \w+: no developer tools were found)/im.test(
      message,
    )
  ) {
    return true;
  }

  // "(or any ...)" tells apart a missing repository from a broken link to one.
  // Bare repositories and `.git` directories have no work tree.
  return /not a git repository \(or any|must be run in a work tree/.test(message);
}

/** Returns the error of the git command, which the errors from `git.ts` wrap. */
function getGitError(error: unknown): NodeJS.ErrnoException {
  return ((error as Error).cause ?? error) as NodeJS.ErrnoException;
}

function gitIgnoreError(error: unknown): Error {
  const gitError = getGitError(error);
  return new Error(
    `Failed to apply git ignores. Set \`gitIgnore: false\` to turn git support off.\n\n${gitError.message}`,
    { cause: gitError },
  );
}

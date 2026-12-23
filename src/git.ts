import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as nodePath from "node:path";
import { escapePath } from "tinyglobby";

export interface GetGitIgnoredPathsOptions {
  entireRepo?: boolean;
}

/**
 * Returns sorted glob patterns for files ignored by the `.gitignore` files of the repository.
 * Personal excludes (`core.excludesFile`, `.git/info/exclude`) are not applied.
 * Uses `git ls-files` to discover ignored paths.
 *
 * @param basePath - Directory to resolve paths against
 * @param options - Set `entireRepo: true` to scan from the git root and rebase paths
 */
export function getGitIgnoredPaths(
  basePath: string,
  { entireRepo }: GetGitIgnoredPathsOptions = {},
): string[] {
  const gitRoot = entireRepo ? getGitRoot(basePath) : undefined;
  const cwd = gitRoot?.realRoot ?? nodePath.resolve(basePath);

  try {
    const output = runGit(
      [
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        // Not `--exclude-standard`, which adds personal excludes that differ between machines
        "--exclude-per-directory=.gitignore",
        "--directory",
      ],
      cwd,
    );

    let result = output.split("\0").filter(Boolean);
    if (gitRoot) {
      const { base, realBase, root, realRoot } = gitRoot;
      // Paths inside `basePath` are relative to its real location, and `../` paths lead
      // through the parents of `basePath` as written. Both are the same without symlinks.
      result = result.flatMap((filePath) => {
        const inside = rebasePath(filePath, realRoot, realBase);
        const outside = rebasePath(filePath, root, base);
        return [
          ...(isParentPath(inside) ? [] : [inside]),
          ...(isParentPath(outside) ? [outside] : []),
        ];
      });
    }
    result = result.map((filePath) => escapePath(filePath));

    return result.sort();
  } catch (error) {
    const message = (error as Error)?.message || "Unknown error";
    throw new Error(`Failed to get git ignored files.\n\n${message}`, {
      cause: error,
    });
  }
}

/**
 * Returns the given directories that git ignore rules cover, including directories whose
 * whole content is matched (`dir/*`) and directories that contain tracked files, but not
 * directories where only subdirectories are matched (`dir/*` with a trailing slash). The
 * repository root is never ignored. A `.gitignore` inside the directory counts only if it
 * ignores everything (`*`), as in Python virtualenvs and tool caches, apart from placeholder
 * files (`!.gitignore`). An allowlist, where a negated rule re-includes a subdirectory
 * (`dir/*` with `!dir/sub/`), does not count.
 *
 * @param basePath - Directory to resolve paths against
 * @param dirs - Literal directory paths, with glob characters escaped
 */
export function filterGitIgnoredDirs(basePath: string, dirs: readonly string[]): string[] {
  try {
    const [rootPath = "", prefix = ""] = runGit(
      ["rev-parse", "--show-toplevel", "--show-prefix"],
      basePath,
    ).split("\n");

    // Paths relative to the repository root, like the rule sources that git reports.
    // The trailing slash makes git match `dir/*` patterns against the directory itself.
    let gitRoot: GitRoot | undefined;
    const toGitPath = (path: string) => {
      if (!isParentPath(path)) {
        return nodePath.posix.join(prefix, path, "/");
      }

      // `../` leads through the parents of `basePath` as written, which can differ from
      // the parents of its real location
      gitRoot ??= getGitRoot(basePath);
      return nodePath.posix.join(".", rebasePath(path, gitRoot.base, gitRoot.root), "/");
    };

    const dirsByGitPath = new Map(dirs.map((dir) => [toGitPath(unescapePath(dir)), dir]));
    // The repository root, and directories outside of the repository, are never ignored
    for (const gitPath of dirsByGitPath.keys()) {
      if (gitPath === "./" || isParentPath(gitPath)) {
        dirsByGitPath.delete(gitPath);
      }
    }
    if (dirsByGitPath.size === 0) {
      return [];
    }

    // Direct subdirectories show which directories are allowlists. Deeper ones do not matter:
    // git cannot re-include anything inside an ignored subdirectory. Without a trailing slash,
    // because their own `.gitignore` files would match otherwise.
    const parentsBySubdir = new Map<string, string>();
    for (const gitPath of dirsByGitPath.keys()) {
      for (const entry of readdirSync(nodePath.join(rootPath, gitPath), { withFileTypes: true })) {
        if (entry.isDirectory()) {
          parentsBySubdir.set(`${gitPath}${entry.name}`, gitPath);
        }
      }
    }

    // A file that does not exist, to tell whether a directory-only rule also covers files
    const toProbePath = (gitPath: string) => `${gitPath}fs-fingerprint-probe`;
    const matches = checkIgnore(rootPath, [
      ...dirsByGitPath.keys(),
      ...[...dirsByGitPath.keys()].map(toProbePath),
      ...parentsBySubdir.keys(),
    ]);
    const matchesByGitPath = new Map(matches.map((match) => [match.gitPath, match]));

    // `--verbose` also reports negated patterns
    const isNegated = ({ pattern }: IgnoreMatch) => pattern.startsWith("!");

    const allowlistGitPaths = new Set(
      matches.filter(isNegated).map(({ gitPath }) => parentsBySubdir.get(gitPath)),
    );

    const isIgnored = (gitPath: string) => {
      let match = matchesByGitPath.get(gitPath);
      // A directory-only rule, such as `dir/*/`, can match the empty child name of `dir/`
      // while it covers only subdirectories. A file inside shows whether files are covered.
      if (match && !isNegated(match) && match.pattern.endsWith("/")) {
        match = matchesByGitPath.get(toProbePath(gitPath));
      }

      // A `.gitignore` inside the directory can match its empty child name, even if it does
      // not ignore all of the content
      return (
        match !== undefined &&
        !isNegated(match) &&
        (!match.source.startsWith(gitPath) ||
          ignoresEverything(nodePath.join(rootPath, match.source)))
      );
    };

    return [...dirsByGitPath]
      .filter(([gitPath]) => isIgnored(gitPath) && !allowlistGitPaths.has(gitPath))
      .map(([, dir]) => dir);
  } catch (error) {
    // Exit code 1 means that no pattern matches
    if ((error as { status?: number | null } | undefined)?.status === 1) {
      return [];
    }

    const message = (error as Error)?.message || "Unknown error";
    throw new Error(`Failed to check git ignored directories.\n\n${message}`, {
      cause: error,
    });
  }
}

interface IgnoreMatch {
  /** The `.gitignore` file that contains the rule, relative to the repository root. */
  source: string;
  pattern: string;
  gitPath: string;
}

/**
 * Returns the `.gitignore` rule that decides about each path, for paths that have one.
 * Throws with exit code 1 if there are none.
 */
function checkIgnore(rootPath: string, gitPaths: readonly string[]): IgnoreMatch[] {
  // A personal exclude that matches a directory hides the repository rules for its content,
  // so git must not load personal excludes at all
  const run = (gitArgs: readonly string[]) => {
    const output = runGit(
      [
        ...gitArgs,
        "-c",
        "core.excludesFile=",
        "check-ignore",
        // Applies the ignore rules even if the directory contains tracked files
        "--no-index",
        "--verbose",
        "--stdin",
        "-z",
      ],
      rootPath,
      gitPaths.join("\0"),
    ).split("\0");

    // Each match is the source file, line number, pattern, and path of the rule
    const matches: IgnoreMatch[] = [];
    for (let i = 0; i + 3 < output.length; i += 4) {
      const [source = "", , pattern = "", gitPath = ""] = output.slice(i, i + 4);
      matches.push({ source, pattern, gitPath });
    }
    return matches;
  };

  const matches = run([]);
  if (matches.every(({ source }) => nodePath.posix.basename(source) === ".gitignore")) {
    return matches;
  }

  // The other source is `.git/info/exclude`, which git has no option to turn off. Use an empty
  // git directory instead, with the repository config for options such as `core.ignoreCase`.
  const gitDir = runGit(["rev-parse", "--git-common-dir"], rootPath).replace(/\r?\n$/, "");
  const configPath = nodePath.resolve(rootPath, gitDir, "config");
  const emptyGitDir = mkdtempSync(nodePath.join(tmpdir(), "fs-fingerprint-"));
  try {
    mkdirSync(nodePath.join(emptyGitDir, "objects"));
    mkdirSync(nodePath.join(emptyGitDir, "refs"));
    writeFileSync(nodePath.join(emptyGitDir, "HEAD"), "ref: refs/heads/main\n");

    return run([
      `--git-dir=${emptyGitDir}`,
      `--work-tree=${rootPath}`,
      "-c",
      `include.path=${configPath}`,
    ]);
  } finally {
    rmSync(emptyGitDir, { recursive: true, force: true });
  }
}

/**
 * Whether a `.gitignore` file ignores all content of its directory: it has a catch-all
 * pattern, such as `*` or `/**`, without a later negated pattern that can lift it. Patterns
 * that re-include only placeholder files, such as `!.gitignore`, do not count: they keep an
 * otherwise empty directory in the repository.
 */
function ignoresEverything(gitignorePath: string): boolean {
  const lines = readFileSync(gitignorePath, "utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);
  const isCatchAll = (line: string) => /^\/?(?:\*\*\/)*\*+ *$/.test(line);

  const isPlaceholder = (line: string) =>
    /^!\/?(?:\*\*\/)*\.(?:gitignore|gitkeep|keep) *$/.test(line);

  const lastDecisive = lines
    .filter((line) => isCatchAll(line) || (line.startsWith("!") && !isPlaceholder(line)))
    .at(-1);
  return lastDecisive !== undefined && isCatchAll(lastDecisive);
}

/**
 * Runs git for the repository that contains `cwd`. Git hooks set variables such as `GIT_DIR`,
 * which would make git treat `cwd` as the repository root and miss parent `.gitignore` files.
 * Error messages are in English, so that callers can tell failures apart.
 */
function runGit(args: readonly string[], cwd: string, input?: string): string {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_PREFIX;
  // These make `git check-ignore` fail
  delete env.GIT_LITERAL_PATHSPECS;
  delete env.GIT_GLOB_PATHSPECS;
  delete env.GIT_NOGLOB_PATHSPECS;
  delete env.GIT_ICASE_PATHSPECS;

  return execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    input,
    // The default limit is 1 MB, which repositories with many ignored files can exceed
    maxBuffer: Infinity,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
}

/** Reverts `escapePath` from tinyglobby. */
export function unescapePath(path: string): string {
  return path.replace(/\\(?=[()[\]{}!*+?@|])/g, "");
}

interface GitRoot {
  /** `basePath` as written, made absolute. */
  base: string;
  /** `base` with symlinks resolved. */
  realBase: string;
  /** Repository root, written through the parents of `base`. */
  root: string;
  /** Repository root with symlinks resolved. */
  realRoot: string;
}

function getGitRoot(basePath: string): GitRoot {
  try {
    const base = nodePath.resolve(basePath);
    const output = runGit(["rev-parse", "--show-cdup"], base).trim();

    // Git reports the way up from the real location of `base`
    const realBase = realpathSync(base);
    const realRoot = nodePath.join(realBase, output, ".");

    return { base, realBase, root: findThroughParents(realRoot, base), realRoot };
  } catch (error) {
    const message = (error as Error)?.message || "Unknown error";
    throw new Error(`Failed to get git root path.\n\n${message}`, {
      cause: error,
    });
  }
}

/**
 * Returns `realPath` written through the closest parent of `path` (or `path` itself) that
 * contains it, so that relative paths between the result and `path` work as written.
 */
function findThroughParents(realPath: string, path: string): string {
  const relativePath = nodePath.relative(realpathSync(path), realPath);
  // An absolute path means that there is no relative one, such as between Windows drives
  if (!nodePath.isAbsolute(relativePath) && relativePath.split(nodePath.sep)[0] !== "..") {
    return nodePath.join(path, relativePath);
  }

  const parentPath = nodePath.dirname(path);
  return parentPath === path ? realPath : findThroughParents(realPath, parentPath);
}

/** Whether a relative POSIX path leads outside of the directory that it starts from. */
function isParentPath(path: string): boolean {
  return path === ".." || path.startsWith("../");
}

/**
 * Rebases a file path from one base directory to another, preserving trailing slashes.
 */
export function rebasePath(path: string, fromBase: string, toBase: string): string {
  const rebasedPath = nodePath
    .relative(toBase, nodePath.join(fromBase, path))
    .split(nodePath.sep)
    .join("/");
  if (path.endsWith("/") && !rebasedPath.endsWith("/")) {
    return `${rebasedPath}/`;
  }

  return rebasedPath;
}

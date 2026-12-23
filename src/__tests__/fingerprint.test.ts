import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { beforeEach, describe, expect, test } from "vitest";

import { findData, findFile } from "../../test-utils/assert.js";
import { formatFingerprint } from "../../test-utils/format.js";
import { createRootDir } from "../../test-utils/fs.js";
import {
  calculateFingerprint,
  calculateFingerprintSync,
  type FingerprintOptions,
  getGitIgnoredPaths,
} from "../index.js";
import { envContent, jsonContent, textContent } from "../inputs/content.js";

const PATHS_TXT = ["file1.txt", "dir/file2.txt", "dir/subdir/file3.txt"];
const PATHS_MD = ["file1.md", "dir/file2.md", "dir/subdir/file3.md"];

const { basePath, prepareRootDir, writePaths, writeFile } = createRootDir("fingerprint-test");

beforeEach(() => {
  prepareRootDir();
});

async function getBasePathErrors(basePath: string): Promise<Error[]> {
  const errors: Error[] = [];
  try {
    calculateFingerprintSync(basePath);
  } catch (error) {
    errors.push(error as Error);
  }
  try {
    await calculateFingerprint(basePath);
  } catch (error) {
    errors.push(error as Error);
  }
  return errors;
}

describe("basePath validation", () => {
  test("throws on empty or non-string basePath", async () => {
    for (const invalid of ["", undefined, 123] as unknown as string[]) {
      const errors = await getBasePathErrors(invalid);
      expect(errors).toHaveLength(2);
      for (const error of errors) {
        expect(error).toBeInstanceOf(TypeError);
        expect(error.message).toBe("basePath must be a non-empty string");
      }
    }
  });

  test("throws on non-existent basePath", async () => {
    const missing = path.join(basePath, "does-not-exist");
    const errors = await getBasePathErrors(missing);
    expect(errors).toHaveLength(2);
    for (const error of errors) {
      expect(error.message).toBe(`basePath does not exist: ${missing}`);
      expect((error.cause as NodeJS.ErrnoException).code).toBe("ENOENT");
    }
  });

  test("throws on basePath nested under a file", async () => {
    writePaths(["file.txt"]);
    const nested = path.join(basePath, "file.txt", "nested");
    const errors = await getBasePathErrors(nested);
    expect(errors).toHaveLength(2);
    for (const error of errors) {
      expect(error.message).toBe(`basePath does not exist: ${nested}`);
    }
  });

  test("throws when basePath is a file", async () => {
    writePaths(["file.txt"]);
    const filePath = path.join(basePath, "file.txt");
    const errors = await getBasePathErrors(filePath);
    expect(errors).toHaveLength(2);
    for (const error of errors) {
      expect(error.message).toBe(`basePath is not a directory: ${filePath}`);
    }
  });

  // EACCES cannot be triggered via chmod on Windows (only toggles read-only) or as root (bypasses checks)
  const canRevokeAccess = process.platform !== "win32" && process.getuid?.() !== 0;
  test.runIf(canRevokeAccess)("throws on inaccessible basePath", async () => {
    writePaths(["locked/inner/file.txt"]);
    const lockedPath = path.join(basePath, "locked");
    const innerPath = path.join(lockedPath, "inner");
    fs.chmodSync(lockedPath, 0o000);
    try {
      const errors = await getBasePathErrors(innerPath);
      expect(errors).toHaveLength(2);
      for (const error of errors) {
        expect(error.message).toBe(`Failed to access basePath: ${innerPath}`);
        expect((error.cause as NodeJS.ErrnoException).code).toBe("EACCES");
      }
    } finally {
      fs.chmodSync(lockedPath, 0o755);
    }
  });
});

describe("calculateFingerprint", () => {
  test("supports files and directories", async () => {
    writePaths(["file-1.txt", "dir-1/file-2.txt", "dir-2/nested/file-3.txt"]);

    const fingerprint = await calculateFingerprint(basePath);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: b2ecd14046c04602378fbac3a04a2ec0408f4db0
      Files:
      - dir-1/file-2.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir-2/nested/file-3.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - file-1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      Content:
      "
    `);

    expect(findFile(fingerprint, "file-1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-1/file-2.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-2/nested/file-3.txt")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("ignores trailing slash in file patterns", async () => {
    writePaths(["file-1.txt"]);

    const options: FingerprintOptions = { files: ["file-1.txt/"] };
    const fingerprint = await calculateFingerprint(basePath, options);
    expect(fingerprint.files.map((file) => file.path)).toEqual(["file-1.txt"]);
    expect(calculateFingerprintSync(basePath, options)).toEqual(fingerprint);
  });

  test("supports content inputs", async () => {
    const options: FingerprintOptions = {
      contentInputs: [
        textContent("test-content-1", "Hello, world!"),
        textContent("test-content-2", "Lorem ipsum"),
      ],
    };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: d0ea126b88b40478b2683d693b535fc623ed1385
      Files:
      Content:
      - test-content-1 - 943a702d06f34599aee1f8da8ef9f7296031d699
      - test-content-2 - 94912be8b3fb47d4161ea50e5948c6296af6ca05
      "
    `);

    expect(findData(fingerprint, "test-content-1")).toBeTruthy();
    expect(findData(fingerprint, "test-content-2")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("returns same hash for equal contentInputs", async () => {
    process.env.TEST_ENV_1 = "value1";
    process.env.TEST_ENV_2 = "value2";

    const contents1 = [
      textContent("content-1", "Hello, world!"),
      jsonContent("json-1", { foo: "bar", baz: 123 }),
      envContent("env-1", ["TEST_ENV_1", "TEST_ENV_2"]),
    ];

    const contents2 = [
      envContent("env-1", ["TEST_ENV_1", "TEST_ENV_2"]),
      jsonContent("json-1", { foo: "bar", baz: 123 }),
      textContent("content-1", "Hello, world!"),
    ];

    const fingerprint1 = await calculateFingerprint(basePath, { contentInputs: contents1 });
    expect(formatFingerprint(fingerprint1)).toMatchInlineSnapshot(`
      "Hash: 1fd8ed3ee973eab60b588ae14eb33cee949cd52b
      Files:
      Content:
      - content-1 - 943a702d06f34599aee1f8da8ef9f7296031d699
      - env-1 - 1c93d4a1173659eeb47f774df05fce7a90c47a56
      - json-1 - 7391dce2d9080f78b92f62bb43b308a2f073b0e5
      "
    `);

    const fingerprint2 = await calculateFingerprint(basePath, { contentInputs: contents2 });
    expect(fingerprint1).toEqual(fingerprint2);

    const fingerprintSync1 = calculateFingerprintSync(basePath, { contentInputs: contents1 });
    expect(fingerprintSync1).toEqual(fingerprint1);
    const fingerprintSync2 = calculateFingerprintSync(basePath, { contentInputs: contents2 });
    expect(fingerprintSync2).toEqual(fingerprint1);

    delete process.env.TEST_ENV_1;
    delete process.env.TEST_ENV_2;
  });

  test("supports json inputs", async () => {
    const options: FingerprintOptions = {
      contentInputs: [
        jsonContent("test-json-1", { foo: "bar", baz: 123 }),
        jsonContent("test-json-2", ["Hello", 123, null, { foo: "bar" }, ["nested", "array"]]),
        jsonContent("test-json-3", "Hello, world!"),
        jsonContent("test-json-4", 123),
        jsonContent("test-json-5", true),
        jsonContent("test-json-6", false),
        jsonContent("test-json-7", null),
        jsonContent("test-json-8", undefined),
      ],
    };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: 94c38b3e91afbd7723b623ef3778364015b2031d
      Files:
      Content:
      - test-json-1 - 7391dce2d9080f78b92f62bb43b308a2f073b0e5
      - test-json-2 - d055f20cb008001f5d37a94456391aecf0b1e724
      - test-json-3 - bea2c9d7fd040292e0424938af39f7d6334e8d8a
      - test-json-4 - 40bd001563085fc35165329ea1ff5c5ecbdbbeef
      - test-json-5 - 5ffe533b830f08a0326348a9160afafc8ada44db
      - test-json-6 - 7cb6efb98ba5972a9b5090dc2e517fe14d12cb04
      - test-json-7 - 2be88ca4242c76e8253ac62474851065032d6833
      - test-json-8 - fd4fceaeaaaee7126a8ab895b8ac0ca73d18d54b
      "
      `);

    expect(findData(fingerprint, "test-json-1")).toBeTruthy();
    expect(findData(fingerprint, "test-json-2")).toBeTruthy();
    expect(findData(fingerprint, "test-json-3")).toBeTruthy();
    expect(findData(fingerprint, "test-json-4")).toBeTruthy();
    expect(findData(fingerprint, "test-json-5")).toBeTruthy();
    expect(findData(fingerprint, "test-json-6")).toBeTruthy();
    expect(findData(fingerprint, "test-json-7")).toBeTruthy();
    expect(findData(fingerprint, "test-json-8")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("supports file patterns", async () => {
    writePaths(["file-0.txt", "file-1.txt", "dir-1/file-2.txt", "dir-2/nested/file-3.txt"]);

    const options: FingerprintOptions = {
      files: ["file-1.txt", "dir-1/file-2.txt", "dir-2/", "non-existent.txt", "non-existent-dir/"],
    };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: b2ecd14046c04602378fbac3a04a2ec0408f4db0
      Files:
      - dir-1/file-2.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir-2/nested/file-3.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - file-1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      Content:
      "
    `);

    expect(findFile(fingerprint, "file-1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-1/file-2.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-2/nested/file-3.txt")).toBeTruthy();

    expect(findFile(fingerprint, "file-0.txt")).toBeNull();
    expect(findFile(fingerprint, "non-existent.txt")).toBeNull();
    expect(findFile(fingerprint, "non-existent-dir")).toBeNull();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test('supports "ignores" patterns', async () => {
    writePaths([
      "file-1.txt",
      "file-2.md",
      "dir-1/file-3.txt",
      "dir-1/file-4.md",
      "dir-2/nested/file-5.txt",
      "dir-2/nested/file-6.md",
      "dir-3/file-7.txt",
    ]);

    const options: FingerprintOptions = {
      ignores: ["**/*.md", "dir-1"],
    };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: c18e6d8402009e2e2213ce0d1f845435703e6411
      Files:
      - dir-2/nested/file-5.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir-3/file-7.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - file-1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      Content:
      "
    `);

    expect(findFile(fingerprint, "file-1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-2/nested/file-5.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-3/file-7.txt")).toBeTruthy();

    expect(findFile(fingerprint, "file-2.md")).toBeNull();
    expect(findFile(fingerprint, "dir-1/file-3.txt")).toBeNull();
    expect(findFile(fingerprint, "dir-1/file-4.md")).toBeNull();
    expect(findFile(fingerprint, "dir-2/nested/file-6.md")).toBeNull();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("supports both files and ignores patterns", async () => {
    writePaths([
      "file-1.txt",
      "file-2.md",
      "dir-1/file-3.txt",
      "dir-1/file-4.md",
      "dir-2/file-5.txt",
      "dir-2/nested/file-6.txt",
      "dir-2/nested/file-7.md",
      "dir-3/file-8.txt",
    ]);

    const options: FingerprintOptions = {
      files: ["file-1.txt", "dir-1/", "dir-2"],
      ignores: ["**/*.md", "dir-2/nested"],
    };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: 1cb4f6d53cae1ab8068780c4e64cd4db9eabed45
      Files:
      - dir-1/file-3.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir-2/file-5.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - file-1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      Content:
      "
    `);

    expect(findFile(fingerprint, "file-1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-1/file-3.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-2/file-5.txt")).toBeTruthy();

    expect(findFile(fingerprint, "file-2.md")).toBeNull();
    expect(findFile(fingerprint, "dir-1/file-4.md")).toBeNull();
    expect(findFile(fingerprint, "dir-2/nested/file-6.md")).toBeNull();
    expect(findFile(fingerprint, "dir-3/file-8.txt")).toBeNull();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("supports both files, ignores patterns, and .gitignore", async () => {
    writePaths([
      "file-1.txt",
      "file-2.md",
      "dir-1/file-3.txt",
      "dir-1/file-4.md",
      "dir-2/file-5.txt",
      "dir-2/nested/file-6.txt",
      "dir-2/nested/file-7.md",
      "dir-3/file-8.txt",
    ]);

    writeFile(".gitignore", "dir-2/nested");
    execSync("git init", { cwd: basePath });

    const options: FingerprintOptions = {
      files: ["file-1.txt", "dir-1/", "dir-2"],
      ignores: ["**/*.md"],
      gitIgnore: true,
    };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: 1cb4f6d53cae1ab8068780c4e64cd4db9eabed45
      Files:
      - dir-1/file-3.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir-2/file-5.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - file-1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      Content:
      "
    `);

    expect(findFile(fingerprint, "file-1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-1/file-3.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-2/file-5.txt")).toBeTruthy();

    expect(findFile(fingerprint, "file-2.md")).toBeNull();
    expect(findFile(fingerprint, "dir-1/file-4.md")).toBeNull();
    expect(findFile(fingerprint, "dir-2/nested/file-6.md")).toBeNull();
    expect(findFile(fingerprint, "dir-3/file-8.txt")).toBeNull();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);

    const gitIgnores = getGitIgnoredPaths(basePath);
    expect(gitIgnores).toMatchInlineSnapshot(`
      [
        "dir-2/nested/",
      ]
    `);
  });

  test("excludes git-ignored files by default", async () => {
    writePaths(["file-1.txt", "node_modules/.cache/file-2.txt", ".turbo/file-3.txt"]);
    writeFile(".gitignore", "node_modules\n.turbo");
    execSync("git init", { cwd: basePath });

    const fingerprint = await calculateFingerprint(basePath);
    expect(findFile(fingerprint, "file-1.txt")).toBeTruthy();
    expect(findFile(fingerprint, ".gitignore")).toBeTruthy();
    expect(findFile(fingerprint, "node_modules/.cache/file-2.txt")).toBeNull();
    expect(findFile(fingerprint, ".turbo/file-3.txt")).toBeNull();

    const fingerprintSync = calculateFingerprintSync(basePath);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("includes git-ignored files when gitIgnore is false", async () => {
    writePaths(["file-1.txt", "node_modules/.cache/file-2.txt", ".turbo/file-3.txt"]);
    writeFile(".gitignore", "node_modules\n.turbo");
    execSync("git init", { cwd: basePath });

    const options: FingerprintOptions = { gitIgnore: false };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(findFile(fingerprint, "file-1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "node_modules/.cache/file-2.txt")).toBeTruthy();
    expect(findFile(fingerprint, ".turbo/file-3.txt")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("includes git-ignored files listed explicitly in files", async () => {
    writePaths([
      "src/file-1.txt",
      ".env.local",
      "node_modules/pkg-a/index.js",
      "node_modules/pkg-a/index.md",
      "node_modules/pkg-b/index.js",
      "android/app/file-2.txt",
      "android/build/file-3.txt",
    ]);
    writeFile(".gitignore", "node_modules\n.env.local\nandroid/build");
    execSync("git init", { cwd: basePath });

    const options: FingerprintOptions = {
      files: ["**", "node_modules/pkg-a/", ".env.local", "android/"],
      ignores: ["**/*.md"],
    };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(fingerprint.files.map((file) => file.path)).toEqual([
      ".env.local",
      ".gitignore",
      "android/app/file-2.txt",
      "node_modules/pkg-a/index.js",
      "src/file-1.txt",
    ]);

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test.each([
    { name: "dir/", gitIgnore: "dist/", tracked: false },
    { name: "dir/ with a tracked file", gitIgnore: "dist/", tracked: true },
    { name: "dir/*", gitIgnore: "dist/*", tracked: false },
    { name: "dir/* with a tracked file", gitIgnore: "dist/*", tracked: true },
    { name: "dir/* with a negated file", gitIgnore: "dist/*\n!dist/keep", tracked: false },
  ])("includes all files of an explicitly listed directory ignored by $name", async (params) => {
    writePaths(["src/file-1.txt", "dist/keep", "dist/x.js", "dist/sub/y.js", "dist/sub/y.md"]);
    writeFile(".gitignore", params.gitIgnore);
    execSync("git init", { cwd: basePath });
    if (params.tracked) {
      execSync("git add -f dist/keep", { cwd: basePath });
    }

    const options: FingerprintOptions = { files: ["dist/"], ignores: ["**/*.md"] };
    const expectedPaths = ["dist/keep", "dist/sub/y.js", "dist/x.js"];

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(fingerprint.files.map((file) => file.path)).toEqual(expectedPaths);

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);

    const outsideFingerprint = await calculateFingerprint(path.join(basePath, "src"), {
      files: ["../dist"],
      ignores: ["../**/*.md"],
    });
    expect(outsideFingerprint.files.map((file) => file.path)).toEqual(
      expectedPaths.map((filePath) => `../${filePath}`),
    );
  });

  test("excludes git-ignored files in an explicitly listed directory that is not ignored", async () => {
    // Git lists a directory as ignored when all its files are ignored
    writePaths(["android/build/file-1.txt", "logs/file-2.log"]);
    writeFile(".gitignore", "android/build\n*.log");
    execSync("git init", { cwd: basePath });

    const options: FingerprintOptions = { files: ["android/", "logs/"] };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(fingerprint.files).toEqual([]);

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test.each([
    { name: "only git-ignored files", regularFiles: [] },
    { name: "a regular file", regularFiles: ["android/main.txt"] },
  ])("lifts git ignores only for the listed paths in a directory with $name", async (params) => {
    writePaths(["android/build/keep.txt", "android/build/x.txt", ...params.regularFiles]);
    writeFile(".gitignore", "android/build");
    execSync("git init", { cwd: basePath });

    const options: FingerprintOptions = { files: ["android/", "android/build/keep.txt"] };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(fingerprint.files.map((file) => file.path)).toEqual([
      "android/build/keep.txt",
      ...params.regularFiles,
    ]);

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test.each([
    { name: "of its own", gitIgnore: "" },
    { name: "of its own and a negated parent rule", gitIgnore: "cov*\n!cov/" },
  ])("keeps git ignores in an explicitly listed directory with rules $name", async (params) => {
    writePaths(["cov/secret.env", "cov/a.js", "cov/sub/secret.env", "cov/sub/b.js"]);
    writeFile(".gitignore", params.gitIgnore);
    writeFile("cov/.gitignore", "*\n!*.js\n!sub/");
    writeFile("cov/sub/.gitignore", "*\n!*.js");
    execSync("git init", { cwd: basePath });

    const options: FingerprintOptions = { files: ["cov"] };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(fingerprint.files.map((file) => file.path)).toEqual(["cov/a.js", "cov/sub/b.js"]);

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test.each(["pk/*/", "pk/**/"])(
    "keeps git ignores in a directory with the subdirectories-only rule `%s`",
    async (rule) => {
      writePaths(["pk/main.js", "pk/x.log", "pk/.env", "pk/gen/g.js", "src/1.txt"]);
      writeFile(".gitignore", `${rule}\n*.log\n.env`);
      execSync("git init", { cwd: basePath });

      const cases = [
        { dirPath: ".", files: ["pk/"], expectedPath: "pk/main.js" },
        { dirPath: "src", files: ["../pk"], expectedPath: "../pk/main.js" },
        { dirPath: "pk", files: undefined, expectedPath: "main.js" },
      ];
      for (const { dirPath, files, expectedPath } of cases) {
        const cwd = path.join(basePath, dirPath);

        const fingerprint = await calculateFingerprint(cwd, { files });
        expect(fingerprint.files.map((file) => file.path)).toEqual([expectedPath]);

        const fingerprintSync = calculateFingerprintSync(cwd, { files });
        expect(fingerprintSync).toEqual(fingerprint);
      }
    },
  );

  test.each([
    { name: "no parent rule", gitIgnore: "", tracked: false },
    { name: "a tracked file", gitIgnore: "", tracked: true },
    { name: "a parent `dir/*` rule", gitIgnore: "venv/*", tracked: false },
    { name: "a re-included `.gitignore`", gitIgnore: "", tracked: false, own: "*\n!.gitignore\n" },
  ])("includes all files of a directory that ignores itself, with $name", async (params) => {
    writePaths(["venv/x.js", "venv/lib/y.js", "src/file-1.txt"]);
    writeFile(".gitignore", params.gitIgnore);
    writeFile("venv/.gitignore", params.own ?? "*\n");
    execSync("git init", { cwd: basePath });
    if (params.tracked) {
      execSync("git add -f venv/x.js", { cwd: basePath });
    }

    const cases = [
      { dirPath: ".", files: ["venv/"], prefix: "venv/" },
      { dirPath: "src", files: ["../venv"], prefix: "../venv/" },
      { dirPath: "venv", files: undefined, prefix: "" },
    ];
    for (const { dirPath, files, prefix } of cases) {
      const cwd = path.join(basePath, dirPath);

      const fingerprint = await calculateFingerprint(cwd, { files });
      expect(fingerprint.files.map((file) => file.path)).toEqual(
        [".gitignore", "lib/y.js", "x.js"].map((filePath) => `${prefix}${filePath}`),
      );

      const fingerprintSync = calculateFingerprintSync(cwd, { files });
      expect(fingerprintSync).toEqual(fingerprint);
    }

    // Glob patterns still do not match it
    const globFingerprint = await calculateFingerprint(basePath, { files: ["**/y.js"] });
    expect(globFingerprint.files).toEqual([]);
  });

  test.each([
    { name: "a trailing slash", gitIgnore: "packages/*\n!packages/a/\nnode_modules" },
    { name: "no trailing slash", gitIgnore: "packages/*\n!packages/a\nnode_modules" },
  ])("keeps git ignores in a directory with an allowlist rule with $name", async (params) => {
    writePaths(["packages/a/i.js", "packages/a/node_modules/x.js", "packages/b/z.js", "src/1.txt"]);
    writeFile(".gitignore", params.gitIgnore);
    execSync("git init", { cwd: basePath });

    const cases = [
      { dirPath: ".", files: ["packages/"], expectedPath: "packages/a/i.js" },
      { dirPath: "src", files: ["../packages"], expectedPath: "../packages/a/i.js" },
      { dirPath: "packages", files: undefined, expectedPath: "a/i.js" },
    ];
    for (const { dirPath, files, expectedPath } of cases) {
      const cwd = path.join(basePath, dirPath);

      const fingerprint = await calculateFingerprint(cwd, { files });
      expect(fingerprint.files.map((file) => file.path)).toEqual([expectedPath]);

      const fingerprintSync = calculateFingerprintSync(cwd, { files });
      expect(fingerprintSync).toEqual(fingerprint);
    }

    // An ignored directory next to the re-included one is still included when listed
    const ignoredFingerprint = await calculateFingerprint(basePath, { files: ["packages/b/"] });
    expect(ignoredFingerprint.files.map((file) => file.path)).toEqual(["packages/b/z.js"]);
  });

  test('includes git-ignored files listed explicitly outside of "basePath"', async () => {
    writePaths(["pkg/a/file-1.txt", "node_modules/pkg-a/index.js", "node_modules/pkg-b/index.js"]);
    writeFile(".gitignore", "node_modules");
    execSync("git init", { cwd: basePath });

    const options: FingerprintOptions = { files: ["**", "../../node_modules/pkg-a/"] };

    const packagePath = path.join(basePath, "pkg/a");
    const fingerprint = await calculateFingerprint(packagePath, options);
    expect(fingerprint.files.map((file) => file.path)).toEqual([
      "../../node_modules/pkg-a/index.js",
      "file-1.txt",
    ]);

    const fingerprintSync = calculateFingerprintSync(packagePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("includes git-ignored files listed as absolute or `../` paths", async () => {
    writePaths(["pkg/file-1.txt", "pkg/.env", "pkg/dist/x.js", "node_modules/pkg-a/index.js"]);
    writeFile(".gitignore", "node_modules\n.env\npkg/dist/*");
    execSync("git init", { cwd: basePath });

    const packagePath = path.join(basePath, "pkg");
    // Glob patterns use forward slashes, also on Windows
    const root = basePath.split(path.sep).join("/");
    const cases = [
      { files: [`${root}/pkg/.env`], expectedPaths: [".env"] },
      { files: ["../pkg/.env"], expectedPaths: [".env"] },
      { files: ["./../pkg/dist/"], expectedPaths: ["dist/x.js"] },
      { files: [`${root}/pkg/dist`], expectedPaths: ["dist/x.js"] },
      { files: [`${root}/node_modules/pkg-a`], expectedPaths: ["../node_modules/pkg-a/index.js"] },
    ];

    for (const { files, expectedPaths } of cases) {
      const options: FingerprintOptions = { files: [...files, "../pkg/file-1.txt"] };

      const fingerprint = await calculateFingerprint(packagePath, options);
      expect(fingerprint.files.map((file) => file.path)).toEqual(
        [...expectedPaths, "file-1.txt"].sort(),
      );

      const fingerprintSync = calculateFingerprintSync(packagePath, options);
      expect(fingerprintSync).toEqual(fingerprint);
    }

    const rootFingerprint = await calculateFingerprint(basePath, {
      files: [`${root}/node_modules/pkg-a`],
    });
    expect(rootFingerprint.files.map((file) => file.path)).toEqual(["node_modules/pkg-a/index.js"]);
  });

  test('excludes git-ignored files outside of "basePath" in any path form', async () => {
    writePaths(["proj/file-1.txt", "lib/file-2.txt", "lib/node_modules/x.js"]);
    writeFile(".gitignore", "node_modules");
    execSync("git init", { cwd: basePath });

    const packagePath = path.join(basePath, "proj");
    // Glob patterns use forward slashes, also on Windows
    const root = basePath.split(path.sep).join("/");
    const patterns = [
      "../lib",
      "./../lib",
      "missing/../../lib",
      "../proj/../lib",
      `${root}/lib`,
      `${root}/lib/**`,
    ];

    for (const pattern of patterns) {
      const options: FingerprintOptions = { files: [pattern] };

      const fingerprint = await calculateFingerprint(packagePath, options);
      expect(fingerprint.files.map((file) => file.path)).toEqual(["../lib/file-2.txt"]);

      const fingerprintSync = calculateFingerprintSync(packagePath, options);
      expect(fingerprintSync).toEqual(fingerprint);
    }
  });

  test("applies negated patterns to git-ignored files listed explicitly in files", async () => {
    writePaths([
      "pkg/file-1.txt",
      "node_modules/pkg-a/index.js",
      "node_modules/pkg-a/dist/x.js",
      "dist/y.js",
      "dist/sub/z.js",
    ]);
    writeFile(".gitignore", "node_modules\ndist/");
    execSync("git init", { cwd: basePath });

    const cases = [
      {
        dirPath: ".",
        files: ["**", "node_modules/pkg-a", "!node_modules/pkg-a/dist"],
        expectedPaths: [".gitignore", "node_modules/pkg-a/index.js", "pkg/file-1.txt"],
      },
      {
        dirPath: ".",
        files: ["node_modules/pkg-a/index.js", "!node_modules/pkg-a/index.js"],
        expectedPaths: [],
      },
      {
        dirPath: "pkg",
        files: ["**", "../node_modules/pkg-a", "!../node_modules/pkg-a/dist"],
        expectedPaths: ["../node_modules/pkg-a/index.js", "file-1.txt"],
      },
      // "basePath" is git-ignored
      { dirPath: "dist", files: ["**", "!sub"], expectedPaths: ["y.js"] },
      {
        dirPath: "dist",
        files: ["**", "../node_modules/pkg-a", "!sub", "!../node_modules/pkg-a/dist"],
        expectedPaths: ["../node_modules/pkg-a/index.js", "y.js"],
      },
    ];

    for (const { dirPath, files, expectedPaths } of cases) {
      const options: FingerprintOptions = { files };

      const fingerprint = await calculateFingerprint(path.join(basePath, dirPath), options);
      expect(fingerprint.files.map((file) => file.path)).toEqual(expectedPaths);

      const fingerprintSync = calculateFingerprintSync(path.join(basePath, dirPath), options);
      expect(fingerprintSync).toEqual(fingerprint);
    }
  });

  test("does not include git-ignored files matched only by glob patterns", async () => {
    writePaths(["src/file-1.txt", "node_modules/pkg-a/index.js"]);
    writeFile(".gitignore", "node_modules");
    execSync("git init", { cwd: basePath });

    const options: FingerprintOptions = { files: ["src/", "node_modules/pkg-*/"] };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(fingerprint.files.map((file) => file.path)).toEqual(["src/file-1.txt"]);

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test.each([
    { name: "dir/", gitIgnore: "dist/", tracked: false },
    { name: "dir/ with a tracked file", gitIgnore: "dist/", tracked: true },
    { name: "dir/*", gitIgnore: "dist/*", tracked: false },
    { name: "dir/* with a negated file", gitIgnore: "dist/*\n!dist/keep", tracked: false },
  ])('includes all files when "basePath" is ignored by $name', async (params) => {
    writePaths(["dist/keep", "dist/x.log", "dist/sub/y.js", "logs/z.log", "src/file-1.txt"]);
    writeFile(".gitignore", `${params.gitIgnore}\n*.log`);
    execSync("git init", { cwd: basePath });
    if (params.tracked) {
      execSync("git add -f dist/keep", { cwd: basePath });
    }

    const distPath = path.join(basePath, "dist");
    const cases = [
      { files: undefined, expectedPaths: ["keep", "sub/y.js", "x.log"] },
      { files: ["x.log"], expectedPaths: ["x.log"] },
      // Git ignores still apply outside of "basePath"
      {
        files: ["**", "../logs", "../src/*"],
        expectedPaths: ["../src/file-1.txt", "keep", "sub/y.js", "x.log"],
      },
    ];

    for (const { files, expectedPaths } of cases) {
      const options: FingerprintOptions = { files: files && [...files, "../logs/*"] };

      const fingerprint = await calculateFingerprint(distPath, options);
      expect(fingerprint.files.map((file) => file.path)).toEqual(expectedPaths);

      const fingerprintSync = calculateFingerprintSync(distPath, options);
      expect(fingerprintSync).toEqual(fingerprint);
    }
  });

  test("gives the same result with personal git excludes for ignored directories", async () => {
    writePaths([".vscode/settings.json", ".vscode/x.json", ".venv/lib/a.py", "src/file-1.txt"]);
    writeFile(".gitignore", ".vscode/*\n!.vscode/settings.json");
    writeFile(".venv/.gitignore", "*");
    execSync("git init", { cwd: basePath });

    const venvPath = path.join(basePath, ".venv");
    const options: FingerprintOptions = { files: [".vscode/", ".venv/"] };
    const expected = await calculateFingerprint(basePath, options);
    const expectedVenv = await calculateFingerprint(venvPath);
    expect(expected.files.map((file) => file.path)).toEqual([
      ".venv/.gitignore",
      ".venv/lib/a.py",
      ".vscode/settings.json",
      ".vscode/x.json",
    ]);
    expect(expectedVenv.files.map((file) => file.path)).toEqual([".gitignore", "lib/a.py"]);

    writeFile(".git/info/exclude", ".vscode/\n.venv/\n");
    expect(await calculateFingerprint(basePath, options)).toEqual(expected);
    expect(calculateFingerprintSync(basePath, options)).toEqual(expected);
    expect(await calculateFingerprint(venvPath)).toEqual(expectedVenv);
    expect(calculateFingerprintSync(venvPath)).toEqual(expectedVenv);
  });

  test.each(["dist/sub", "dist/sub/deep"])(
    'includes all files when "basePath" is %s inside an ignored directory',
    async (dirPath) => {
      writePaths([`${dirPath}/x.log`, "src/file-1.txt"]);
      writeFile(".gitignore", "dist/\n*.log");
      execSync("git init", { cwd: basePath });

      const root = path.relative(path.join(basePath, dirPath), basePath).split(path.sep).join("/");
      const options: FingerprintOptions = { files: ["**", `${root}/src`] };

      const fingerprint = await calculateFingerprint(path.join(basePath, dirPath), options);
      expect(fingerprint.files.map((file) => file.path)).toEqual([
        `${root}/src/file-1.txt`,
        "x.log",
      ]);

      const fingerprintSync = calculateFingerprintSync(path.join(basePath, dirPath), options);
      expect(fingerprintSync).toEqual(fingerprint);
    },
  );

  test.each([
    { name: "a `*` rule at the repository root", dirPath: ".", gitIgnore: "*\n!*/\n!*.js" },
    { name: "its own `.gitignore`", dirPath: "pkg", gitIgnore: "*\n!*.js" },
  ])('keeps git ignores when "basePath" is covered only by $name', async (params) => {
    const dirPath = path.join(basePath, params.dirPath);
    writePaths([`${params.dirPath}/index.js`, `${params.dirPath}/x.log`]);
    writeFile(`${params.dirPath}/.gitignore`, params.gitIgnore);
    execSync("git init", { cwd: basePath });

    const fingerprint = await calculateFingerprint(dirPath);
    expect(fingerprint.files.map((file) => file.path)).toEqual(["index.js"]);

    const fingerprintSync = calculateFingerprintSync(dirPath);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test('excludes always ignored entries in any path form outside of "basePath"', async () => {
    writePaths([
      "file.txt",
      ".DS_Store",
      "other/Thumbs.db",
      "other/.git",
      "other/file.txt",
      "apps/pkg/file.txt",
    ]);
    execSync("git init", { cwd: basePath });

    const packagePath = path.join(basePath, "apps/pkg");
    // Glob patterns use forward slashes, also on Windows
    const root = basePath.split(path.sep).join("/");
    // Files inside "basePath" need their own entry, as `../` patterns do not match them
    const expectedPaths = ["../../file.txt", "../../other/file.txt", "file.txt"];
    const cases = [
      ["../..", "."],
      ["../../", "."],
      ["./../../", "."],
      ["./../../**", "."],
      [root, "."],
      [`${root}/**`, "."],
      ["../../apps/..", "."],
      // The `..` segments cannot be read from this pattern
      ["../../file.txt", "@(..)/@(..)/**", "."],
    ];

    for (const files of cases) {
      const fingerprint = await calculateFingerprint(packagePath, { files });
      expect(fingerprint.files.map((file) => file.path)).toEqual(expectedPaths);

      const fingerprintSync = calculateFingerprintSync(packagePath, { files });
      expect(fingerprintSync).toEqual(fingerprint);
    }

    // Git fails on the invalid `.git` file of "other"
    const parentFingerprint = await calculateFingerprint(path.join(basePath, "other"), {
      files: [".."],
      gitIgnore: false,
    });
    expect(parentFingerprint.files.map((file) => file.path)).toEqual([
      "../apps/pkg/file.txt",
      "../file.txt",
    ]);
  });

  test("includes explicitly listed files inside a git-ignored symlink", async () => {
    writePaths(["repo/a.txt", "shared/pkg-a/index.js", "shared/pkg-b/index.js"]);
    writeFile("repo/.gitignore", "node_modules");
    const repoPath = path.join(basePath, "repo");
    execSync("git init", { cwd: repoPath });
    fs.symlinkSync(path.join(basePath, "shared"), path.join(repoPath, "node_modules"), "junction");

    const options: FingerprintOptions = { files: ["**", "node_modules/pkg-a/"] };

    const fingerprint = await calculateFingerprint(repoPath, options);
    expect(fingerprint.files.map((file) => file.path)).toEqual([
      ".gitignore",
      "a.txt",
      "node_modules/pkg-a/index.js",
    ]);

    const fingerprintSync = calculateFingerprintSync(repoPath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("follows symlinks", async () => {
    writePaths(["file1.txt", "dir-1/"]);
    fs.symlinkSync(
      path.join(basePath, "file1.txt"),
      path.join(basePath, "dir-1", "file-link1.txt"),
    );

    const options: FingerprintOptions = {
      files: ["dir-1/file-link1.txt"],
    };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: 4e8e0ad25176ea41bb7a701b9619a044a27b50da
      Files:
      - dir-1/file-link1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      Content:
      "
    `);

    expect(findFile(fingerprint, "dir-1/file-link1.txt")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("handles null hashing algorithm", async () => {
    writePaths(["file-1.txt", "dir-1/file-2.txt", "dir-2/nested/file-3.txt"]);

    const options: FingerprintOptions = {
      hashAlgorithm: "null",
    };

    const fingerprint = await calculateFingerprint(basePath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: (null)
      Files:
      - dir-1/file-2.txt - (null)
      - dir-2/nested/file-3.txt - (null)
      - file-1.txt - (null)
      Content:
      "
    `);

    expect(findFile(fingerprint, "file-1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-1/file-2.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir-2/nested/file-3.txt")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test('handles "files" outside of "basePath" (e.g. "..")', async () => {
    writePaths(PATHS_TXT.map((p) => path.join("pkg/a", p)));
    writePaths(PATHS_TXT.map((p) => path.join("pkg/b", p)));
    writePaths(["root-file.txt"]);

    const options: FingerprintOptions = {
      files: ["**/*.txt", "../../pkg/b/**/*.txt", "../../root-file.txt"],
    };

    const packagePath = path.join(basePath, "pkg/a");
    const fingerprint = await calculateFingerprint(packagePath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: 517f0f053c6726df50bdf41e4d2f2f1f8c58feca
      Files:
      - ../../root-file.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - ../b/dir/file2.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - ../b/dir/subdir/file3.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - ../b/file1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir/file2.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir/subdir/file3.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - file1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      Content:
      "
    `);
    expect(findFile(fingerprint, "file1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir/file2.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir/subdir/file3.txt")).toBeTruthy();
    expect(findFile(fingerprint, "../../root-file.txt")).toBeTruthy();
    expect(findFile(fingerprint, "../b/file1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "../b/dir/file2.txt")).toBeTruthy();
    expect(findFile(fingerprint, "../b/dir/subdir/file3.txt")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(packagePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test('handles "files" outside of "basePath" (e.g. "..") with .gitignore', async () => {
    writePaths(PATHS_TXT.map((p) => path.join("pkg/a", p)));
    writePaths(PATHS_MD.map((p) => path.join("pkg/a", p)));
    writePaths(PATHS_TXT.map((p) => path.join("pkg/b", p)));
    writePaths(PATHS_MD.map((p) => path.join("pkg/b", p)));
    writePaths(["root-file.txt", "root-file.md"]);

    writeFile(".gitignore", "*.md");
    execSync("git init", { cwd: basePath });

    const options: FingerprintOptions = {
      files: ["**/**", "../../pkg/b", "../../root-file.*"],
      gitIgnore: true,
    };

    const packageRootPath = path.join(basePath, "pkg/a");
    const fingerprint = await calculateFingerprint(packageRootPath, options);
    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: 517f0f053c6726df50bdf41e4d2f2f1f8c58feca
      Files:
      - ../../root-file.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - ../b/dir/file2.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - ../b/dir/subdir/file3.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - ../b/file1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir/file2.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir/subdir/file3.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      - file1.txt - 943a702d06f34599aee1f8da8ef9f7296031d699
      Content:
      "
    `);
    expect(findFile(fingerprint, "file1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir/file2.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir/subdir/file3.txt")).toBeTruthy();
    expect(findFile(fingerprint, "../../root-file.txt")).toBeTruthy();
    expect(findFile(fingerprint, "../b/file1.txt")).toBeTruthy();
    expect(findFile(fingerprint, "../b/dir/file2.txt")).toBeTruthy();
    expect(findFile(fingerprint, "../b/dir/subdir/file3.txt")).toBeTruthy();

    expect(findFile(fingerprint, "file1.md")).toBeNull();
    expect(findFile(fingerprint, "dir/file2.md")).toBeNull();
    expect(findFile(fingerprint, "dir/subdir/file3.md")).toBeNull();
    expect(findFile(fingerprint, "../../root-file.md")).toBeNull();
    expect(findFile(fingerprint, "../b/file1.md")).toBeNull();
    expect(findFile(fingerprint, "../b/dir/file2.md")).toBeNull();
    expect(findFile(fingerprint, "../b/dir/subdir/file3.md")).toBeNull();

    const fingerprintSync = calculateFingerprintSync(packageRootPath, options);
    expect(fingerprintSync).toEqual(fingerprint);

    const gitIgnores = getGitIgnoredPaths(packageRootPath, { entireRepo: true });
    expect(gitIgnores).toMatchInlineSnapshot(`
      [
        "../../root-file.md",
        "../b/dir/file2.md",
        "../b/dir/subdir/file3.md",
        "../b/file1.md",
        "dir/file2.md",
        "dir/subdir/file3.md",
        "file1.md",
      ]
    `);
  });

  test("applies git ignores when basePath is a symlink into the repository", async () => {
    writePaths(["repo/a/b/pkg/a.ts", "repo/a/b/pkg/node_modules/x.js", "repo/a/b/other.log"]);
    writePaths(["repo/a/b/other.ts", "repo/other.ts", "repo/other.log", "other.log"]);
    writeFile("repo/.gitignore", "node_modules/\n*.log");
    execSync("git init", { cwd: path.join(basePath, "repo") });

    const target = path.join(basePath, "repo/a/b/pkg");
    const getPaths = async (linkPath: string, files: string[]) => {
      const fingerprint = await calculateFingerprint(linkPath, { files });
      expect(calculateFingerprintSync(linkPath, { files })).toEqual(fingerprint);
      return fingerprint.files.map((file) => file.path);
    };

    const outsideLink = path.join(basePath, "link");
    fs.symlinkSync(target, outsideLink, "junction");
    expect(await getPaths(outsideLink, ["**", "../nothing"])).toEqual(["a.ts"]);
    expect(await getPaths(outsideLink, ["**", "../repo/a/b/other.*"])).toEqual([
      "../repo/a/b/other.ts",
      "a.ts",
    ]);

    // `../` leads to the parent of the link, not to the parent of its target
    const insideLink = path.join(basePath, "repo/link");
    fs.symlinkSync(target, insideLink, "junction");
    expect(await getPaths(insideLink, ["**", "../other.*"])).toEqual(["../other.ts", "a.ts"]);
    expect(getGitIgnoredPaths(insideLink, { entireRepo: true })).toEqual([
      "../a/b/other.log",
      "../a/b/pkg/node_modules/",
      "../other.log",
      "node_modules/",
    ]);
  });

  test("handles binary file content", async () => {
    // PNG-like header bytes — not valid UTF-8
    const binaryContent = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0xff, 0xfe, 0xfd,
    ]);
    fs.writeFileSync(path.join(basePath, "image.png"), binaryContent);

    const fingerprint = await calculateFingerprint(basePath);
    expect(fingerprint.files).toHaveLength(1);
    expect(findFile(fingerprint, "image.png")).toBeTruthy();
    expect(fingerprint.hash).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("includes both entries for duplicate content keys", async () => {
    const options: FingerprintOptions = {
      contentInputs: [textContent("same-key", "value-1"), textContent("same-key", "value-2")],
    };

    const fingerprint = await calculateFingerprint(basePath, options);

    // Both entries are included (no deduplication)
    expect(fingerprint.content).toHaveLength(2);
    const [first, second] = fingerprint.content;
    expect(first?.key).toBe("same-key");
    expect(second?.key).toBe("same-key");

    // Different content produces different hashes
    expect(first?.hash).not.toBe(second?.hash);

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("handles filenames with spaces", async () => {
    writeFile("file with spaces.txt");
    writeFile("dir with spaces/nested file.txt");

    const fingerprint = await calculateFingerprint(basePath);
    expect(findFile(fingerprint, "file with spaces.txt")).toBeTruthy();
    expect(findFile(fingerprint, "dir with spaces/nested file.txt")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("handles filenames with unicode characters", async () => {
    writeFile("файл.txt");
    writeFile("文件.txt");
    writeFile("archivo-ñ.txt");

    const fingerprint = await calculateFingerprint(basePath);
    expect(findFile(fingerprint, "файл.txt")).toBeTruthy();
    expect(findFile(fingerprint, "文件.txt")).toBeTruthy();
    expect(findFile(fingerprint, "archivo-ñ.txt")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("skips broken symlinks during file discovery", async () => {
    writeFile("real-file.txt");
    fs.symlinkSync(
      path.join(basePath, "nonexistent-target.txt"),
      path.join(basePath, "broken-link.txt"),
    );

    const fingerprint = await calculateFingerprint(basePath);
    expect(findFile(fingerprint, "real-file.txt")).toBeTruthy();
    expect(findFile(fingerprint, "broken-link.txt")).toBeNull();

    const fingerprintSync = calculateFingerprintSync(basePath);
    expect(fingerprintSync).toEqual(fingerprint);
  });

  test("does not throw outside of a git repository", async () => {
    writePaths(PATHS_MD);
    writeFile(".gitignore", "*.md");

    const options: FingerprintOptions = {
      gitIgnore: true,
    };

    const fingerprint = await calculateFingerprint(basePath, options);

    expect(formatFingerprint(fingerprint)).toMatchInlineSnapshot(`
      "Hash: 9bae107cf5cedf99e2ccbb30f5fd2992328f64fc
      Files:
      - .gitignore - 0283c984899899b9ef6bb345b45cbb58ded8033c
      - dir/file2.md - 943a702d06f34599aee1f8da8ef9f7296031d699
      - dir/subdir/file3.md - 943a702d06f34599aee1f8da8ef9f7296031d699
      - file1.md - 943a702d06f34599aee1f8da8ef9f7296031d699
      Content:
      "
    `);

    expect(findFile(fingerprint, "file1.md")).toBeTruthy();
    expect(findFile(fingerprint, "dir/file2.md")).toBeTruthy();
    expect(findFile(fingerprint, "dir/subdir/file3.md")).toBeTruthy();

    const fingerprintSync = calculateFingerprintSync(basePath, options);
    expect(fingerprintSync).toEqual(fingerprint);

    expect(() => getGitIgnoredPaths(basePath)).toThrowError(/Failed to get git ignored files./);
  });

  test.each([
    {
      name: "git reports dubious ownership",
      setup: () => execSync("git init", { cwd: basePath }),
      env: {
        GIT_TEST_ASSUME_DIFFERENT_OWNER: "1",
        // Without `safe.directory` entries from the machine
        GIT_CONFIG_GLOBAL: path.join(basePath, "no-config"),
        GIT_CONFIG_NOSYSTEM: "1",
      },
      message: "detected dubious ownership",
    },
    {
      name: "`.git` points to a missing repository",
      setup: () => writeFile(".git", "gitdir: missing"),
      env: {},
      message: "not a git repository:",
    },
  ])("throws when $name", async (params) => {
    writePaths(["a.txt", "a.log"]);
    writeFile(".gitignore", "*.log");
    params.setup();

    await withEnv(params.env, async () => {
      const expectedError = expect.objectContaining({
        message: expect.stringMatching(new RegExp(`gitIgnore: false[^]*${params.message}`)),
        cause: expect.objectContaining({ status: 128 }),
      });
      await expect(calculateFingerprint(basePath)).rejects.toThrow("gitIgnore: false");
      expect(() => calculateFingerprintSync(basePath)).toThrow(params.message);
      expect(captureError(() => calculateFingerprintSync(basePath))).toEqual(expectedError);

      const fingerprint = await calculateFingerprint(basePath, { gitIgnore: false });
      expect(findFile(fingerprint, "a.log")).toBeTruthy();
    });
  });

  test.each([
    { name: "git is not installed", init: "git init", dirPath: ".", env: { PATH: basePath } },
    { name: "`basePath` is inside `.git`", init: "git init", dirPath: ".git", env: {} },
    { name: "`basePath` is a bare repository", init: "git init --bare", dirPath: ".", env: {} },
    {
      name: "there is no repository and git messages are localized",
      init: undefined,
      dirPath: ".",
      env: { LANG: "de_DE.UTF-8", LC_ALL: "de_DE.UTF-8" },
    },
  ])("does not apply git ignores when $name", async (params) => {
    writeFile(".gitignore", "*.log");
    if (params.init) {
      execSync(params.init, { cwd: basePath });
    }
    writeFile(`${params.dirPath}/a.log`);

    await withEnv(params.env, async () => {
      const dirPath = path.join(basePath, params.dirPath);
      const fingerprint = await calculateFingerprint(dirPath);
      expect(findFile(fingerprint, "a.log")).toBeTruthy();
      expect(calculateFingerprintSync(dirPath)).toEqual(fingerprint);
    });
  });

  test.each([
    "xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools), missing xcrun at: /Library/Developer/CommandLineTools/usr/bin/xcrun",
    "xcode-select: note: No developer tools were found, requesting install.",
  ])("does not apply git ignores when git is a macOS stub: %s", async (message) => {
    writePaths(["a.log"]);
    writeFile(".gitignore", "*.log");
    execSync("git init", { cwd: basePath });
    writeFile("bin/git", `#!/bin/sh\necho "${message}" >&2\nexit 1\n`);
    fs.chmodSync(path.join(basePath, "bin/git"), 0o755);

    await withEnv({ PATH: path.join(basePath, "bin") }, async () => {
      const fingerprint = await calculateFingerprint(basePath);
      expect(findFile(fingerprint, "a.log")).toBeTruthy();
      expect(calculateFingerprintSync(basePath)).toEqual(fingerprint);
    });
  });

  test("checks ignored directories when git pathspec variables are set", async () => {
    writePaths(["a.txt", "dist/b.txt"]);
    writeFile(".gitignore", "dist/");
    execSync("git init", { cwd: basePath });

    await withEnv({ GIT_LITERAL_PATHSPECS: "1" }, async () => {
      const fingerprint = await calculateFingerprint(path.join(basePath, "dist"));
      expect(fingerprint.files.map((file) => file.path)).toEqual(["b.txt"]);
    });
  });
});

async function withEnv(env: NodeJS.ProcessEnv, callback: () => Promise<void>) {
  const originalEnv = Object.keys(env).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, env);
  try {
    await callback();
  } finally {
    for (const [name, value] of originalEnv) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, name);
      } else {
        process.env[name] = value;
      }
    }
  }
}

function captureError(callback: () => void): unknown {
  try {
    callback();
  } catch (error) {
    return error;
  }
  return undefined;
}

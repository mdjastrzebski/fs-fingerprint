# Dependency updates

## Structural groups

| Group      | Packages                          | Risk   | Notes                                               |
| ---------- | --------------------------------- | ------ | --------------------------------------------------- |
| TypeScript | `typescript`, `typescript-eslint` | medium | Check that the generated `dist/index.d.ts` is equal |

## Maintenance

Default delivery is draft PRs.

| Group       | Separate PR from | Additional checks                                    |
| ----------- | ---------------- | ---------------------------------------------------- |
| TypeScript  | major            | Compare `dist/` before and after `bun run build`     |
| `tsup`      | never            | Compare `dist/` before and after `bun run build`     |
| `tinybench` | never            | Run `bun run bench` (the Benchmark workflow uses it) |

## Caps

| Package       | Cap   | Reason                                                                    | End condition                             |
| ------------- | ----- | ------------------------------------------------------------------------- | ----------------------------------------- |
| `typescript`  | `<7`  | `typescript-eslint` 8.77 supports only `typescript` `>=4.8.4 <6.1.0`      | `typescript-eslint` supports TypeScript 7 |
| `@types/node` | `^24` | `engines.node` is `>=20`; newer types describe APIs that older Node lacks | `engines.node` is raised to `>=26`        |

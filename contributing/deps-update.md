# Dependency updates

## Structural groups

| Group      | Packages     | Risk   | Notes                                               |
| ---------- | ------------ | ------ | --------------------------------------------------- |
| TypeScript | `typescript` | medium | Check that the generated `dist/index.d.ts` is equal |

## Maintenance

Default delivery is draft PRs.

| Group       | Separate PR from | Additional checks                                    |
| ----------- | ---------------- | ---------------------------------------------------- |
| TypeScript  | major            | Compare `dist/` before and after `bun run build`     |
| `tsup`      | never            | Compare `dist/` before and after `bun run build`     |
| `tinybench` | never            | Run `bun run bench` (the Benchmark workflow uses it) |

## Caps

| Package       | Cap   | Reason                                                                    | End condition                               |
| ------------- | ----- | ------------------------------------------------------------------------- | ------------------------------------------- |
| `typescript`  | `<7`  | `tsup` 9 crashes on TypeScript 7 when it builds `dist/index.d.ts`         | `tsup` is replaced or supports TypeScript 7 |
| `@types/node` | `^24` | `engines.node` is `>=20`; newer types describe APIs that older Node lacks | `engines.node` is raised to `>=26`          |

# Contributing to OhMyFilm

Use the [documentation index](docs/README.md) to locate the code for film, media providers, desktop, or the Asset Canvas. The [Chinese quick start](docs/contributing.zh-CN.md) covers the same setup.

## Start local development

Install Git, Bun 1.4.5 or newer, and Node.js 22.19 or newer, including npm.

```bash
bun install --frozen-lockfile
bun run dev
# or
bun run dev:desktop
```

Browser development uses `http://127.0.0.1:43120` and its proxy to the daemon on port 43110. The desktop starts its own authenticated daemon. Both development commands prepare the signed film integrations on the first run. Use `bun run prepare:film-plugins` to check or retry that preparation. UI work and local regression tests run with fixtures. Set up a model provider before making live generation requests.

Browser development stores data in `.data/`. The desktop runs from its own application profile. Set `OHMYGAME_DATA_DIR` and `PI_CODING_AGENT_DIR` to separate temporary directories for isolated manual runs.

## Make and check your change

Keep the change scoped. Extend existing behavior and tests where possible. Update public documentation when the behavior or file format changes and check [compatibility](docs/compatibility.md) before changing stored data.

```bash
bun run typecheck
bun run lint
bun run test -- test/film.test.ts test/film-workspace.test.tsx
```

Choose additional tests for the files you change. The [CI workflow](.github/workflows/ci.yml) runs the default checks. Historical provider migration tests use extra inputs prepared by `bun run prepare:preinstalled-plugins`. For desktop installation or startup changes, use the [desktop build guide](docs/desktop-releases.md).

### Keep tests and documentation focused

Name the behavior each test exercises and keep provider calls simulated unless a live acceptance check is required. Record which manual runs were used and what could not be verified. Update English and Chinese UI strings together. Keep the three top-level README translations aligned in the same change.

## Open a contribution PR

Start from the repository's development branch and use a short branch name such as `fix/saved-shot-order`. Use a Conventional Commit title and include what changed, why it changed, and how you checked it. Include reproduction steps for a bug and screenshots or a short recording for UI changes. Keep credentials out of logs and screenshots.

For releases, use the [maintainer guide](docs/maintaining.md). For private reports, follow the [security policy](SECURITY.md). Contributions are licensed under the [Apache License 2.0](LICENSE).

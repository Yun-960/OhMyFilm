# Building OhMyFilm desktop packages

Install the repository dependencies and validate the release version before packaging.

```bash
bun install --frozen-lockfile
bun run changelog:check
bun run build:desktop-app
```

Use `bun run package:win:dir` to assemble an unpacked Windows x64 app and `bun run package:win` to create its NSIS installer. Use `bun run package:mac:dir` for an unpacked Apple silicon app and `bun run package:mac` for a macOS distribution package. The commands prepare the target's Node runtime and the signed film integrations. The package output is under `release/` as configured by `electron-builder.yml`.

## Release notes

Set the application version in `package.json` and use the same version in a dated `## [version] - YYYY-MM-DD` heading in [CHANGELOG.md](../CHANGELOG.md). The build reads that section for the desktop changelog. Record the user-visible changes in that release.

## Local verification

Use a separate application profile for the packaged smoke test. Launch the unpacked application, create a Film project, attach media, preview the timeline, and export a short MP4. Open a legacy project ZIP to check that its workspace files and media are accessible. Confirm that the packaged application contains the production Skill and the intended provider archives.

Signing and separately hosted updates depend on build environment configuration. The desktop packaging commands write local files. The repository CI runs checks without publishing a release.

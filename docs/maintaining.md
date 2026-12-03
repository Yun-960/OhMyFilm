# Maintaining OhMyFilm

Use the [contribution guide](../CONTRIBUTING.md) for local setup and code review. The [module map](README.md) links to the host, renderer, and Film workbench.

## Release preparation

1. Update the application version and the matching dated entry in [CHANGELOG.md](../CHANGELOG.md).
2. Run the same type, lint, film, and desktop build checks used by CI.
3. Assemble and smoke-test a local package using the [desktop build guide](desktop-releases.md). Record the platform, package, and test results.

## Bundled media providers

The signed archive pins live in `config/preinstalled-plugins.json`. `src/shared/film.ts` names the providers used by the default desktop product. `bun run prepare:film-plugins` checks their signatures and archive digests before writing `.runtime/film-plugins/`.

Keep compatibility fixtures for provider settings migration separate from default application builds. `bun run prepare:preinstalled-plugins` prepares their historical inputs when needed. The [provider migration guide](media-provider-plugins.md) describes the corresponding acceptance checks. After preparing those inputs, run `bun run test:node-runtime -- --with-provider-migrations` to exercise a profile cutover with the built Node host.

The manual **Check plugin packages** GitHub workflow builds and inspects the supported plugin author tools. It uses local npm pack checks.

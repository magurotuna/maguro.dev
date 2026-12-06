[![Netlify Status](https://api.netlify.com/api/v1/badges/c01b769a-84f1-4b9b-b0aa-2fe791ab8d30/deploy-status)](https://app.netlify.com/sites/blissful-ardinghelli-dcdc9a/deploys)

# maguro.dev

## Development

This project uses [Vite+](https://viteplus.dev/), the VoidZero toolchain. The
`vite-plus` devDependency provides the `vp` CLI. Astro runs on the Vite build
that Vite+ ships, through the `vite` override in `package.json`.

Enter the Nix development environment and install the dependencies with npm:

```console
direnv allow
npm ci
```

If you do not install the global `vp` CLI, run the local CLI with `npx vp`.
Run the `package.json` scripts with `vp run` or `npm run`:

```console
vp run dev
vp run build
```

The site uses Astro's own commands, so `vp dev` and `vp build` (the Vite+
built-in commands) do not start or build it. Use the `dev` and `build` scripts
instead.

Check and test your changes with these commands:

| Command                 | What it does                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------- |
| `vp run check`          | Runs `astro sync`, then `vp check`: Oxfmt formatting, Oxlint linting, and type checks. |
| `vp check --fix`        | Formats files and applies safe lint fixes.                                             |
| `vp fmt`                | Formats files with Oxfmt, including `.astro` files.                                    |
| `vp test`               | Runs the Vitest tests in `scripts/`. Run `npm run build:cloudflare` first.             |
| `vpx scripts/<file>.ts` | Runs a TypeScript script.                                                              |

`vp check` needs the types that `astro sync` generates in `.astro/`. The `check`
script runs `astro sync` first. Astro also generates these types when you run
`vp run dev` or `vp run build`.

## Résumé PDF

Edit `resume/resume.typ` to update the résumé linked from About at `/resume.pdf`.
Every Astro build compiles it into the selected output directory after Astro
finishes: `dist/resume.pdf` for `npm run build` (including Netlify), or
`dist-cloudflare/resume.pdf` for `npm run build:cloudflare`. These generated files
are ignored. The existing tracked `resume/resume.pdf` is a historical snapshot;
site builds do not copy it or use it as a fallback, and it does not need updating.

The build downloads the official [Typst 0.15.1 CLI](https://github.com/typst/typst/releases/tag/v0.15.1)
for macOS or Linux (arm64/x64), verifies its pinned SHA256, and caches the archive
under `node_modules/.cache/typst/`. It requires `tar` with xz support and network
access to GitHub on the first build. Cached archives are checked on every build.
Only Typst's embedded fonts are used, including Libertinus Serif. PDF creation
time uses `SOURCE_DATE_EPOCH` when set, or the Unix epoch for reproducible builds
independent of checkout time and Git history depth. Download, checksum, or compile
errors fail the build and leave no output PDF.

Use `npm run build && npm run preview` to preview the PDF locally; `astro dev`
does not generate it. `npm run test:resume` checks regeneration and failure handling.
`npm run check:cloudflare` also checks the About link and PDF bytes/content type
in the local Workers runtime. No hosting build-command changes are required.

## Dependency updates

Use npm to change dependencies, and commit `package.json` and
`package-lock.json` together. Netlify, Cloudflare Workers Builds, and CI all
install from `package-lock.json`.

```console
npm install <package>
npm uninstall <package>
```

Update `vite-plus` and the `vite` override together, because they must match.
Run the migrator of the target version, and replace `<version>` with that version:

```console
npx --package=vite-plus@<version> vp migrate --no-interactive
```

See [Update Vite+](https://viteplus.dev/guide/upgrade-project) for details.

Netlify continues to use the Node.js build configured in `netlify.toml`.

## Cloudflare migration (parallel with Netlify)

The optional Cloudflare target uses Workers Static Assets. It has no SSR adapter
or request-time Worker code. Netlify's existing build and deployment stay in place.
Use Node.js 24 for the Cloudflare tooling:

```console
npm ci
npm run check:cloudflare
npm run preview:cloudflare
```

Cloudflare output goes to `dist-cloudflare/`; Netlify continues to use `dist/`.
`preview:cloudflare` rebuilds and starts a local Workers emulator, not a remote
preview. `deploy:cloudflare` rebuilds and **publishes to Cloudflare**; run it only
when a deployment is intended and the target account has been verified.

See [Cloudflare setup, cutover, and rollback](docs/cloudflare-migration.md) before
connecting an account, deploying, or changing DNS.

## PR screenshots

PR builds upload before/after screenshots as Actions artifacts. A separate trusted
workflow publishes inline images to a public image repository. See
[screenshot publishing setup and limits](docs/visual-screenshots.md).

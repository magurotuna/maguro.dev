import { defineConfig } from "vite-plus";

// Vite+ toolchain settings only. Astro runs Vite itself and reads
// `astro.config.mjs`, so this file does not configure the site build.
export default defineConfig({
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  fmt: {
    printWidth: 80,
    sortPackageJson: false,
    astro: {},
    associations: [
      {
        files: ["*.astro"],
        language: "astro",
      },
    ],
    ignorePatterns: ["dist/", "dist-cloudflare/", "node_modules/", "themes/"],
  },
  test: {
    include: ["scripts/**/*.test.mjs"],
    // One résumé test runs the Typst CLI four times. It takes about 4 seconds,
    // which is close to the default limit of 5 seconds.
    testTimeout: 30_000,
  },
});

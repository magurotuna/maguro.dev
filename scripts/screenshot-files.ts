/** The screenshot set that `e2e/visual.spec.ts` captures for each side. */
export const PAGES = ["home", "about", "blog-post"] as const;
export const VIEWPORTS = [
  "desktop",
  "tablet",
  "mobile",
  "mobile-small",
] as const;

/** The 24 PNG paths in a screenshot bundle, sorted. */
export const FILES: readonly string[] = ["main", "pr"]
  .flatMap((side) =>
    PAGES.flatMap((page) =>
      VIEWPORTS.map((viewport) => `${side}/${page}-${viewport}.png`),
    ),
  )
  .sort();

/** The bundle file name. `actions/upload-artifact` uses it as the artifact name. */
export function bundleName(runAttempt: number): string {
  return `visual-screenshots-${runAttempt}.json`;
}

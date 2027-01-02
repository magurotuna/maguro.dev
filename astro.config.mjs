import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import { unified } from "@astrojs/markdown-remark";
import sitemap from "@astrojs/sitemap";
import expressiveCode from "astro-expressive-code";
import { pluginLineNumbers } from "@expressive-code/plugin-line-numbers";
import icon from "astro-icon";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeExternalLinks from "rehype-external-links";
import rehypeExternalLinkFavicon from "./src/plugins/rehype-external-link-favicon.ts";
import rehypeLinkCard, {
  linkCardIntegration,
} from "./src/plugins/rehype-link-card.ts";
import rehypeTableWrapper from "./src/plugins/rehype-table-wrapper.ts";
import { SITEMAP_I18N } from "./src/lib/i18n.ts";
import resumePdf from "./scripts/build-resume.mjs";

export default defineConfig({
  site: "https://maguro.dev",
  // Astro 7 cannot prerender dynamic file endpoints with "always" (e.g. /og/[slug].png).
  trailingSlash: "ignore",
  build: {
    format: "directory",
  },
  integrations: [
    expressiveCode({
      themes: ["catppuccin-latte", "catppuccin-mocha"],
      themeCssSelector: (theme) => {
        return theme.name === "catppuccin-mocha"
          ? '[data-theme="dark"]'
          : '[data-theme="light"]';
      },
      plugins: [pluginLineNumbers()],
    }),
    icon({
      include: {
        lucide: ["sun", "moon", "rss", "github", "linkedin", "link", "check"],
        "simple-icons": ["x", "hatenabookmark", "discord"],
      },
    }),
    linkCardIntegration(),
    mdx(),
    sitemap({
      i18n: {
        defaultLocale: SITEMAP_I18N.defaultLocale,
        locales: { ...SITEMAP_I18N.locales },
      },
    }),
    resumePdf(),
  ],
  markdown: {
    // Keep the unified pipeline while the custom remark/rehype plugins are in use.
    processor: unified({
      remarkPlugins: [remarkGfm, remarkMath],
      remarkRehype: {
        footnoteLabelTagName: "span",
        footnoteLabelProperties: { className: ["footnotes-title"] },
        footnoteBackContent: " ",
      },
      rehypePlugins: [
        rehypeKatex,
        rehypeSlug,
        rehypeLinkCard,
        [
          rehypeAutolinkHeadings,
          {
            behavior: "wrap",
            properties: (heading) => {
              const level = Number(heading.tagName.charAt(1));
              return { className: ["heading-anchor"], "data-level": level };
            },
          },
        ],
        [
          rehypeExternalLinks,
          {
            target: "_blank",
            rel: ["noopener", "noreferrer"],
          },
        ],
        rehypeExternalLinkFavicon,
        rehypeTableWrapper,
      ],
    }),
  },
});

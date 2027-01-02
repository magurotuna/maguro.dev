import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const postSchema = z.object({
  title: z.string(),
  description: z.string().optional(),
  date: z.coerce.date(),
  tags: z.array(z.string()).default([]),
  draft: z.boolean().default(false),
});

function createBlogCollection(base: string) {
  return defineCollection({
    loader: glob({
      pattern: "*.mdx",
      base,
      generateId: ({ entry }) => entry.replace(/\.mdx$/, ""),
    }),
    schema: postSchema,
  });
}

export const collections = {
  blog: createBlogCollection("./src/content/blog"),
  blogEn: createBlogCollection("./src/content/blog-en"),
};

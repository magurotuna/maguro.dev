import type { APIRoute, GetStaticPaths } from "astro";
import { createOgResponse, renderOgImage } from "../../../lib/og-image";
import { getVisibleBlogState } from "../../../lib/posts";

export const getStaticPaths: GetStaticPaths = async () => {
  const { enPosts } = await getVisibleBlogState();
  return enPosts.map((post) => ({
    params: { slug: post.id },
    props: { title: post.data.title, date: post.data.date },
  }));
};

export const GET: APIRoute = async ({ props }) => {
  const { title, date } = props as { title: string; date: Date };
  const png = await renderOgImage({ title, date, lang: "en" });
  return createOgResponse(png);
};

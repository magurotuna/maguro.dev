import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { loadDefaultJapaneseParser } from "budoux";
import satori from "satori";
import type { PostLang } from "./i18n";

const fontPath = join(process.cwd(), "src/assets/fonts/NotoSansJP-Bold.ttf");
const fontData = readFileSync(fontPath);

const avatarPath = join(process.cwd(), "public/img/avatar.png");
const avatarData = readFileSync(avatarPath);
const avatarBase64 = `data:image/png;base64,${avatarData.toString("base64")}`;

const parser = loadDefaultJapaneseParser();

/**
 * Remove zero-width characters (such as U+200B used to stop X from auto-linking
 * domain names in post titles) because `NotoSansJP-Bold.ttf` lacks glyphs for
 * them and Satori would draw a `.notdef` box.
 */
export function normalizeOgTitle(title: string): string {
  return title.replace(/[\u200B-\u200D\uFEFF]/g, "");
}

export function getTitleFontSize(title: string, lang: PostLang): string {
  const cleanTitle = normalizeOgTitle(title);
  if (lang === "ja") {
    return cleanTitle.length > 35 ? "54px" : "62px";
  }
  if (cleanTitle.length > 85) return "46px";
  if (cleanTitle.length > 55) return "54px";
  return "62px";
}

export interface RenderOgImageOptions {
  title: string;
  date: Date;
  lang: PostLang;
}

export async function renderOgImage({
  title,
  date,
  lang,
}: RenderOgImageOptions): Promise<Uint8Array> {
  const cleanTitle = normalizeOgTitle(title);
  const formattedDate = date.toISOString().split("T")[0];
  const fontSize = getTitleFontSize(cleanTitle, lang);

  // Japanese uses BudouX segments inside a flex-wrap container for natural line breaks.
  // English passes the title as a plain string so Satori keeps spaces and wraps words.
  const titleNode =
    lang === "ja"
      ? {
          type: "div",
          props: {
            style: {
              fontSize,
              fontWeight: "bold",
              color: "#ffffff",
              lineHeight: 1.35,
              letterSpacing: "-0.02em",
              display: "flex",
              flexWrap: "wrap",
            },
            children: parser.parse(cleanTitle).map((segment) => ({
              type: "span",
              props: {
                children: segment,
              },
            })),
          },
        }
      : {
          type: "div",
          props: {
            style: {
              fontSize,
              fontWeight: "bold",
              color: "#ffffff",
              lineHeight: 1.35,
              letterSpacing: "-0.02em",
              width: "100%",
              wordBreak: "break-word",
            },
            children: cleanTitle,
          },
        };

  const svg = await satori(
    {
      type: "div",
      props: {
        style: {
          height: "100%",
          width: "100%",
          display: "flex",
          position: "relative",
          background: "#000000",
        },
        children: [
          // Gradient glow orb - top right
          {
            type: "div",
            props: {
              style: {
                position: "absolute",
                top: "-100px",
                right: "-100px",
                width: "400px",
                height: "400px",
                borderRadius: "50%",
                background:
                  "radial-gradient(circle, rgba(139,92,246,0.3) 0%, rgba(139,92,246,0) 70%)",
              },
            },
          },
          // Gradient glow orb - bottom left
          {
            type: "div",
            props: {
              style: {
                position: "absolute",
                bottom: "-150px",
                left: "-100px",
                width: "500px",
                height: "500px",
                borderRadius: "50%",
                background:
                  "radial-gradient(circle, rgba(236,72,153,0.25) 0%, rgba(236,72,153,0) 70%)",
              },
            },
          },
          // Subtle grid pattern
          {
            type: "div",
            props: {
              style: {
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundImage:
                  "linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)",
                backgroundSize: "60px 60px",
              },
            },
          },
          // Main content container
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                width: "100%",
                height: "100%",
                padding: "60px 70px",
              },
              children: [
                // Title section
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      flex: 1,
                      alignItems: "center",
                    },
                    children: [titleNode],
                  },
                },
                // Bottom section
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    },
                    children: [
                      // Left: Avatar with glow ring + site name
                      {
                        type: "div",
                        props: {
                          style: {
                            display: "flex",
                            alignItems: "center",
                            gap: "24px",
                          },
                          children: [
                            // Avatar container with glow ring
                            {
                              type: "div",
                              props: {
                                style: {
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  width: "88px",
                                  height: "88px",
                                  borderRadius: "50%",
                                  background:
                                    "linear-gradient(135deg, #ec4899 0%, #8b5cf6 50%, #06b6d4 100%)",
                                  padding: "3px",
                                },
                                children: [
                                  {
                                    type: "img",
                                    props: {
                                      src: avatarBase64,
                                      width: 82,
                                      height: 82,
                                      style: {
                                        borderRadius: "50%",
                                      },
                                    },
                                  },
                                ],
                              },
                            },
                            // Site name with gradient
                            {
                              type: "div",
                              props: {
                                style: {
                                  fontSize: "36px",
                                  fontWeight: "bold",
                                  background:
                                    "linear-gradient(90deg, #ffffff 0%, #a78bfa 100%)",
                                  backgroundClip: "text",
                                  color: "transparent",
                                  letterSpacing: "-0.02em",
                                },
                                children: "maguro.dev",
                              },
                            },
                          ],
                        },
                      },
                      // Right: Date with accent
                      {
                        type: "div",
                        props: {
                          style: {
                            display: "flex",
                            alignItems: "center",
                            gap: "12px",
                          },
                          children: [
                            {
                              type: "div",
                              props: {
                                style: {
                                  width: "8px",
                                  height: "8px",
                                  borderRadius: "50%",
                                  background: "#ec4899",
                                },
                              },
                            },
                            {
                              type: "div",
                              props: {
                                style: {
                                  fontSize: "28px",
                                  color: "#a1a1aa",
                                  fontWeight: "bold",
                                },
                                children: formattedDate,
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
          // Top accent line
          {
            type: "div",
            props: {
              style: {
                position: "absolute",
                top: 0,
                left: "70px",
                right: "70px",
                height: "4px",
                background:
                  "linear-gradient(90deg, #ec4899 0%, #8b5cf6 50%, #06b6d4 100%)",
              },
            },
          },
        ],
      },
    },
    {
      width: 1200,
      height: 630,
      fonts: [
        {
          name: "Noto Sans JP",
          data: fontData,
          weight: 700,
          style: "normal",
        },
      ],
    },
  );

  const resvg = new Resvg(svg, {
    fitTo: {
      mode: "width",
      value: 1200,
    },
  });

  const pngData = resvg.render();
  return new Uint8Array(pngData.asPng());
}

export function createOgResponse(png: Uint8Array): Response {
  return new Response(new Uint8Array(png), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}

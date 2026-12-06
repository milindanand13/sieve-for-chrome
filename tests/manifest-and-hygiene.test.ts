import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectPlatformFromUrl } from "../src/ui/popup.js";

const root = process.cwd();

function walkTextFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === ".web-ext-artifacts" ||
      entry.name === "vendor" ||
      entry.name === "seeds" ||
      entry.name === "fixtures" ||
      entry.name === "data" || // bench/data: real feed posts, gitignored
      entry.name === "dist" || // built bundles include third-party SDK text; src is checked
      entry.name === "fonts"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTextFiles(full, out);
    } else if (/\.(ts|js|mjs|html|css|md|json)$/i.test(entry.name) && entry.name !== "package-lock.json") {
      out.push(full);
    }
  }
  return out;
}

describe("manifest, seeds, UI polish, and copy hygiene", () => {
  it("contains valid Chrome MV3 manifest with document_start scripts", () => {
    const manifestPath = path.join(root, "extension", "manifest.json");
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      manifest_version: number;
      browser_specific_settings?: unknown;
      permissions?: string[];
      host_permissions?: string[];
      optional_host_permissions?: string[];
      background?: { service_worker?: string; scripts?: string[] };
      action?: { default_popup?: string };
      browser_action?: unknown;
      options_ui?: { page?: string };
      declarative_net_request?: { rule_resources?: Array<{ path: string }> };
      content_scripts?: Array<{
        matches?: string[];
        run_at?: string;
        world?: string;
        js?: string[];
        css?: string[];
      }>;
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.browser_specific_settings).toBeUndefined();
    expect(manifest.browser_action).toBeUndefined();
    expect(manifest.background?.scripts).toBeUndefined();
    expect(manifest.permissions).toContain("declarativeNetRequest");
    expect(manifest.permissions?.some((p) => p.startsWith("webRequest"))).toBe(false);
    expect(manifest.action?.default_popup).toBe("ui/popup.html");
    expect(manifest.options_ui?.page).toBe("ui/options.html");

    const hosts = JSON.stringify(manifest.host_permissions);
    expect(hosts).not.toContain("tiktok");
    expect(JSON.stringify(manifest.content_scripts)).not.toContain("tiktok");
    expect(manifest.optional_host_permissions).toContain("https://api.openai.com/*");
    expect(manifest.host_permissions).not.toContain("https://api.openai.com/*");

    // Three sites, each with an isolated script and a MAIN-world interceptor.
    const scripts = manifest.content_scripts ?? [];
    expect(scripts.length).toBe(6);
    expect(scripts.filter((cs) => cs.world === "MAIN").length).toBe(3);
    for (const cs of scripts.filter((c) => c.world === "MAIN")) {
      expect(cs.js).toEqual(["dist/intercept.js"]);
    }

    const referencedPaths = [
      manifest.background?.service_worker ?? "",
      manifest.action?.default_popup ?? "",
      manifest.options_ui?.page ?? "",
      ...(manifest.declarative_net_request?.rule_resources ?? []).map((r) => r.path),
      ...scripts.flatMap((cs) => [...(cs.js ?? []), ...(cs.css ?? [])]),
    ].filter(Boolean);

    for (const rel of referencedPaths) {
      expect(existsSync(path.join(root, "extension", rel)), `Missing ${rel}`).toBe(true);
    }

    for (const cs of scripts) {
      expect(cs.run_at).toBe("document_start");
    }
  });

  it("ships non-empty HackerTube, AiSList, and JetBrains Mono assets", () => {
    const videos = readFileSync(path.join(root, "extension/assets/seeds/hn-videos.txt"), "utf8")
      .trim()
      .split("\n");
    const slop = readFileSync(path.join(root, "extension/assets/seeds/slop-channels.txt"), "utf8")
      .trim()
      .split("\n");
    const fontStat = statSync(
      path.join(root, "extension/assets/fonts/jetbrains-mono-regular.woff2"),
    );

    expect(videos.length).toBeGreaterThan(6000);
    expect(slop.length).toBeGreaterThan(50000);
    expect(fontStat.size).toBeGreaterThan(20000);
  });

  it("enforces JetBrains Mono only and better-ui CSS rules in theme.css", () => {
    const css = readFileSync(path.join(root, "extension/ui/theme.css"), "utf8");
    expect(css).toContain("JetBrains Mono");
    expect(css).not.toContain("Crimson Pro");
    expect(css).not.toMatch(/transition\s*:\s*all\b/);
    expect(css).toContain("@media (hover: hover)");
    expect(css).toContain("prefers-reduced-motion");
    expect(css).toContain("overscroll-behavior: contain");
    expect(css).toContain("align-items: center");
  });

  it("covers YouTube, Twitter, Instagram zero-bloat UI rules", () => {
    const ytCss = readFileSync(path.join(root, "extension/styles/youtube.css"), "utf8");
    const ytContent = readFileSync(path.join(root, "src/content/youtube.ts"), "utf8");
    expect(ytCss).toContain("voice-search-button");
    expect(ytCss).toContain("ytd-feed-filter-chip-bar-renderer");
    expect(ytCss).toContain("#frosted-glass");
    expect(ytCss).toContain("data-sieve-yt-theater");
    expect(ytCss).not.toContain(":has(ytd-watch-flexy");
    expect(ytCss).not.toContain("ytd-masthead:is([dark]");
    expect(ytCss).toContain("Gemini");
    expect(ytCss).not.toContain('html[data-sieve-yt-header="1"] [title*="Gemini" i]');
    expect(ytCss).not.toContain('html[data-sieve-yt-header="1"] [aria-label*="Gemini" i]');
    expect(ytCss).toContain('html[data-sieve-yt-on="1"] ytd-rich-grid-row');
    expect(ytCss).not.toContain("order: -1");
    expect(ytContent).toContain("full-bleed-player");
    expect(ytContent).toContain("yt-navigate-start");
    expect(ytContent).not.toContain('setAttribute("dark"');

    const iconSvg = readFileSync(path.join(root, "extension/icons/icon.svg"), "utf8");
    expect(iconSvg).not.toContain("context-fill #");

    const xCss = readFileSync(path.join(root, "extension/styles/twitter.css"), "utf8");
    expect(xCss).toContain('[href^="/i/premium"]');
    expect(xCss).toContain('[href="/i/money"]');
    expect(xCss).toContain("/creators/studio");
    expect(xCss).toContain('nav[aria-label="Footer"]');
    expect(xCss).toContain('form[role="search"]');
    expect(xCss).toContain("eventHero");
    expect(xCss).not.toContain('[data-testid="cellInnerDiv"]:has([data-testid="placementTracking"])');

    const igCss = readFileSync(path.join(root, "extension/styles/instagram.css"), "utf8");
    expect(igCss).toContain("/explore/people");
    expect(igCss).toContain("data-sieve-ig-right-rail");
    // Hidden feed posts must keep a measurable height or Instagram's list stops advancing.
    const igArticleRules = igCss.split("}").filter((r) => r.includes("article["));
    expect(igArticleRules.length).toBeGreaterThan(0);
    for (const r of igArticleRules) expect(r).not.toMatch(/display:\s*none/);

    expect(detectPlatformFromUrl("https://example.org")).toBeNull();
    expect(detectPlatformFromUrl("chrome://extensions")).toBeNull();
    expect(detectPlatformFromUrl("https://www.youtube.com/watch?v=IS5ycm7VfXg")).toBe("youtube");
    expect(detectPlatformFromUrl("https://x.com/explore")).toBe("x");
    expect(detectPlatformFromUrl("https://www.instagram.com/reels/")).toBe("instagram");
    expect(detectPlatformFromUrl("https://www.tiktok.com/")).toBeNull();
  });

  it("contains zero em dashes across project source, UI, and documentation files", () => {
    const files = walkTextFiles(root);
    const offenders: string[] = [];
    for (const file of files) {
      if (file.endsWith("manifest-and-hygiene.test.ts")) continue;
      const content = readFileSync(file, "utf8");
      if (content.includes("\u2014")) {
        offenders.push(path.relative(root, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});

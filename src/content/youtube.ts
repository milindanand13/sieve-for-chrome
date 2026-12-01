import { isVagueClickbaitTitle } from "../core/dearrow.js";
import { calmTitle, isYouTubeSafeRoute, midFrameThumbUrl } from "../core/dehype.js";
import { isRecord, type FeedItem, type SieveConfig } from "../types.js";
import {
  applyHtmlFlags,
  bootSiteAdapter,
  createDwellTracker,
  createRafScheduler,
  evaluateDomBatch,
  installDimMarker,
  installMidFrameThumbFallback,
  markCard,
  rememberBounded,
  rememberDim,
} from "./shared.js";

// YouTube's newer card layout (yt-lockup-view-model) uses camelCase class names; keep the old ones too.
const TITLE_SEL = "#video-title, .ytLockupMetadataViewModelTitle, .yt-lockup-metadata-view-model__title";
// Sidebar cards on watch pages are bare lockups; home-feed lockups sit inside ytd-rich-item-renderer.
const BARE_LOCKUP = "yt-lockup-view-model:not(ytd-rich-item-renderer yt-lockup-view-model)";
const CARD_SEL = `ytd-rich-item-renderer, ytd-compact-video-renderer, ytd-video-renderer, ytd-grid-video-renderer, ${BARE_LOCKUP}`;

const AI_BUTTON_RE = /\bgemini\b|\bask\s+youtube\b|\bsearch\s+with\s+ai\b|\bask\s+ai\b|^ask$/i;

let activeConfig: SieveConfig | null = null;
const evaluatedDomVideos = new Set<string>();
const dearrowCheckedVideos = new Set<string>();
const dearrowThumbs = new Map<string, string>(); // video id -> DeArrow frame url ("" = none)
let thumbRequestInFlight = false;
const vidOf = (img: HTMLImageElement): string => /ytimg\.com\/vi(?:_webp)?\/([\w-]{11})\//.exec(img.src)?.[1] ?? "";

/** Swaps in the frame DeArrow volunteers picked, when one exists; mid-frame stays the fallback. */
async function applyDeArrowThumbs(): Promise<void> {
  if (!activeConfig?.enabled || !activeConfig.youtube.enabled || !activeConfig.youtube.midFrameThumbs) return;
  // Tagged with the video id, not "done": YouTube reuses image elements for other videos.
  const imgs = [...document.querySelectorAll<HTMLImageElement>('img[src*="ytimg.com/vi"]')].filter(
    (img) => img.dataset.sieveDearrow !== vidOf(img),
  );
  for (const img of imgs) {
    const url = dearrowThumbs.get(vidOf(img));
    if (url === undefined) continue;
    img.dataset.sieveDearrow = vidOf(img);
    if (url) {
      img.dataset.sieveOrigSrc = img.src;
      img.removeAttribute("srcset");
      img.src = url;
    }
  }
  const wanted = [...new Set(imgs.map(vidOf).filter((v) => v && !dearrowThumbs.has(v)))].slice(0, 24);
  if (wanted.length === 0 || thumbRequestInFlight) return;
  thumbRequestInFlight = true;
  try {
    const res: unknown = await chrome.runtime.sendMessage({ type: "RESOLVE_DEARROW_THUMBS", videoIds: wanted });
    if (isRecord(res) && isRecord(res.thumbs)) {
      for (const [vid, url] of Object.entries(res.thumbs)) if (typeof url === "string") dearrowThumbs.set(vid, url);
    }
  } catch {
    // Background unavailable: thumbnails stay as they are.
  } finally {
    thumbRequestInFlight = false;
  }
  if (wanted.some((v) => dearrowThumbs.has(v))) schedulePolish();
}
const trackWatchTitleDwell = createDwellTracker((el) => el.textContent ?? "", 2500);

installMidFrameThumbFallback();

const plainTitles = new Map<string, string>(); // video id -> plain title, applied by id on every pass

/** Edits the existing text node so YouTube can still overwrite it when it reuses the card. */
function setTitleText(el: HTMLElement, text: string): void {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue?.trim()) nodes.push(n as Text);
  if (nodes.length === 1 && nodes[0]) nodes[0].data = text;
  else el.textContent = text;
}

function cardVideoId(card: HTMLElement): string {
  const link = card.querySelector<HTMLAnchorElement>('a[href*="/watch?v="]');
  if (!link) return "";
  try {
    return new URL(link.href, window.location.origin).searchParams.get("v") ?? "";
  } catch {
    return "";
  }
}

/** Puts each plain title on the card that shows that video right now; cards are reused, so never by element. */
function applyPlainTitles(): void {
  document.querySelectorAll<HTMLElement>(CARD_SEL).forEach((card) => {
    const titleEl = card.querySelector<HTMLElement>(TITLE_SEL);
    if (!titleEl) return;
    const vid = cardVideoId(card);
    const plain = plainTitles.get(vid);
    if (plain) {
      const current = titleEl.textContent?.trim() ?? "";
      if (current === plain) return;
      setTitleText(titleEl, plain);
      titleEl.title = `Original title: ${current}`;
      titleEl.dataset.sieveRenamed = vid;
    } else if (titleEl.dataset.sieveRenamed) {
      // Reused for another video: drop the old tooltip.
      titleEl.removeAttribute("title");
      delete titleEl.dataset.sieveRenamed;
    }
  });
}

async function resolveVagueDomTitles(): Promise<void> {
  if (!activeConfig?.enabled || !activeConfig.youtube.enabled || !activeConfig.youtube.dearrowTitles) {
    return;
  }
  applyPlainTitles();

  const rawByVid = new Map<string, string>();
  document.querySelectorAll<HTMLElement>(CARD_SEL).forEach((card) => {
    const vid = cardVideoId(card);
    if (!vid || dearrowCheckedVideos.has(vid)) return;
    // Over the 16-id request cap: leave unchecked so a later pass retries it.
    if (rawByVid.size >= 16 && !rawByVid.has(vid)) return;
    const raw = card.querySelector<HTMLElement>(TITLE_SEL)?.textContent?.trim() ?? "";
    if (!raw) return;
    // Dimmed videos get a plain title too: you still want to know what is in them.
    // Not marked checked until it qualifies, so a card dimmed later is picked up then.
    if (!isVagueClickbaitTitle(raw) && card.dataset.sieveDim !== "1") return;
    if (!rememberBounded(dearrowCheckedVideos, vid)) return;
    rawByVid.set(vid, raw);
  });

  if (rawByVid.size === 0) return;

  try {
    const res: unknown = await chrome.runtime.sendMessage({
      type: "RESOLVE_DEARROW_TITLES",
      videoIds: [...rawByVid.keys()],
      titles: Object.fromEntries(rawByVid),
    });
    if (!isRecord(res) || !isRecord(res.titles)) return;
    for (const [vid, curated] of Object.entries(res.titles)) {
      if (!rawByVid.has(vid) || typeof curated !== "string" || !curated) continue;
      plainTitles.set(vid, activeConfig?.youtube.calmTitles ? calmTitle(curated) : curated);
    }
    applyPlainTitles();
  } catch {
    // Mirror or background unavailability leaves original titles intact.
  }
}

function enforceRouteGuards(): void {
  if (!activeConfig?.enabled || !activeConfig.youtube.enabled || !activeConfig.youtube.hideShorts) {
    return;
  }
  const path = window.location.pathname;
  if (path.startsWith("/shorts/") || path === "/shorts" || path.startsWith("/playables")) {
    window.location.replace("https://www.youtube.com/");
  }
}

function hideGeminiAndAskButtons(): void {
  document
    .querySelectorAll<HTMLElement>(
      "ytd-masthead button, ytd-masthead a, ytd-masthead [role='button'], ytd-watch-metadata button, ytd-watch-metadata a",
    )
    .forEach((el) => {
      if (el.dataset.sieveYtAsk === "1") return;
      const aria = (el.getAttribute("aria-label") ?? "").trim();
      const title = (el.getAttribute("title") ?? "").trim();
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      if (AI_BUTTON_RE.test(aria) || AI_BUTTON_RE.test(title) || AI_BUTTON_RE.test(text)) {
        const wrapper =
          el.closest<HTMLElement>(
            "yt-button-view-model, ytd-button-renderer, ytd-topbar-menu-button-renderer",
          ) ?? el;
        wrapper.dataset.sieveYtAsk = "1";
      }
    });
}

async function evaluateUnfilteredDomCards(): Promise<void> {
  if (!activeConfig?.enabled || !activeConfig.youtube.enabled || !activeConfig.youtube.caliberFilter) {
    return;
  }
  if (isYouTubeSafeRoute(window.location.href)) return;

  const cards = document.querySelectorAll<HTMLElement>(
    CARD_SEL, // includes search results: the first screen is server-rendered, so the JSON path never sees it
  );
  const batch: FeedItem[] = [];
  const cardById = new Map<string, HTMLElement>();

  cards.forEach((card) => {
    const watchLink = card.querySelector<HTMLAnchorElement>('a[href*="/watch?v="]');
    if (!watchLink) return;
    let vid = "";
    try {
      vid = new URL(watchLink.href, window.location.origin).searchParams.get("v") ?? "";
    } catch {
      return;
    }
    if (!vid || card.dataset.sieveSeen === vid || evaluatedDomVideos.has(vid)) return;
    const titleEl = card.querySelector<HTMLElement>(
      `${TITLE_SEL}, h3`,
    );
    const title = titleEl?.textContent?.trim() ?? "";
    if (!title || !rememberBounded(evaluatedDomVideos, vid)) return;
    card.dataset.sieveSeen = vid; // set after the title loads; cards are reused, so key by id

    const chanLink = card.querySelector<HTMLAnchorElement>('a[href^="/@"], a[href^="/channel/"]');
    const href = chanLink?.getAttribute("href") ?? "";
    const handle = href.startsWith("/@")
      ? href.slice(1).split("/")[0]
      : chanLink?.textContent?.trim() || undefined;
    const chanId = href.startsWith("/channel/") ? href.split("/")[2] : undefined;

    cardById.set(vid, card);
    batch.push({
      platform: "youtube",
      id: vid,
      creatorId: chanId,
      creatorHandle: handle,
      surface: window.location.pathname === "/watch" ? "watch_next" : "home",
      titleOrText: title,
    });
  });

  await evaluateDomBatch(batch, (id, reason) => {
    rememberDim(id, reason);
    const card = cardById.get(id);
    if (card) markCard(card, reason);
  });
}

function isVisibleWatchTheater(): boolean {
  if (window.location.pathname !== "/watch") return false;
  if (document.fullscreenElement) return true;
  const watchFlexy = document.querySelector<HTMLElement>("ytd-watch-flexy");
  if (!watchFlexy || watchFlexy.hasAttribute("hidden")) return false;
  if (getComputedStyle(watchFlexy).display === "none") return false;
  return (
    watchFlexy.hasAttribute("theater") ||
    watchFlexy.hasAttribute("full-bleed-player") ||
    watchFlexy.hasAttribute("fullscreen")
  );
}

function syncTheaterHeaderTheme(): void {
  const root = document.documentElement;
  if (!root) return;

  const headerActive = Boolean(
    activeConfig?.enabled && activeConfig.youtube.enabled && activeConfig.youtube.cleanHeader,
  );
  if (headerActive && isVisibleWatchTheater()) {
    root.dataset.sieveYtTheater = "1";
  } else {
    delete root.dataset.sieveYtTheater;
  }
}

function polishRenderedCards(): void {
  syncTheaterHeaderTheme();
  if (!activeConfig?.enabled || !activeConfig.youtube.enabled) return;

  if (activeConfig.youtube.midFrameThumbs) {
    document
      .querySelectorAll<HTMLImageElement>('img[src*="ytimg.com/vi"]')
      .forEach((img) => {
        // Already swapped, or the mid-frame failed and fell back: a reused image gets a new src.
        if (img.dataset.sieveThumb === img.src || img.dataset.sieveFallback === img.src) return;
        img.dataset.sieveThumb = img.src;
        if (img.src.includes("/hq2.jpg")) return;
        const next = midFrameThumbUrl(img.src);
        if (next !== img.src) img.src = next;
      });
  }

  if (activeConfig.youtube.calmTitles) {
    document.querySelectorAll<HTMLElement>(TITLE_SEL).forEach((el) => {
      // Keyed by text, not "done": a reused card gets a new title that needs calming too.
      const raw = el.textContent;
      if (!raw || el.dataset.sieveCalm === raw) return;
      const calmed = calmTitle(raw);
      if (calmed !== raw) setTitleText(el, calmed.trim());
      el.dataset.sieveCalm = el.textContent ?? "";
    });
  }

  if (activeConfig.youtube.cleanHeader) {
    hideGeminiAndAskButtons();
  }

  const watchHeading = document.querySelector<HTMLElement>("ytd-watch-metadata h1");
  if (watchHeading) trackWatchTitleDwell(watchHeading);

  void resolveVagueDomTitles();
  void applyDeArrowThumbs();
  void evaluateUnfilteredDomCards();
}

const schedulePolish = createRafScheduler(polishRenderedCards);

function handleNavigationChange(): void {
  syncTheaterHeaderTheme();
  enforceRouteGuards();
  schedulePolish();
}

installDimMarker({
  cardSelector: CARD_SEL,
  cards: () =>
    document.querySelectorAll<HTMLElement>(
      CARD_SEL,
    ),
  idsOf: (card) => [cardVideoId(card)],
});

bootSiteAdapter((cfg) => {
  activeConfig = cfg;
  const ytOn = cfg.enabled && cfg.youtube.enabled;
  applyHtmlFlags({
    sieveYtOn: ytOn ? "1" : "0",
    sieveYtShorts: ytOn && cfg.youtube.hideShorts ? "1" : "0",
    sieveYtHeader: ytOn && cfg.youtube.cleanHeader ? "1" : "0",
  });
  handleNavigationChange();
}, (cfg) => cfg.enabled && cfg.youtube.enabled);

window.addEventListener("yt-navigate-start", (event) => {
  const detail = event instanceof CustomEvent && isRecord(event.detail) ? event.detail : null;
  if (typeof detail?.url === "string") {
    try {
      if (new URL(detail.url, window.location.origin).pathname !== "/watch") {
        delete document.documentElement?.dataset.sieveYtTheater;
        return;
      }
    } catch {
      // Ignore malformed navigation detail URLs.
    }
  }
  syncTheaterHeaderTheme();
});
window.addEventListener("yt-page-data-updated", syncTheaterHeaderTheme);
window.addEventListener("yt-navigate-finish", handleNavigationChange);
window.addEventListener("popstate", handleNavigationChange);
document.addEventListener("fullscreenchange", syncTheaterHeaderTheme);

const observer = new MutationObserver((records) => {
  if (!activeConfig?.enabled || !activeConfig.youtube.enabled) return;
  // hidden/style churn on the player and progress bar must not rerun feed passes; only the watch page's own attributes matter.
  const structural = records.some((r) => r.type === "childList");
  if (!structural && !records.some((r) => (r.target as Element).localName === "ytd-watch-flexy")) return;
  syncTheaterHeaderTheme();
  if (structural) schedulePolish();
});

if (document.documentElement) {
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["theater", "full-bleed-player", "fullscreen", "hidden", "style"],
  });
}

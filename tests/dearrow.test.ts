import { describe, expect, it } from "vitest";
import {
  cleanDeArrowTitle,
  isVagueClickbaitTitle,
  pickBestCommunityThumb,
  lookupDeArrowTitles,
  sha256Prefix4,
} from "../src/core/dearrow.js";

describe("DeArrow k-anonymous title curating", () => {
  it("computes exact 4-char lowercase hex SHA-256 prefix", async () => {
    const prefix = await sha256Prefix4("dQw4w9WgXcQ");
    expect(prefix).toMatch(/^[0-9a-f]{4}$/);
    expect(prefix).toBe("5f6b");
    expect(await sha256Prefix4("")).toBe("e3b0");
  });

  it("flags vague curiosity-gap clickbait titles while sparing descriptive titles", () => {
    expect(isVagueClickbaitTitle("This Changed Everything...")).toBe(true);
    expect(isVagueClickbaitTitle("I Tried Living Underground For 30 Days")).toBe(true);
    expect(isVagueClickbaitTitle("this pocket camera got a HUGE upgrade! (& it's on sale!)")).toBe(true);
    expect(isVagueClickbaitTitle("Lil Durk - What Happened To Virgil ft. Gunna")).toBe(false);
    expect(isVagueClickbaitTitle("What Happened to L.L. Bean?")).toBe(true);
    expect(isVagueClickbaitTitle("Don't Buy a Camera Until You Watch This!")).toBe(true);
    expect(isVagueClickbaitTitle("The only camera you need…Ever")).toBe(true);
    expect(isVagueClickbaitTitle("This NEW Claude Update Literally Changed Everything")).toBe(true);
    expect(isVagueClickbaitTitle("NASA tests the new Artemis heat shield")).toBe(false);
    expect(isVagueClickbaitTitle("Why Nobody Talks About This")).toBe(true);
    expect(
      isVagueClickbaitTitle("Machining a Cycloidal Gearbox on a Manual Lathe"),
    ).toBe(false);
  });

  it("cleans DeArrow > escape prefixes and selects locked or non-negative-vote non-original titles", async () => {
    expect(cleanDeArrowTitle("How >NASA Built the >Apollo Guidance Computer")).toBe(
      "How NASA Built the Apollo Guidance Computer",
    );

    const mockFetch: typeof fetch = async (url) => {
      expect(String(url)).toContain("/api/branding/5f6b");
      return new Response(
        JSON.stringify({
          dQw4w9WgXcQ: {
            titles: [
              {
                title: ">Rick >Astley - Never Gonna Give You Up",
                original: false,
                votes: 3,
                locked: true,
              },
            ],
          },
          untrustedVid1: {
            titles: [
              {
                title: "Spam title",
                original: false,
                votes: -2,
                locked: false,
              },
            ],
          },
        }),
        { status: 200 },
      );
    };

    const resolved = await lookupDeArrowTitles(["dQw4w9WgXcQ"], mockFetch);
    expect(resolved.get("dQw4w9WgXcQ")).toBe("Rick Astley - Never Gonna Give You Up");
    expect(resolved.has("untrustedVid1")).toBe(false);
  });

  it("picks the community thumbnail frame, or none when the original won", () => {
    const frame = { thumbnails: [{ timestamp: 3.7, original: false, votes: 6, locked: false }, { timestamp: null, original: true, votes: 9 }] };
    const original = { thumbnails: [{ timestamp: null, original: true, votes: 2 }, { timestamp: 5, original: false, votes: 0 }] };
    const downvoted = { thumbnails: [{ timestamp: 8, original: false, votes: -1, locked: false }] };
    expect(pickBestCommunityThumb(frame)).toBe(3.7);
    expect(pickBestCommunityThumb(original)).toBeNull();
    expect(pickBestCommunityThumb(downvoted)).toBeNull();
    expect(pickBestCommunityThumb({})).toBeNull();
  });
});

describe("DeArrow batching", () => {
  it("looks up every video, at most 6 requests at a time", async () => {
    const ids = Array.from({ length: 16 }, (_, i) => `batchVid${String(i).padStart(3, "0")}`);
    const byPrefix = new Map<string, string>();
    for (const id of ids) byPrefix.set(await sha256Prefix4(id), id);
    let active = 0;
    let peak = 0;
    const mockFetch: typeof fetch = async (url) => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      const id = byPrefix.get(String(url).slice(-4))!;
      return new Response(JSON.stringify({ [id]: { titles: [{ title: `Title ${id}`, votes: 1 }] } }));
    };

    const resolved = await lookupDeArrowTitles(ids, mockFetch);
    expect(resolved.size).toBe(ids.length);
    expect(peak).toBe(6);
  });
});

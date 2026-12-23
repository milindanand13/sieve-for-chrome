import { describe, expect, it } from "vitest";
import { API_DEFAULT_ENDPOINT, CLAUDE_ENDPOINT, DEFAULT_CONFIG } from "../src/defaults.js";
import { graderModeFor } from "../src/ui/popup.js";

describe("popup grader switch", () => {
  const mode = (endpoint: string, apiKey = "") => graderModeFor({ ...DEFAULT_CONFIG.grader, endpoint, apiKey });

  it("returns to the mode the saved endpoint belongs to", () => {
    expect(mode(DEFAULT_CONFIG.grader.endpoint, "test-key")).toBe("local");
    expect(mode("http://localhost:1234/v1/chat/completions", "test-key")).toBe("local");
    expect(mode("http://[::1]:11434/v1/chat/completions", "test-key")).toBe("local");
    expect(mode("http://192.168.1.20:11434/v1/chat/completions")).toBe("local");
    expect(mode(CLAUDE_ENDPOINT, "test-key")).toBe("claude");
    expect(mode(API_DEFAULT_ENDPOINT, "test-key")).toBe("api");
  });
});

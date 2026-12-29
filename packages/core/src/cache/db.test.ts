import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createCache } from "./db.js";
import type { Decision } from "../types/index.js";
import type { Cache } from "./db.js";

const sampleDecision: Decision = {
  commitSha: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
  filePath: ".github/workflows/ci.yml",
  reason: "Timeout increased due to flaky Selenium tests.",
  confidence: "high",
  recommendation: "Reduce timeout once tests stabilise.",
  isPlaceholder: false,
};

const sampleDecision2: Decision = {
  ...sampleDecision,
  reason: "Updated reason after further investigation.",
  confidence: "medium",
};

const sampleEnrichment = {
  pullRequest: {
    number: 42,
    title: "Fix flaky timeout",
    body: "Closes #99",
  },
};

describe("cache/db", () => {
  let cache: Cache;
  beforeEach(async () => {
    cache = await createCache();
  });

  afterEach(() => {
    cache.close();
  });

  it("getDecision returns null for unknown key", () => {
    expect(cache.getDecision("unknown:key")).toBeNull();
  });

  it("setDecision then getDecision returns original Decision", () => {
    const key = `${sampleDecision.commitSha}::${sampleDecision.filePath}`;
    cache.setDecision(key, sampleDecision);
    const result = cache.getDecision(key);
    expect(result).toEqual(sampleDecision);
  });

  it("setDecision twice with same key overwrites — returns second value", () => {
    const key = `${sampleDecision.commitSha}::${sampleDecision.filePath}`;
    cache.setDecision(key, sampleDecision);
    cache.setDecision(key, sampleDecision2);
    const result = cache.getDecision(key);
    expect(result).toEqual(sampleDecision2);
    expect(result?.reason).toBe(sampleDecision2.reason);
  });

  it("getEnrichment returns null for unknown key", () => {
    expect(cache.getEnrichment("unknown-sha")).toBeNull();
  });

  it("setEnrichment then getEnrichment returns original value", () => {
    cache.setEnrichment("sha123", sampleEnrichment);
    const result = cache.getEnrichment("sha123");
    expect(result).toEqual(sampleEnrichment);
  });

  it("clearAll removes all decisions — countDecisions returns 0", () => {
    cache.setDecision("key1", sampleDecision);
    cache.setDecision("key2", sampleDecision2);
    cache.clearAll();
    expect(cache.countDecisions()).toBe(0);
  });

  it("clearAll removes all enrichments — getEnrichment returns null", () => {
    cache.setEnrichment("sha123", sampleEnrichment);
    cache.clearAll();
    expect(cache.getEnrichment("sha123")).toBeNull();
  });

  it("countDecisions returns correct count after multiple inserts", () => {
    cache.setDecision("key1", sampleDecision);
    cache.setDecision("key2", sampleDecision2);
    cache.setDecision("key3", { ...sampleDecision, commitSha: "abc" });
    expect(cache.countDecisions()).toBe(3);
  });

  it("close can be called twice without throwing", () => {
    expect(() => {
      cache.close();
      cache.close();
    }).not.toThrow();
  });

  it("two separate in-memory instances do not share state", async () => {
    const cache2 = await createCache();
    cache.setDecision("key1", sampleDecision);
    expect(cache2.getDecision("key1")).toBeNull();
    cache2.close();
  });
});

describe("cache/db on disk", () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-cache-test-"));
    dbPath = path.join(dir, "cache.db");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("persists entries across instances, even without close", async () => {
    const first = await createCache(dbPath);
    first.setDecision("key1", sampleDecision);
    first.setDecision("key2", sampleDecision2);
    first.setEnrichment("sha123", sampleEnrichment);

    const second = await createCache(dbPath);
    expect(second.getDecision("key1")).toEqual(sampleDecision);
    expect(second.getDecision("key2")).toEqual(sampleDecision2);
    expect(second.getEnrichment("sha123")).toEqual(sampleEnrichment);
    expect(fs.readdirSync(dir)).toEqual(["cache.db"]);
    first.close();
    second.close();
  });

  it("persists clearAll", async () => {
    const first = await createCache(dbPath);
    first.setDecision("key1", sampleDecision);
    first.clearAll();
    first.close();
    const second = await createCache(dbPath);
    expect(second.countDecisions()).toBe(0);
    second.close();
  });

  it("throws CACHE_INIT_ERROR if the directory does not exist", async () => {
    await expect(
      createCache(path.join(dir, "missing", "cache.db")),
    ).rejects.toMatchObject({ code: "CACHE_INIT_ERROR" });
  });

  it("throws CACHE_INIT_ERROR for a non-SQLite file and leaves it alone", async () => {
    fs.writeFileSync(dbPath, "not a database");
    await expect(createCache(dbPath)).rejects.toMatchObject({
      code: "CACHE_INIT_ERROR",
    });
    expect(fs.readFileSync(dbPath, "utf-8")).toBe("not a database");
  });

  it("throws CACHE_WRITE_ERROR if the cache cannot be written", async () => {
    const cache = await createCache(dbPath);
    fs.rmSync(dir, { recursive: true });
    expect(() => cache.setDecision("key1", sampleDecision)).toThrow(
      expect.objectContaining({ code: "CACHE_WRITE_ERROR" }),
    );
    cache.close();
  });
});

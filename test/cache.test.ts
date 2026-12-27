import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LocalCache, type StorageAreaLike } from "../src/cache/local.js";

function createMemoryStorage(): StorageAreaLike {
  const store = new Map<string, unknown>();
  return {
    async get(keys) {
      if (keys === null) {
        return Object.fromEntries(store.entries());
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of keyList) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
    },
    async remove(keys) {
      const keyList = Array.isArray(keys) ? keys : [keys];
      for (const k of keyList) {
        store.delete(k);
      }
    },
  };
}

describe("LocalCache", () => {
  it("generates and persists a random clientId UUID", async () => {
    const cache = new LocalCache(createMemoryStorage());
    const id1 = await cache.getOrCreateClientId();
    const id2 = await cache.getOrCreateClientId();
    assert.equal(id1, id2);
    assert.match(id1, /^[0-9a-f-]{36}$/i);
  });

  it("stores and retrieves code drafts per problem and preferred language", async () => {
    const cache = new LocalCache(createMemoryStorage());
    assert.equal(await cache.getPreferredLanguage(), "cpp20");
    await cache.setPreferredLanguage("python3");
    assert.equal(await cache.getPreferredLanguage(), "python3");

    assert.equal(await cache.getCodeDraft("cf_2040_C"), null);
    await cache.setCodeDraft("cf_2040_C", "print(42)");
    assert.equal(await cache.getCodeDraft("cf_2040_C"), "print(42)");
  });

  it("invalidates L1 metadata on promptVersion mismatch or expiry", async () => {
    const cache = new LocalCache(createMemoryStorage());
    await cache.setArtifactMeta({
      problemId: "cf_2040_C",
      promptVersion: "v1",
      expiresAt: 2000,
    });

    const valid = await cache.getArtifactMeta("cf_2040_C", "v1", 1000);
    assert.deepEqual(valid, {
      problemId: "cf_2040_C",
      promptVersion: "v1",
      expiresAt: 2000,
    });

    // Prompt version mismatch invalidates
    assert.equal(await cache.getArtifactMeta("cf_2040_C", "v2", 1000), null);

    // Re-store and test expiration
    await cache.setArtifactMeta({
      problemId: "cf_2040_C",
      promptVersion: "v1",
      expiresAt: 2000,
    });
    assert.equal(await cache.getArtifactMeta("cf_2040_C", "v1", 2500), null);
  });
});

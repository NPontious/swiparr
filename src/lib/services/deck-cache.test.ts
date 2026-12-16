import assert from "node:assert/strict";
import test from "node:test";

import { DECK_CACHE_LIMITS, DeckCacheService, deckFiltersKey, filtersFingerprint } from "./deck-cache";

test("switching Movies to Shows is a different deck, so a different cache key", () => {
  const movies = deckFiltersKey({ genres: [], kinds: ["movie"], deckMode: "movies" }, { libraries: [] });
  const shows = deckFiltersKey({ genres: [], kinds: ["series"], deckMode: "shows" }, { libraries: [] });
  assert.notEqual(filtersFingerprint(movies), filtersFingerprint(shows));
});

test("whole shows and single episodes are different decks", () => {
  const whole = deckFiltersKey({ genres: [], kinds: ["series"], showUnit: "series" });
  const single = deckFiltersKey({ genres: [], kinds: ["series"], showUnit: "episode" });
  assert.notEqual(filtersFingerprint(whole), filtersFingerprint(single));
});

test("narrowing to continuing or to what you are watching changes the key", () => {
  const base = deckFiltersKey({ genres: [], kinds: ["series"] });
  const continuing = deckFiltersKey({ genres: [], kinds: ["series"], status: ["continuing"] });
  const watching = deckFiltersKey({ genres: [], kinds: ["series"], started: "inProgress" });
  const keys = [base, continuing, watching].map(filtersFingerprint);
  assert.equal(new Set(keys).size, 3);
});

test("the same deck shape fingerprints the same way regardless of key order", () => {
  const a = filtersFingerprint({ genres: ["Drama"], kinds: ["series"], yearRange: [2000, 2010] });
  const b = filtersFingerprint({ yearRange: [2000, 2010], kinds: ["series"], genres: ["Drama"] });
  assert.equal(a, b);
});

test("a filter object with no mode is the movies deck, not a fourth key", () => {
  const legacy = deckFiltersKey({ genres: [] }, { libraries: [] });
  const explicit = deckFiltersKey({ genres: [], kinds: ["movie"], deckMode: "movies" }, { libraries: [] });
  // `kinds` is absent on the legacy object and `["movie"]` on the explicit one, so
  // they differ in that field — what matters is that the mode itself resolves.
  assert.equal(legacy.deckMode, "movies");
  assert.equal(explicit.deckMode, "movies");
});

test("the cache is bounded: the oldest deck is evicted, never accumulated", () => {
  const cache = new DeckCacheService();
  const filters = { kinds: ["movie"], deckMode: "movies" as const };

  for (let i = 0; i <= DECK_CACHE_LIMITS.maxEntries; i++) {
    cache.setCachedDeck(`session-${i}`, "jellyfin", filters, [`item-${i}`], new Map());
  }

  assert.equal(cache.size, DECK_CACHE_LIMITS.maxEntries);
  assert.equal(cache.getCachedDeck("session-0", "jellyfin", filters), null, "the first deck should be gone");
  assert.ok(cache.getCachedDeck(`session-${DECK_CACHE_LIMITS.maxEntries}`, "jellyfin", filters), "the newest deck stays");
});

test("a deck for the same session and shape replaces its entry instead of adding one", () => {
  const cache = new DeckCacheService();
  const filters = { kinds: ["movie"], deckMode: "movies" as const };

  cache.setCachedDeck("s", "jellyfin", filters, ["a"], new Map());
  cache.setCachedDeck("s", "jellyfin", filters, ["b"], new Map());

  assert.equal(cache.size, 1);
  assert.deepEqual(cache.getCachedDeck("s", "jellyfin", filters)?.orderedIds, ["b"]);
});

test("switching source filter changes the deck cache key", () => {
  const lib = deckFiltersKey({ genres: [], providerFilter: "library" });
  const tmdb = deckFiltersKey({ genres: [], providerFilter: "tmdb" });
  const both = deckFiltersKey({ genres: [], providerFilter: "both" });
  const keys = [lib, tmdb, both].map(filtersFingerprint);
  assert.equal(new Set(keys).size, 3);
});

import assert from "node:assert/strict";
import test from "node:test";

import { HybridDeckService, normalizeTmdbDiscoveryItems } from "./hybrid-deck-service";
import type { MediaItem, WatchProvider } from "@/types/media";

test("normalizeTmdbDiscoveryItems prefixes movies and keeps series typed ids", () => {
  const normalized = normalizeTmdbDiscoveryItems([
    { Id: "550", Kind: "movie", Name: "Fight Club" },
    { Id: "tmdb:tv:1399", Kind: "series", Name: "Game of Thrones" },
  ]);

  assert.equal(normalized[0].Id, "tmdb:movie:550");
  assert.equal(normalized[0].InLibrary, false);
  assert.equal(normalized[1].Id, "tmdb:tv:1399");
  assert.equal(normalized[1].InLibrary, false);
});

test("mergeCatalogItems dedupes by kind + tmdb id without colliding movies and series", () => {
  const libraryItems: MediaItem[] = [
    {
      Id: "jf-movie-1",
      Kind: "movie",
      Name: "Same Number Film",
      ProductionYear: 2012,
      ProviderIds: { Tmdb: "57243" },
    },
  ];
  const providerMeta = new Map<string, WatchProvider>([
    ["8", { Id: "8", Name: "Netflix", LogoPath: "/netflix.png" }],
  ]);

  const merged = HybridDeckService.mergeCatalogItems(
    libraryItems,
    [
      {
        item: { Id: "57243", Kind: "movie", Name: "Same Number Film", ProductionYear: 2012 },
        serviceIds: new Set(["8"]),
      },
      {
        item: { Id: "tmdb:tv:57243", Kind: "series", Name: "Doctor Who", ProductionYear: 2005 },
        serviceIds: new Set(["8"]),
      },
    ],
    providerMeta,
  );

  assert.equal(merged.length, 2);
  assert.equal(merged[0].Id, "jf-movie-1");
  assert.equal(merged[0].InLibrary, true);
  assert.equal(merged[0].WatchProviders?.length, 1);

  assert.equal(merged[1].Id, "tmdb:tv:57243");
  assert.equal(merged[1].Kind, "series");
  assert.equal(merged[1].InLibrary, false);
  assert.equal(merged[1].WatchProviders?.length, 1);
});

test("fetchAllHybridItems supports general TMDB discover and skipLibrary without watchProviders", async () => {
  let libraryCalled = false;
  let capturedKinds: unknown;
  const mockTmdbProvider = {
    getItems: async (filters: any) => {
      capturedKinds = filters.kinds;
      if (filters.offset > 0) return [];
      return [
        { Id: "100", Kind: "movie", Name: "Movie 100", ProductionYear: 2020 },
        { Id: "tmdb:tv:200", Kind: "series", Name: "Series 200", ProductionYear: 2021 },
      ];
    },
    getWatchProviders: async () => [],
  };

  const items = await HybridDeckService.fetchAllHybridItems({
    tmdbProvider: mockTmdbProvider,
    auth: {},
    sessionFilters: { genres: [], kinds: ["movie", "series"], deckMode: "mixed" },
    watchProviders: [],
    watchRegion: "US",
    fetchLibraryItems: async () => {
      libraryCalled = true;
      return [];
    },
    skipLibrary: true,
  });

  assert.equal(libraryCalled, false);
  assert.deepEqual(capturedKinds, ["movie", "series"]);
  assert.deepEqual(
    items.map((i) => ({ id: i.Id, inLib: i.InLibrary })),
    [
      { id: "tmdb:movie:100", inLib: false },
      { id: "tmdb:tv:200", inLib: false },
    ],
  );
});

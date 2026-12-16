import { Filters } from "@/types";
import { MediaItem, WatchProvider } from "@/types/media";
import { HYBRID_MONETIZATION_TYPES, HYBRID_TMDB_MAX_PAGES_PER_PROVIDER } from "@/lib/constants";
import { deckFetchKinds } from "@/lib/deck-mode";
import { itemKind } from "@/lib/media-kind";
import {
  getTmdbProviderId,
  isTmdbSourcedId,
  stripTypedPrefix,
  toStreamingId,
} from "@/lib/providers/item-source";
import { logger } from "@/lib/logger";

export interface StreamingCatalogEntry {
  item: MediaItem;
  serviceIds: Set<string>;
}

/**
 * Ensures TMDB-sourced discovery items carry typed `tmdb:<kind>:<id>` ids and
 * `InLibrary: false` so routes and UI badges treat them consistently.
 */
export function normalizeTmdbDiscoveryItems(items: MediaItem[]): MediaItem[] {
  return items.map((item) => {
    const kind = itemKind(item);
    const bareId = stripTypedPrefix(item.Id);
    const typedId = isTmdbSourcedId(item.Id) ? item.Id : toStreamingId(kind, bareId);
    return {
      ...item,
      Id: typedId,
      InLibrary: false,
    };
  });
}

/**
 * Builds the merged deck for hybrid mode: the user's library (Jellyfin)
 * plus movies/shows streamable on the selected services or general TMDB discover.
 *
 * Titles present in both worlds are deduped by kind + TMDB id (falling back to
 * kind + normalized title + year) - the library card wins and inherits the
 * streaming availability so it can be badged with all sources.
 */
export class HybridDeckService {
  static async fetchAllHybridItems(options: {
    tmdbProvider: any;
    auth: any;
    sessionFilters: Filters | null;
    watchProviders: string[];
    watchRegion: string;
    fetchLibraryItems?: () => Promise<MediaItem[]>;
    skipLibrary?: boolean;
  }): Promise<MediaItem[]> {
    const {
      tmdbProvider,
      auth,
      sessionFilters,
      watchProviders,
      watchRegion,
      fetchLibraryItems,
      skipLibrary = false,
    } = options;

    const libraryPromise = skipLibrary || !fetchLibraryItems
      ? Promise.resolve([] as MediaItem[])
      : fetchLibraryItems();

    const shouldCrawlServices = watchProviders.length > 0;
    const [libraryItems, providerMeta] = await Promise.all([
      libraryPromise,
      shouldCrawlServices ? this.getProviderMeta(tmdbProvider, watchRegion, auth) : Promise.resolve(new Map<string, WatchProvider>()),
    ]);

    const streaming = new Map<string, StreamingCatalogEntry>();

    if (shouldCrawlServices) {
      // Saved selections may predate a TMDB_ALLOWED_WATCH_PROVIDERS allowlist -
      // ids without metadata were filtered out and must not feed the deck.
      // Skip the guard when the metadata fetch itself failed (empty map), so a
      // TMDB hiccup doesn't silently drop the whole streaming leg.
      const activeServiceIds = providerMeta.size > 0
        ? watchProviders.filter((id) => providerMeta.has(id))
        : watchProviders;

      // Crawl discover once per selected service (not one union call): only a
      // per-service crawl can attribute each title to the services carrying it.
      await Promise.all(
        activeServiceIds.map(async (serviceId) => {
          const items = await this.fetchCatalogPages(tmdbProvider, auth, sessionFilters, {
            watchProviders: [serviceId],
            watchRegion,
            watchMonetizationTypes: HYBRID_MONETIZATION_TYPES,
          });
          this.recordStreamingItems(streaming, items, serviceId);
        })
      );
    } else {
      // General TMDB Discover (no specific streaming service filter)
      const items = await this.fetchCatalogPages(tmdbProvider, auth, sessionFilters, {
        watchRegion,
      });
      this.recordStreamingItems(streaming, items);
    }

    const merged = this.mergeCatalogItems(libraryItems, streaming.values(), providerMeta, !skipLibrary);

    logger.info(
      `Hybrid deck built: ${libraryItems.length} library items, ${streaming.size} streaming titles, ${merged.length} merged`
    );

    return merged;
  }

  /**
   * Pure deduplication and merge of library items with TMDB discovery entries.
   */
  static mergeCatalogItems(
    libraryItems: MediaItem[],
    streamingEntries: Iterable<StreamingCatalogEntry>,
    providerMeta: Map<string, WatchProvider>,
    markLibrary = true,
  ): MediaItem[] {
    const libraryByKindAndTmdbId = new Map<string, MediaItem>();
    const libraryByKindAndTitleYear = new Map<string, MediaItem>();

    for (const item of libraryItems) {
      if (markLibrary) item.InLibrary = true;
      const kind = itemKind(item);
      const tmdbId = getTmdbProviderId(item);
      if (tmdbId) libraryByKindAndTmdbId.set(`${kind}:${tmdbId}`, item);
      const titleKey = this.titleYearKey(item);
      if (titleKey) libraryByKindAndTitleYear.set(`${kind}:${titleKey}`, item);
    }

    const merged: MediaItem[] = [...libraryItems];
    for (const { item, serviceIds } of streamingEntries) {
      const kind = itemKind(item);
      const bareId = stripTypedPrefix(item.Id);
      const titleKey = this.titleYearKey(item);

      const watchProviderList = Array.from(serviceIds)
        .map((id) => providerMeta.get(id))
        .filter((p): p is WatchProvider => !!p);

      const libraryMatch = libraryByKindAndTmdbId.get(`${kind}:${bareId}`)
        || (titleKey ? libraryByKindAndTitleYear.get(`${kind}:${titleKey}`) : undefined);

      if (libraryMatch) {
        if (watchProviderList.length > 0) {
          libraryMatch.WatchProviders = watchProviderList;
        }
      } else {
        const typedId = isTmdbSourcedId(item.Id) ? item.Id : toStreamingId(kind, bareId);
        merged.push({
          ...item,
          Id: typedId,
          InLibrary: false,
          ...(watchProviderList.length > 0 ? { WatchProviders: watchProviderList } : {}),
        });
      }
    }

    return merged;
  }

  private static recordStreamingItems(
    streaming: Map<string, StreamingCatalogEntry>,
    items: MediaItem[],
    serviceId?: string,
  ): void {
    for (const item of items) {
      const key = `${itemKind(item)}:${stripTypedPrefix(item.Id)}`;
      const existing = streaming.get(key);
      if (existing) {
        if (serviceId) existing.serviceIds.add(serviceId);
      } else {
        streaming.set(key, {
          item,
          serviceIds: serviceId ? new Set([serviceId]) : new Set(),
        });
      }
    }
  }

  private static async getProviderMeta(tmdbProvider: any, watchRegion: string, auth: any): Promise<Map<string, WatchProvider>> {
    try {
      const providers: WatchProvider[] = await tmdbProvider.getWatchProviders(watchRegion, auth);
      return new Map(providers.map((p) => [p.Id, p]));
    } catch (error) {
      logger.error("Error fetching watch provider metadata for hybrid deck:", error);
      return new Map();
    }
  }

  private static async fetchCatalogPages(
    tmdbProvider: any,
    auth: any,
    sessionFilters: Filters | null,
    catalogOptions: {
      watchProviders?: string[];
      watchRegion: string;
      watchMonetizationTypes?: string;
    }
  ): Promise<MediaItem[]> {
    const items: MediaItem[] = [];
    const seenKeys = new Set<string>();
    const kinds = deckFetchKinds(sessionFilters);

    for (let page = 1; page <= HYBRID_TMDB_MAX_PAGES_PER_PROVIDER; page++) {
      try {
        const pageItems = await tmdbProvider.getItems({
          kinds,
          genres: sessionFilters?.genres,
          excludedGenres: sessionFilters?.excludedGenres,
          years: (sessionFilters?.yearRange && sessionFilters.yearRange[0] !== undefined && sessionFilters.yearRange[1] !== undefined)
            ? Array.from({ length: sessionFilters.yearRange[1] - sessionFilters.yearRange[0] + 1 }, (_, i) => sessionFilters.yearRange![0] + i)
            : undefined,
          ratings: sessionFilters?.officialRatings,
          excludedRatings: sessionFilters?.excludedOfficialRatings,
          minCommunityRating: sessionFilters?.minCommunityRating,
          runtimeRange: sessionFilters?.runtimeRange,
          watchProviders: catalogOptions.watchProviders,
          watchRegion: catalogOptions.watchRegion,
          watchMonetizationTypes: catalogOptions.watchMonetizationTypes,
          themes: sessionFilters?.themes,
          excludedThemes: sessionFilters?.excludedThemes,
          tmdbLanguages: sessionFilters?.tmdbLanguages,
          sortBy: "Popular", // Deterministic crawl order; the deck gets seeded-shuffled anyway
          limit: 20,
          offset: (page - 1) * 20,
        }, auth);

        if (pageItems.length === 0) break;

        for (const item of pageItems) {
          if (!item?.Id) continue;
          const key = `${itemKind(item)}:${stripTypedPrefix(item.Id)}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            items.push(item);
          }
        }

        if (pageItems.length < 20) break;
      } catch (error) {
        logger.error("Error fetching TMDB catalog for hybrid deck:", error);
        break;
      }
    }

    return items;
  }

  private static titleYearKey(item: MediaItem): string | undefined {
    if (!item.Name || !item.ProductionYear) return undefined;
    return `${item.Name.trim().toLowerCase()}|${item.ProductionYear}`;
  }
}

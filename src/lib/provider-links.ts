import { TMDB_MOVIE_BASE_URL, TMDB_TV_BASE_URL } from "@/lib/constants";
import { itemKind } from "@/lib/media-kind";
import { isTmdbSourcedId, kindFromId, stripTypedPrefix } from "@/lib/providers/item-source";
import { ProviderType } from "@/lib/providers/types";
import type { MediaItem } from "@/types/media";

interface ProviderDetailsUrlParams {
  provider: ProviderType | string;
  serverPublicUrl: string;
  machineId?: string | null;
  itemId: string;
}

export function getProviderDetailsUrl({ provider, serverPublicUrl, machineId, itemId }: ProviderDetailsUrlParams): string {
  const base = (serverPublicUrl || "").replace(/\/+$/, "");

  if (provider === ProviderType.PLEX) {
    const context = 'source:content.library~0~2'
    const key = encodeURIComponent(`/library/metadata/${itemId}`);
    const plexContext = encodeURIComponent(context || "source:content.library~0~2");
    const machineSegment = machineId ? `/server/${machineId}` : "";
    return `${base}/web/index.html#!${machineSegment}/details?key=${key}&context=${plexContext}`;
  }

  return `${base}/web/index.html#/details?id=${itemId}&context=home`;
}

/**
 * Which server a member's link should point at.
 *
 * The instance URL from the environment is only a fallback: it names the server in
 * compose, which is not necessarily the one the member logged into. Someone with two
 * Jellyfin servers opened the second one here, and every Watch button sent them to the
 * first (#99). `/api/session` answers with the member's own `serverUrl`, so wherever a
 * link leaves this app it is built from that first — the same order `/api/v1/media/:id`
 * already uses on the server side.
 */
export function detailsServerUrl(
  sessionServerUrl: string | null | undefined,
  runtimeServerUrl: string | null | undefined,
): string {
  return sessionServerUrl?.trim() || runtimeServerUrl?.trim() || "";
}

export interface ArrAddLink {
  target: "radarr" | "sonarr";
  label: string;
  url: string;
}

/**
 * Builds a Radarr/Sonarr "Add" link for TMDB-sourced or standalone TMDB items
 * when the corresponding service URL is configured.
 */
export function getArrAddLink(params: {
  item: Pick<MediaItem, "Id" | "Kind" | "InLibrary">;
  activeProvider?: string | null;
  radarrUrl?: string | null;
  sonarrUrl?: string | null;
}): ArrAddLink | null {
  const { item, activeProvider, radarrUrl, sonarrUrl } = params;
  if (!item?.Id || item.InLibrary === true) return null;

  const isTmdbItem = isTmdbSourcedId(item.Id) || activeProvider === ProviderType.TMDB;
  if (!isTmdbItem) return null;

  const kind = kindFromId(item.Id) ?? itemKind(item);
  if (kind !== "movie" && kind !== "series") return null;

  const tmdbId = stripTypedPrefix(item.Id);
  if (!/^\d+$/.test(tmdbId)) return null;

  const rawBase = kind === "movie" ? radarrUrl : sonarrUrl;
  const base = rawBase?.trim().replace(/\/+$/, "");
  if (!base) return null;

  return {
    target: kind === "movie" ? "radarr" : "sonarr",
    label: kind === "movie" ? "Add to Radarr" : "Add to Sonarr",
    url: `${base}/add/new?term=tmdb:${tmdbId}`,
  };
}

/** Builds the external TMDB movie or TV page URL for an item. */
export function getTmdbExternalUrl(item: Pick<MediaItem, "Id" | "Kind">): string {
  const kind = kindFromId(item.Id) ?? itemKind(item);
  const base = kind === "series" ? TMDB_TV_BASE_URL : TMDB_MOVIE_BASE_URL;
  return `${base}/${stripTypedPrefix(item.Id)}`;
}

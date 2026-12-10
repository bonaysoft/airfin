import type { CacheStore } from '../cache';
import type { Candidate, CandidateName } from './match';

const TMDB_API_BASE = 'https://api.themoviedb.org/3';
const TMDB_CACHE_TTL_SECONDS = 86_400; // 24 hours
const TICKS_PER_MINUTE = 60 * 10_000_000;

export interface TmdbPerson {
  Name: string;
  Id: string;
  Role?: string;
  Type: 'Actor' | 'Director' | 'Writer';
  PrimaryImageTag?: string;
}

function profilePathToTag(profilePath?: string | null): string | undefined {
  if (!profilePath) return undefined;
  return profilePath.replace(/^\//, '').replace(/\.[^.]+$/, '') || undefined;
}

export interface TmdbStudio {
  Name: string;
  Id: string;
}

export interface TmdbCollectionSummary {
  id: number;
  name: string;
  posterPath?: string;
  backdropPath?: string;
}

export interface TmdbCollectionMetadata {
  id: number;
  name: string;
  overview?: string;
  posterPath?: string;
  backdropPath?: string;
}

export interface TmdbMovieMetadata {
  tmdbId: number;
  imdbId?: string;
  title: string;
  originalTitle?: string;
  overview?: string;
  year?: number;
  premiereDate?: string;
  communityRating?: number;
  genres: string[];
  people: TmdbPerson[];
  studios: TmdbStudio[];
  posterPath?: string;
  backdropPath?: string;
  runtimeTicks?: number;
  collection?: TmdbCollectionSummary;
}

export interface TmdbSeriesMetadata {
  tmdbId: number;
  title: string;
  originalTitle?: string;
  overview?: string;
  year?: number;
  premiereDate?: string;
  communityRating?: number;
  genres: string[];
  people: TmdbPerson[];
  studios: TmdbStudio[];
  posterPath?: string;
  backdropPath?: string;
}

export interface TmdbSeasonMetadata {
  seasonNumber: number;
  title: string;
  overview?: string;
  premiereDate?: string;
  posterPath?: string;
}

export interface TmdbEpisodeMetadata {
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  overview?: string;
  premiereDate?: string;
  communityRating?: number;
  stillPath?: string;
  runtimeTicks?: number;
}

export class TmdbClient {
  private readonly apiKey?: string;
  // Set only for a TMDB-compatible proxy given in place of TMDB itself.
  private readonly proxyBaseUrl?: string;
  private readonly language: string;
  private readonly cache: CacheStore;
  private readonly fetchFn: typeof fetch;

  constructor(options: {
    apiKey?: string;
    // A TMDB-compatible API to use instead of TMDB, such as a proxy that holds the key. Without
    // an apiKey the client sends no credentials to it.
    baseUrl?: string;
    language?: string;
    cache: CacheStore;
    fetchFn?: typeof fetch;
  }) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.proxyBaseUrl = options.baseUrl?.trim().replace(/\/+$/, '') || undefined;
    this.language = options.language || 'zh-CN';
    this.cache = options.cache;
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  public get isConfigured(): boolean {
    return Boolean(this.apiKey || this.proxyBaseUrl);
  }

  private async request<T>(path: string, params: Record<string, string> = {}): Promise<T | null> {
    if (!this.isConfigured) return null;

    const url = new URL(`${this.proxyBaseUrl ?? TMDB_API_BASE}${path}`);
    const isBearer = Boolean(this.apiKey && (this.apiKey.startsWith('eyJ') || this.apiKey.length > 64));
    if (this.apiKey && !isBearer) {
      url.searchParams.set('api_key', this.apiKey);
    }
    for (const [k, v] of Object.entries(params)) {
      if (v) url.searchParams.set(k, v);
    }

    const cacheKey = `tmdb:v1:${path}:${new URLSearchParams(params).toString()}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as T;
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (isBearer) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const res = await this.fetchFn(url.toString(), { headers });
    if (!res.ok) {
      return null;
    }

    const data = (await res.json()) as T;
    await this.cache.put(cacheKey, JSON.stringify(data), {
      ttlSeconds: TMDB_CACHE_TTL_SECONDS,
    });
    return data;
  }

  private toSearchCandidate(
    id: number,
    title: string | undefined,
    originalTitle: string | undefined,
    date: string | undefined,
    type: 'movie' | 'series',
  ): Candidate<number>[] {
    if (!title && !originalTitle) return [];
    const names: CandidateName[] = [];
    if (title) names.push({ value: title, locale: this.language, primary: true });
    if (originalTitle) names.push({ value: originalTitle });
    const year = date?.match(/^\d{4}(?=-|$)/)?.[0];
    return [{ id, names, year: year ? Number(year) : undefined, type }];
  }

  public async searchMovie(query: string, year?: number): Promise<Candidate<number>[]> {
    const params: Record<string, string> = {
      query,
      language: this.language,
      include_adult: 'false',
    };
    if (year) params['year'] = String(year);
    const data = await this.request<{
      results?: Array<{ id: number; title?: string; original_title?: string; release_date?: string }>;
    }>('/search/movie', params).catch(() => null);
    return (
      data?.results?.flatMap(({ id, title, original_title, release_date }) =>
        this.toSearchCandidate(id, title, original_title, release_date, 'movie'),
      ) ?? []
    );
  }

  public async getMovie(tmdbId: number): Promise<TmdbMovieMetadata | null> {
    interface RawMovie {
      id: number;
      imdb_id?: string;
      title?: string;
      original_title?: string;
      overview?: string;
      release_date?: string;
      vote_average?: number;
      runtime?: number;
      poster_path?: string | null;
      backdrop_path?: string | null;
      genres?: Array<{ name: string }>;
      production_companies?: Array<{ id: number; name: string }>;
      belongs_to_collection?: {
        id: number;
        name: string;
        poster_path?: string | null;
        backdrop_path?: string | null;
      } | null;
      credits?: {
        cast?: Array<{ id: number; name: string; character?: string }>;
        crew?: Array<{ id: number; name: string; job?: string }>;
      };
    }

    const primary = await this.request<RawMovie>(`/movie/${tmdbId}`, {
      language: this.language,
      append_to_response: 'credits',
    });
    if (!primary) return null;

    let overview = primary.overview || undefined;
    if (!overview && this.language !== 'en-US') {
      const fallback = await this.request<RawMovie>(`/movie/${tmdbId}`, {
        language: 'en-US',
      });
      overview = fallback?.overview || undefined;
    }

    const people: TmdbPerson[] = [];
    for (const c of (primary.credits?.cast?.slice(0, 10) ?? []) as Array<{
      id: number;
      name: string;
      character?: string;
      profile_path?: string | null;
    }>) {
      const tag = profilePathToTag(c.profile_path);
      people.push({
        Name: c.name,
        Id: String(c.id),
        Role: c.character,
        Type: 'Actor',
        ...(tag ? { PrimaryImageTag: tag } : {}),
      });
    }
    for (const cr of (primary.credits?.crew ?? []) as Array<{
      id: number;
      name: string;
      job?: string;
      profile_path?: string | null;
    }>) {
      if (cr.job === 'Director') {
        const tag = profilePathToTag(cr.profile_path);
        people.push({
          Name: cr.name,
          Id: String(cr.id),
          Role: 'Director',
          Type: 'Director',
          ...(tag ? { PrimaryImageTag: tag } : {}),
        });
      }
    }

    const year = primary.release_date ? Number(primary.release_date.slice(0, 4)) : undefined;
    return {
      tmdbId: primary.id,
      imdbId: primary.imdb_id || undefined,
      title: primary.title || primary.original_title || `Movie ${tmdbId}`,
      originalTitle: primary.original_title || undefined,
      overview,
      year: year && Number.isFinite(year) ? year : undefined,
      premiereDate: primary.release_date || undefined,
      communityRating: primary.vote_average ? Number(primary.vote_average.toFixed(1)) : undefined,
      genres: (primary.genres ?? []).map((g) => g.name),
      people,
      studios: (primary.production_companies ?? [])
        .slice(0, 5)
        .map((s) => ({ Name: s.name, Id: String(s.id) })),
      posterPath: primary.poster_path || undefined,
      backdropPath: primary.backdrop_path || undefined,
      runtimeTicks: primary.runtime ? primary.runtime * TICKS_PER_MINUTE : undefined,
      collection: primary.belongs_to_collection?.id
        ? {
            id: primary.belongs_to_collection.id,
            name: primary.belongs_to_collection.name,
            posterPath: primary.belongs_to_collection.poster_path || undefined,
            backdropPath: primary.belongs_to_collection.backdrop_path || undefined,
          }
        : undefined,
    };
  }

  public async getCollection(collectionId: number): Promise<TmdbCollectionMetadata | null> {
    interface RawCollection {
      id: number;
      name?: string;
      overview?: string;
      poster_path?: string | null;
      backdrop_path?: string | null;
    }

    const primary = await this.request<RawCollection>(`/collection/${collectionId}`, {
      language: this.language,
    });
    if (!primary) return null;

    let overview = primary.overview || undefined;
    if (!overview && this.language !== 'en-US') {
      const fallback = await this.request<RawCollection>(`/collection/${collectionId}`, {
        language: 'en-US',
      });
      overview = fallback?.overview || undefined;
    }

    return {
      id: primary.id,
      name: primary.name || `Collection ${collectionId}`,
      overview,
      posterPath: primary.poster_path || undefined,
      backdropPath: primary.backdrop_path || undefined,
    };
  }

  public async searchSeries(query: string, year?: number): Promise<Candidate<number>[]> {
    const params: Record<string, string> = {
      query,
      language: this.language,
      include_adult: 'false',
    };
    if (year) params['first_air_date_year'] = String(year);
    const data = await this.request<{
      results?: Array<{ id: number; name?: string; original_name?: string; first_air_date?: string }>;
    }>('/search/tv', params).catch(() => null);
    return (
      data?.results?.flatMap(({ id, name, original_name, first_air_date }) =>
        this.toSearchCandidate(id, name, original_name, first_air_date, 'series'),
      ) ?? []
    );
  }

  public async getSeries(tmdbId: number): Promise<TmdbSeriesMetadata | null> {
    interface RawTv {
      id: number;
      name?: string;
      original_name?: string;
      overview?: string;
      first_air_date?: string;
      vote_average?: number;
      poster_path?: string | null;
      backdrop_path?: string | null;
      genres?: Array<{ name: string }>;
      networks?: Array<{ id: number; name: string }>;
      credits?: {
        cast?: Array<{ id: number; name: string; character?: string; profile_path?: string | null }>;
      };
    }

    const primary = await this.request<RawTv>(`/tv/${tmdbId}`, {
      language: this.language,
      append_to_response: 'credits',
    });
    if (!primary) return null;

    let overview = primary.overview || undefined;
    if (!overview && this.language !== 'en-US') {
      const fallback = await this.request<RawTv>(`/tv/${tmdbId}`, { language: 'en-US' });
      overview = fallback?.overview || undefined;
    }

    const year = primary.first_air_date ? Number(primary.first_air_date.slice(0, 4)) : undefined;
    return {
      tmdbId: primary.id,
      title: primary.name || primary.original_name || `Series ${tmdbId}`,
      originalTitle: primary.original_name || undefined,
      overview,
      year: year && Number.isFinite(year) ? year : undefined,
      premiereDate: primary.first_air_date || undefined,
      communityRating: primary.vote_average ? Number(primary.vote_average.toFixed(1)) : undefined,
      genres: (primary.genres ?? []).map((g) => g.name),
      people: (primary.credits?.cast?.slice(0, 10) ?? []).map((c) => {
        const tag = profilePathToTag(c.profile_path);
        return {
          Name: c.name,
          Id: String(c.id),
          Role: c.character,
          Type: 'Actor' as const,
          ...(tag ? { PrimaryImageTag: tag } : {}),
        };
      }),
      studios: (primary.networks ?? [])
        .slice(0, 5)
        .map((n) => ({ Name: n.name, Id: String(n.id) })),
      posterPath: primary.poster_path || undefined,
      backdropPath: primary.backdrop_path || undefined,
    };
  }

  public async getPerson(tmdbPersonId: number): Promise<{
    id: number;
    name: string;
    biography?: string;
    birthday?: string;
    placeOfBirth?: string;
    profilePath?: string;
  } | null> {
    if (!this.isConfigured) return null;
    const data = await this.request<{
      id: number;
      name?: string;
      biography?: string;
      birthday?: string | null;
      place_of_birth?: string | null;
      profile_path?: string | null;
    }>(`/person/${tmdbPersonId}`, { language: this.language });
    if (!data) return null;
    return {
      id: data.id,
      name: data.name || `Person ${tmdbPersonId}`,
      biography: data.biography || undefined,
      birthday: data.birthday || undefined,
      placeOfBirth: data.place_of_birth || undefined,
      profilePath: data.profile_path || undefined,
    };
  }

  public async getPersonProfilePath(tmdbPersonId: number): Promise<string | null> {
    const person = await this.getPerson(tmdbPersonId);
    return person?.profilePath ?? null;
  }

  public async getSeason(tmdbId: number, seasonNumber: number): Promise<TmdbSeasonMetadata | null> {
    interface RawSeason {
      name?: string;
      overview?: string;
      air_date?: string;
      poster_path?: string | null;
    }
    const primary = await this.request<RawSeason>(`/tv/${tmdbId}/season/${seasonNumber}`, {
      language: this.language,
    });
    if (!primary) return null;

    return {
      seasonNumber,
      title: primary.name || `Season ${seasonNumber}`,
      overview: primary.overview || undefined,
      premiereDate: primary.air_date || undefined,
      posterPath: primary.poster_path || undefined,
    };
  }

  public async getEpisode(
    tmdbId: number,
    seasonNumber: number,
    episodeNumber: number,
  ): Promise<TmdbEpisodeMetadata | null> {
    interface RawEpisode {
      name?: string;
      overview?: string;
      air_date?: string;
      vote_average?: number;
      runtime?: number;
      still_path?: string | null;
    }
    const primary = await this.request<RawEpisode>(
      `/tv/${tmdbId}/season/${seasonNumber}/episode/${episodeNumber}`,
      { language: this.language },
    );
    if (!primary) return null;

    let overview = primary.overview || undefined;
    if (!overview && this.language !== 'en-US') {
      const fallback = await this.request<RawEpisode>(
        `/tv/${tmdbId}/season/${seasonNumber}/episode/${episodeNumber}`,
        { language: 'en-US' },
      );
      overview = fallback?.overview || undefined;
    }

    return {
      seasonNumber,
      episodeNumber,
      title: primary.name || `Episode ${episodeNumber}`,
      overview,
      premiereDate: primary.air_date || undefined,
      communityRating: primary.vote_average ? Number(primary.vote_average.toFixed(1)) : undefined,
      stillPath: primary.still_path || undefined,
      runtimeTicks: primary.runtime ? primary.runtime * TICKS_PER_MINUTE : undefined,
    };
  }
}

// Where an item's artwork is served from: a TMDB image path at the size asked for, or the
// absolute URL the host stored, as it is.
export function buildTmdbImageUrl(
  imagePath: string,
  size: 'w342' | 'w500' | 'w780' | 'w1280' | 'original' = 'w780',
): string {
  if (/^https?:\/\//i.test(imagePath)) return imagePath;
  const clean = imagePath.startsWith('/') ? imagePath : `/${imagePath}`;
  return `https://image.tmdb.org/t/p/${size}${clean}`;
}

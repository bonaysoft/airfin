import type { Guess } from './guess';
import { rankCandidates, type Candidate, type CandidateName, type RankedCandidate } from './match';

export interface AlbumCandidateSource {
  id: string;
  title: string;
  names?: readonly CandidateName[];
  releaseYear?: number | null;
  artist?: string | null;
  artists?: readonly string[];
}

/** Rank albums by the titles and names provided by the catalog. */
export function rankAlbumCandidates(
  guess: Guess,
  albums: readonly AlbumCandidateSource[],
): RankedCandidate<string>[] {
  const candidates = albums.map((album): Candidate => ({
    id: album.id,
    names: [{ value: album.title, primary: true }, ...(album.names ?? [])],
    year: album.releaseYear ?? undefined,
    type: 'album',
    credits: [album.artist, ...(album.artists ?? [])].filter(
      (artist): artist is string => Boolean(artist?.trim()),
    ),
  }));
  return rankCandidates(guess, candidates, { type: 'album' });
}

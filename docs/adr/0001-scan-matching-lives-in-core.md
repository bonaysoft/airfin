# 0001 Scan matching lives in core, with the catalogs injected

Status: Accepted

## Context

Two scans were deciding which outside work a stored file is. Core's film chain asked TMDB and took the first result it got back, without checking it. Airtrove's library scan ranked its own results, with rules that only its catalogs needed: a folding table between simplified and traditional Chinese, a list of title variants, and a branch that wanted the title and the artist to agree. Album and book paths were parsed in Airtrove only. A second host would have copied the whole set a third time.

Three ways out. Each host keeps its own matcher and the two drift further apart. Core queries the catalogs itself, which puts a service address and a credential in a library that must not hold either. Or core compares a guess with the candidates a host fetched, each catalog having normalized its own answer first.

## Decision

The third. `@tftt/airfin-core` holds the only implementation of both halves: turning a path into a `Guess` (`parseVideoPath`, `readAlbumGuess`, `readBookGuess`), and `rankCandidates`, which orders `Candidate[]` against a guess: whether a name matched, then whether a maker the guess names is credited, then whether the year matched, then which name matched (one marked primary, then one carrying a language), then the type, then the order the catalog returned. Two names are the same name when their letters and digits are, whatever their punctuation, spacing or case. [spec: matching-1] [spec: matching-2] Catalogs are injected (`MediaCatalog({ tmdb })`), core reads no directory, and TMDB is its only address. A name variant is data, not a rule: TMDB hands over a localized title and an original one, AirMeta hands over `names[]` with a locale and a primary flag, and core strips no words off a title and folds no script into another — except traditional Chinese into simplified, which the catalogue itself applies when it answers a search, so comparing without it would drop works the search had already found. [spec: matching-4]

A catalog's own quirks belong to that catalog, in front of the matcher. Airtrove's title variants and its alias table are not ported; AirMeta supplies the spellings, and every host gets the fix at once. Only the traditional-to-simplified fold came along, because it copies the catalogue rather than guessing for it. [spec: matching-2] [spec: matching-4]

## Consequences

- A host that scans fetches its own catalog and projects the answer into `Candidate`. It may read `credits` (an album's artists, a book's authors) to help its own user choose, and it can refuse a candidate whose name matched while the maker did not, since both are reported; the order itself is core's.
- Only a name the catalog offers matches, so a scan nothing names is filed from its path instead of guessed at. A wrong identity costs a library owner more than a missing one. [spec: matching-5]
- Core's `dependencies` is unchanged and matching stays pure: it is tested without a network, and a new catalog is one projection, not one ranking.
- Adding a name variant for a catalog now means changing that catalog, not core, which is the price of the rule being the same everywhere.

_Rule citations point at `spec/matching.md` scenarios: `spec/rules/` does not exist yet (#23)._
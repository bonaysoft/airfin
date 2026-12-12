# 0001 Scan matching lives in core, with the catalogs injected

Status: Accepted

## Context

Two scans were deciding which outside work a stored file is. Core's film chain asked TMDB and took the first result it got back, without checking it. Airtrove's library scan ranked its own results, with rules that only its catalogs needed: a folding table between simplified and traditional Chinese, a list of title variants, and a branch that wanted the title and the artist to agree. Album and book paths were parsed in Airtrove only. A second host would have copied the whole set a third time.

Three ways out. Each host keeps its own matcher and the two drift further apart. Core queries the catalogs itself, which puts a service address and a credential in a library that must not hold either. Or core compares a guess with the candidates a host fetched, each catalog having normalized its own answer first.

## Decision

AirMeta supplies the names a work and its creators are known by in their respective `names[]` lists. Each entry can carry a locale and a primary flag. A catalog owns which spellings it can vouch for. TMDB, for example, supplies a localized title and an original one.

`@tftt/airfin-core` alone interprets paths, compares names and ranks candidates. It reads no directory and needs no catalog connection for these decisions. `normalizeMatchName` compares letters and digits across punctuation, spacing and case, folding traditional Chinese into simplified as the catalog does. Edition words remain part of a name. [spec: matching-3] [spec: matching-4]

Airtrove fetches the catalog answer, projects work names into candidates and flattens creator names into `artists` or `authors`. It decides whether to file a result using the name and credit evidence core reports. [spec: matching-5] [spec: matching-6]

## Consequences

- Every host gets the same order from `rankCandidates`. A name match comes first, then a matching creator, year, primary flag, locale and type, with catalog order breaking ties. [spec: matching-1] [spec: matching-2]
- A host can decline a name match when the creator differs. A scan that names no candidate keeps its path identity.
- Adding a spelling requires evidence from the catalog. No host needs an alias table or its own matching rules.

_Rule citations point at `spec/matching.md` scenarios: `spec/rules/` does not exist yet (#23)._
# Matching a scan to an outside work

A scan reads a guess out of a path: a film's title and year, an album's title and artist, a book's title and author. A catalog answers with the works it knows, each under every name it goes by. Matching picks the work the guess is about, with one rule for every catalog and nothing but the guess and the candidates to go on.

## Scenarios

- **matching-1: The name and the year pick the work.** Among the candidates, the one a name of the guess names is matched before one it does not, and among several it names, the one whose year the guess gives comes first.
- **matching-2: A source's own name comes first.** A work offered under several names is matched through any of them, and a candidate matched by the name its source prefers comes before one matched by another of its names, or by a name it carries without a language.
- **matching-3: The guess carries what the path says.** An album folder yields the album's title, artist and year; a book file yields the book's title and author, and its ISBN when the path holds one.
- **matching-4: The guess is not widened to fit.** Matching folds no script into another, strips no words off a title, and never requires a title and its creator to agree. A candidate is matched through the spellings it offers, and the spellings it does not offer do not match.
- **matching-5: A work no candidate names is left unidentified.** The scanned file is then filed under what its path says, never under a candidate the guess does not name.
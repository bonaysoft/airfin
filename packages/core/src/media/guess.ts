// What a scan reads out of a path, before any catalog is asked: the title, and whatever else the
// path shows about who made it and when.
export interface Guess {
  title: string;
  creator?: string | null;
  year?: number | null;
  season?: number | null;
  episode?: number | null;
}
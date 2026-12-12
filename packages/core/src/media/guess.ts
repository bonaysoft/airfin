/** What a scan reads from a path before asking a catalog. */
export interface Guess {
  title: string;
  creator?: string | null;
  /** An attribution such as “by” or an author folder fixes which part is the creator. */
  creatorExplicit?: boolean;
  year?: number | null;
  season?: number | null;
  episode?: number | null;
}

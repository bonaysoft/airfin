/** What a scan reads from a path before asking a catalog. */
export interface Guess {
  title: string;
  creator?: string | null;
  /** An attribution such as “by” or an author folder fixes which part is the creator. */
  creatorExplicit?: boolean;
  year?: number | null;
  /** In a two-part book name, the dashed year could instead be the title after an author. */
  yearMayBeTitle?: boolean;
  season?: number | null;
  episode?: number | null;
}

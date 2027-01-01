/** What the offline code needs from a database: both the Neon driver and the node-postgres adapter fit it. */
export type Db = {
  query(text: string, params?: unknown[]): PromiseLike<any[]>;
  transaction(queries: any[]): Promise<any[][]>;
};

/** What the hospital PC says about itself: the banner and the administration page both read it. Safe for the browser (types only). */
export type Status = {
  mode: import("./guard").PcMode;
  reason: import("./switch").Reason | null;
  /** When the offline work began (an ISO time), while there is any. */
  since: string | null;
  /** When the PC last finished copying the web app's data (an ISO time). */
  copiedAt: string | null;
  /** Changes the PC could not put into the web app as they were, not yet looked at. */
  toCheck: number;
  /** For each kind of number the PC may hand out offline, how many are left in its block. */
  numbers: { label: string; left: number }[];
  /** The hourly file of the offline work: when it was last saved and how it went. */
  file: { at: string | null; status: string | null };
  /** The folder the file is copied to as well, when one is set. */
  copyDir: string | null;
  /** How the last return to the web app went. */
  returned: { at: string; applied: number; same: number; toCheck: number } | null;
  /** The last thing that went wrong in the PC's engine, in words. */
  error: string | null;
};

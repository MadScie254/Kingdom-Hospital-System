/** What the offline code needs from a database: both the Neon driver and the node-postgres adapter fit it. */
export type Db = {
  query(text: string, params?: unknown[]): PromiseLike<any[]>;
  transaction(queries: any[]): Promise<any[][]>;
};

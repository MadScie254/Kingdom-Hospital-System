/** A tall section holds one screen still while it is scrolled past. These say which item that screen shows. */
type Box = { height: number; viewport: number; count: number };

/** The item for a section whose top edge is `top` pixels from the top of the window. */
export function stepAt({ top, height, viewport, count }: Box & { top: number }): number {
  const travel = height - viewport;
  if (travel <= 0) return 0;
  const done = Math.min(Math.max(-top / travel, 0), 1);
  return Math.min(Math.floor(done * count), count - 1);
}

/** How far below the section's top edge to scroll so that item `index` shows: the middle of its share of the travel. */
export function scrollFor({ index, height, viewport, count }: Box & { index: number }): number {
  return ((index + 0.5) / count) * Math.max(height - viewport, 0);
}

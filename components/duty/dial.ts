/**
 * The watch: the hospital's eye as a twenty four hour clock. Each ring is an area and each arc a shift,
 * with noon at the top and midnight at the bottom. It draws into an SVG and owns what happens inside it:
 * the light that winds back through the day, the arcs that name a person when touched, and the blink.
 */
import { AREAS, LATE_MINUTES, STALE_HOURS, clock, firstName, hourOf, midnight, shiftAt, type ShiftId } from "@/lib/duty/rules";

export type Segment = { id: number; personId: string; name: string; area: string; shift: ShiftId; in: number; out: number | null };
export type AreaCount = { id: string; name: string; here: number; state: "" | "gap" | "closed" };
export type Sky = "day" | "night";

const NS = "http://www.w3.org/2000/svg";
const CX = 600, CY = 500, HOUR = 36e5, DAY = 24 * HOUR, WIDTH = 14;
const radius = (ring: number) => 166 + ring * 20.5;
const angle = (hour: number) => hour * 15 + 180;
const point = (r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return [(CX + r * Math.sin(a)).toFixed(1), (CY - r * Math.cos(a)).toFixed(1)] as const;
};
function arcPath(r: number, from: number, to: number) {
  const hours = Math.min(23.9, Math.max(0.05, (to - from) / HOUR)), a = angle(hourOf(from));
  return `M${point(r, a).join(" ")}A${r} ${r} 0 ${hours > 12 ? 1 : 0} 1 ${point(r, a + hours * 15).join(" ")}`;
}
function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent: Element) {
  const node = document.createElementNS(NS, tag) as SVGElementTagNameMap[K];
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent.appendChild(node);
  return node;
}
/** The lids, `k` of the way from open to shut. */
function lid(k: number, upper: boolean) {
  const a = upper ? 170 : 830, b = upper ? 54 : 946, mid = upper ? 522 : 478;
  const c = a + (mid - a) * k, e = b + (mid - b) * k;
  return `M100 500C270 ${a} 420 ${b} 600 ${b}C780 ${b} 930 ${a} 1100 500C930 ${c} 780 ${e} 600 ${e}C420 ${e} 270 ${c} 100 500Z`;
}

export function createDial(svg: SVGSVGElement, onChange: (counts: AreaCount[], sky: Sky) => void) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  svg.textContent = "";

  el("circle", { class: "kw-face", cx: CX, cy: CY, r: 425 }, svg);
  el("path", { class: "kw-halfday", d: `M222 ${CY}A378 378 0 0 1 978 ${CY}Z` }, svg);
  el("path", { class: "kw-halfnight", d: `M978 ${CY}A378 378 0 0 1 222 ${CY}Z` }, svg);
  el("path", { class: "kw-lid", d: "M100 500C270 170 420 54 600 52C780 54 930 170 1100 500C930 204 790 74 600 74C410 74 270 204 100 500Z" }, svg);
  el("path", { class: "kw-lid", d: "M1100 500C990 770 830 950 620 956C490 960 385 905 310 806C395 882 490 934 620 932C815 924 975 758 1100 500Z" }, svg);
  const rings = AREAS.map((_, i) => {
    const g = el("g", { class: "kw-ring" }, svg);
    const track = el("circle", { class: "kw-track", cx: CX, cy: CY, r: radius(i) }, g);
    return { g, track, arcs: el("g", {}, g) };
  });
  for (let h = 0; h < 24; h++) {
    const major = h % 6 === 0;
    const [x1, y1] = point(major ? 366 : 368, angle(h)), [x2, y2] = point(376, angle(h));
    el("line", { class: major ? "kw-tick major" : "kw-tick", x1, y1, x2, y2 }, svg);
    if (major) {
      const [x, y] = point(401, angle(h));
      el("text", { class: "kw-hour", x, y }, svg).textContent = String(h).padStart(2, "0");
    }
  }
  const hand = el("line", { class: "kw-hand" }, svg);
  const pupil = el("circle", { class: "kw-pupil", cx: CX, cy: CY, r: 148 }, svg);
  el("ellipse", { class: "kw-glint", cx: 678, cy: 416, rx: 31, ry: 16, transform: "rotate(-12 678 416)" }, svg);
  const above = el("text", { class: "kw-psub", x: CX, y: 446 }, svg);
  const big = el("text", { class: "kw-ptime", x: CX, y: 528 }, svg);
  const below = el("text", { class: "kw-psub", x: CX, y: 576 }, svg);
  const light = el("circle", { class: "kw-light", r: 19, tabindex: 0, role: "slider", "aria-label": "Hour shown", "aria-valuemin": 0, "aria-valuemax": 24 }, svg);
  const shutters = [el("path", { class: "kw-shutter" }, svg), el("path", { class: "kw-shutter" }, svg)];
  shutters.forEach((p) => (p.style.display = "none"));

  let segments: Segment[] = [];
  let known = false; // false until the shifts have been read: an unread ward is not an empty one
  let viewAt: number | null = null; // null means now
  let focus: string | null = null;
  let peek: { name: string; sub: string } | null = null;
  let fresh: number[] = [];
  let total = 0;
  let back: number | undefined;
  let frame: number | undefined;
  let settle: number | undefined;
  let dragging = false;
  const shownTime = () => viewAt ?? Date.now();

  function centre() {
    const t = shownTime();
    if (peek) {
      above.textContent = "";
      big.setAttribute("class", "kw-pname");
      big.textContent = peek.name;
      below.textContent = peek.sub;
      return;
    }
    big.setAttribute("class", "kw-ptime");
    big.textContent = clock(t);
    above.textContent = viewAt === null ? "" : midnight(viewAt) < midnight(Date.now()) ? "Yesterday" : "Today";
    below.textContent = viewAt !== null ? "Touch for now" : known ? `${total} on duty` : "";
  }

  function render(draw = false) {
    const t = shownTime(), hour = hourOf(t);
    const counts: AreaCount[] = [];
    total = 0;

    AREAS.forEach((area, i) => {
      const ring = rings[i];
      ring.arcs.textContent = "";
      const laneEnds: number[] = [];
      const here = new Set<string>();
      const shown = segments
        .filter((s) => s.area === area.id && s.in <= t)
        .map((s) => {
          const live = s.out === null ? t - s.in < STALE_HOURS * HOUR : s.out > t;
          return { s, live, end: live ? t : (s.out ?? s.in) };
        })
        // a shift nobody checked out of, or one that ended most of a day ago, is not drawn
        .filter((x) => x.end > x.s.in && t - x.end < 20 * HOUR)
        .sort((a, b) => a.s.in - b.s.in);
      const placed = shown.map((x) => {
        let lane = laneEnds.findIndex((end) => end <= x.s.in);
        if (lane < 0) lane = laneEnds.push(0) - 1;
        laneEnds[lane] = x.end;
        return { ...x, lane };
      });
      const width = WIDTH / Math.max(1, laneEnds.length);
      for (const { s, live, end, lane } of placed) {
        const r = radius(i) - WIDTH / 2 + (lane + 0.5) * width;
        const stroke = Math.max(3, width - 1.6);
        if (live) here.add(s.personId);
        const path = el("path", { class: live ? "kw-arc" : "kw-arc ended", d: arcPath(r, Math.max(s.in, t - 23.5 * HOUR), end), "stroke-width": stroke }, ring.arcs);
        const label = { name: firstName(s.name), sub: live ? `on since ${clock(s.in)}` : `${clock(s.in)} to ${clock(s.out!)}` };
        path.addEventListener("pointerenter", () => { peek = label; centre(); });
        path.addEventListener("pointerdown", () => { peek = label; centre(); });
        path.addEventListener("pointerleave", () => { peek = null; centre(); });
        const due = shiftAt(s.shift, s.in);
        if (s.in - due.start > LATE_MINUTES * 6e4 && s.in < due.end && due.start > t - 23.5 * HOUR)
          el("path", { class: "kw-arc late", d: arcPath(r, due.start, s.in), "stroke-width": stroke }, ring.arcs);
        if (fresh.includes(s.id)) {
          path.classList.add("fresh");
          // checking in: the rest of the shift sweeps round from now. Checking out: the hours worked draw again.
          const sweep = live && due.end > t ? el("path", { class: "kw-ahead", d: arcPath(r, t, due.end), "stroke-width": stroke }, ring.arcs) : path;
          if (draw && !reduced) {
            const length = sweep.getTotalLength();
            sweep.style.strokeDasharray = String(length);
            sweep.animate([{ strokeDashoffset: length }, { strokeDashoffset: 0 }], { duration: 1200, delay: 260, easing: "cubic-bezier(.45,0,.2,1)", fill: "both" });
          }
        }
      }

      total += here.size;
      const open = hour >= area.from && hour < area.to;
      const gap = known && open && area.cover && here.size === 0;
      ring.track.classList.toggle("gap", gap);
      ring.g.classList.toggle("dim", focus !== null && focus !== area.id);
      counts.push({ id: area.id, name: area.name, here: here.size, state: gap ? "gap" : !open && here.size === 0 ? "closed" : "" });
    });

    const [hx1, hy1] = point(148, angle(hour)), [hx2, hy2] = point(376, angle(hour));
    for (const [k, v] of Object.entries({ x1: hx1, y1: hy1, x2: hx2, y2: hy2 })) hand.setAttribute(k, v);
    light.setAttribute("cx", hx2);
    light.setAttribute("cy", hy2);
    light.setAttribute("aria-valuenow", hour.toFixed(2));
    light.setAttribute("aria-valuetext", clock(t));
    centre();
    onChange(counts, hour >= 6.5 && hour < 18.5 ? "day" : "night");
  }

  function live() {
    window.clearTimeout(back);
    viewAt = null;
    peek = null;
    render();
  }
  function scrubTo(hour: number) {
    let t = midnight(Date.now()) + (Math.round(hour * 12) / 12) * HOUR;
    if (t > Date.now()) t -= DAY;
    viewAt = t;
    peek = null;
    render();
    window.clearTimeout(back);
    back = window.setTimeout(() => { if (!dragging) live(); }, 9000);
  }

  pupil.addEventListener("click", live);
  light.addEventListener("pointerdown", (e) => { dragging = true; light.setPointerCapture(e.pointerId); });
  light.addEventListener("pointerup", () => (dragging = false));
  light.addEventListener("pointercancel", () => (dragging = false));
  light.addEventListener("pointermove", (e) => {
    const matrix = svg.getScreenCTM();
    if (!dragging || !matrix) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
    const deg = ((Math.atan2(p.x - CX, CY - p.y) * 180) / Math.PI + 360) % 360;
    scrubTo(((deg - 180 + 360) % 360) / 15);
  });
  light.addEventListener("keydown", (e) => {
    const step = ({ ArrowLeft: -0.5, ArrowDown: -0.5, ArrowRight: 0.5, ArrowUp: 0.5 } as Record<string, number>)[e.key];
    if (!step) return;
    e.preventDefault();
    scrubTo((hourOf(shownTime()) + step + 24) % 24);
  });

  /* the blink: the eye closes, the record lands, the eye opens */
  function tween(from: number, to: number, ms: number, done: () => void) {
    const start = performance.now();
    (function step() {
      const p = Math.min(1, (performance.now() - start) / ms), k = from + (to - from) * (1 - Math.pow(1 - p, 3));
      shutters[0].setAttribute("d", lid(k, true));
      shutters[1].setAttribute("d", lid(k, false));
      if (p < 1) frame = window.setTimeout(step, 16);
      else done();
    })();
  }
  function blink(mid: () => void) {
    if (reduced) return mid();
    window.clearTimeout(frame);
    shutters.forEach((p) => (p.style.display = ""));
    tween(0, 1, 230, () => { mid(); tween(1, 0, 420, () => shutters.forEach((p) => (p.style.display = "none"))); });
  }

  render(); // the hour, the hand and day or night, before anything is read

  return {
    show(next: Segment[]) { segments = next; known = true; render(); },
    /** A screen that is no longer set up keeps nothing: no shifts, no names under a fingertip. */
    clear() {
      window.clearTimeout(settle);
      window.clearTimeout(back);
      segments = [];
      fresh = [];
      known = false;
      viewAt = peek = null;
      render();
    },
    /** Blink, then draw the shifts that have just started or ended. */
    celebrate(ids: number[]) {
      window.clearTimeout(settle);
      fresh = [];
      live();
      blink(() => { fresh = ids; render(true); });
      settle = window.setTimeout(() => { fresh = []; render(); }, 14_000);
    },
    spotlight(area: string | null) { focus = area; render(); },
    refresh() { if (viewAt === null && !peek) render(); },
    destroy() { window.clearTimeout(back); window.clearTimeout(frame); window.clearTimeout(settle); svg.textContent = ""; },
  };
}
export type Dial = ReturnType<typeof createDial>;

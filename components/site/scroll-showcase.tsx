"use client";

import { useEffect, useRef } from "react";
import { scrollFor, stepAt } from "./showcase-math";

/** Wide and tall enough to hold the panel still. home.css uses the same two numbers. */
const ROOMY = "(min-width: 62rem) and (min-height: 40rem)";

/**
 * Turns the services panel into a scroll story on a roomy screen: the panel stays put while the page is scrolled, and the open
 * group moves on with it. Choosing a name, or following a link to a group, scrolls to that group's place. On small screens,
 * for people who prefer less motion, and with no script, it stays an ordinary list that opens on a click.
 */
export function ScrollShowcase({ children }: { children: React.ReactNode }) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = root.current;
    const section = box?.closest("section");
    if (!box || !section) return;
    const roomy = window.matchMedia(ROOMY);
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    const groups = Array.from(box.querySelectorAll<HTMLDetailsElement>("details"));
    const active = () => roomy.matches && !calm.matches;
    const size = () => ({ height: section.offsetHeight, viewport: window.innerHeight, count: groups.length });
    let shown = -1;
    let frame = 0;

    const show = (index: number) => {
      shown = index;
      groups.forEach((group, i) => {
        if (i === index) group.open = true;
        else if (group.open) group.open = false;
      });
    };
    const follow = () => {
      frame = 0;
      if (!active()) return;
      const index = stepAt({ ...size(), top: section.getBoundingClientRect().top });
      if (index !== shown) show(index);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(follow);
    };
    const go = (index: number) => {
      show(index);
      window.scrollTo({ top: window.scrollY + section.getBoundingClientRect().top + scrollFor({ ...size(), index }) });
    };
    const toHash = () => {
      const index = groups.findIndex((group) => `#${group.id}` === window.location.hash);
      if (index < 0) return;
      if (active()) go(index);
      else show(index);
    };
    const onClick = (e: Event) => {
      const head = (e.target as Element).closest("summary");
      if (!head || !active()) return;
      e.preventDefault();
      go(groups.indexOf(head.parentElement as HTMLDetailsElement));
    };
    // A link to a group, such as one in the hero's orbit, has to work every time. The browser only tells us when the address
    // changes, and a second click on the same link does not change it, so the click itself is handled here.
    const onLink = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const href = (e.target as Element).closest('a[href^="#service-"]')?.getAttribute("href");
      const index = groups.findIndex((group) => `#${group.id}` === href);
      if (!href || index < 0) return;
      if (!active()) return show(index);
      e.preventDefault();
      if (window.location.hash !== href) window.history.pushState(null, "", href);
      go(index);
    };
    const arrange = () => {
      section.toggleAttribute("data-story", active());
      shown = -1;
      follow();
    };

    arrange();
    toHash();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    window.addEventListener("hashchange", toHash);
    roomy.addEventListener("change", arrange);
    calm.addEventListener("change", arrange);
    box.addEventListener("click", onClick);
    document.addEventListener("click", onLink);
    return () => {
      cancelAnimationFrame(frame);
      section.removeAttribute("data-story");
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("hashchange", toHash);
      roomy.removeEventListener("change", arrange);
      calm.removeEventListener("change", arrange);
      box.removeEventListener("click", onClick);
      document.removeEventListener("click", onLink);
    };
  }, []);

  return <div ref={root}>{children}</div>;
}

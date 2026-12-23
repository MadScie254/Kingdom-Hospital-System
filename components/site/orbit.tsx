import type { CSSProperties } from "react";
import { HERO, PHOTOS, SERVICE_GROUPS } from "@/lib/site-content";
import { Pic } from "./pic";

/**
 * The middle of the hero: the hospital's photo in a round frame, like the iris of an eye, with the seven services in orbit round it.
 * Each one is a plain link to its group further down, so it works with no script. home.css places them from --i and --n,
 * and on a phone lets them wrap below the photo.
 */
export function Orbit() {
  return (
    <div className="orbit" style={{ "--n": SERVICE_GROUPS.length } as CSSProperties}>
      <figure className="lens">
        <Pic photo={PHOTOS.grounds} className="lens-photo" priority />
      </figure>
      <ul className="orbit-list" aria-label={HERO.orbitLabel}>
        {SERVICE_GROUPS.map((group, i) => (
          <li key={group.id} style={{ "--i": i } as CSSProperties}>
            <a href={`#service-${group.id}`}>{group.short}</a>
          </li>
        ))}
      </ul>
    </div>
  );
}

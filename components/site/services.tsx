import { PHOTOS, SERVICE_GROUPS, type Photo } from "@/lib/site-content";
import { Pic } from "./pic";

/** The photo beside each group. It sits inside the closed details, so it is not fetched until the group is opened. */
const GROUP_PHOTO: Record<string, Photo> = {
  eye: PHOTOS["eye-surgery"],
  theatre: PHOTOS["eye-surgery"],
  dental: PHOTOS.building,
  hospital: PHOTOS.ward,
  "mother-child": PHOTOS.grounds,
  testing: PHOTOS.laboratory,
  "lab-pharmacy": PHOTOS.laboratory,
};

/**
 * The services directory: seven groups, each a native details element with a shared name, so opening one closes the others.
 * It works with the keyboard and with no JavaScript. On a wide screen home.css sets the names down the left and shows the open
 * group on the right, and ScrollShowcase turns through them as the page is scrolled.
 */
export function Services() {
  return (
    <div className="svc-list">
      {SERVICE_GROUPS.map((group) => (
        <details key={group.id} className="svc" id={`service-${group.id}`} name="service">
          <summary className="svc-head">
            <h3 className="svc-title">{group.title}</h3>
            <span className="svc-chevron" aria-hidden="true" />
          </summary>
          <div className="svc-body">
            <Pic photo={GROUP_PHOTO[group.id]} className="svc-photo" />
            <div className="svc-content">
              <p className="svc-summary">{group.summary}</p>
              <ul className="svc-items">
                {group.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <p className="svc-text">{group.detail}</p>
            </div>
          </div>
        </details>
      ))}
    </div>
  );
}

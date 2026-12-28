import { PageHeader } from "@/components/ui";
import { ONLINE_URL, SHA_NOTE } from "@/lib/offline/mode";

/** Stands in for every SHA screen on the offline hospital PC. */
export function ShaNote() {
  return (
    <PageHeader
      title="SHA"
      description={SHA_NOTE}
      actions={<a className="btn btn-secondary btn-sm" href={ONLINE_URL}>Open the online hospital system</a>}
    />
  );
}

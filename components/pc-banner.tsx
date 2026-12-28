import { FOLLOW_NOTE, offlinePc, ONLINE_URL } from "@/lib/offline/mode";

/** On the hospital PC, tells staff the internet is working and the web app is the place to work. Nothing in the web app. */
export function PcBanner() {
  if (!offlinePc()) return null;
  return (
    <div className="no-print border-b border-[#f1d8a8] bg-warn-50 px-4 py-2 text-center text-[13px] leading-relaxed" role="status">
      {FOLLOW_NOTE}{" "}
      <a className="font-semibold underline" href={ONLINE_URL}>Open the online hospital system</a>
    </div>
  );
}

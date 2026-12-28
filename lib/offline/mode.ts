/** True only in the build made for the hospital PC (`NEXT_PUBLIC_KH_OFFLINE_PC=1` when it was built). */
export const offlinePc = () => process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1";

export const SHA_NOTE = "SHA will soon be available on the offline hospital system. For SHA, use the online hospital system (the web app).";
export const FOLLOW_NOTE = "The internet is working. Use the online hospital system (the web app).";

/** Where the web app (the online hospital system) lives; the PC links to it. */
export const ONLINE_URL = process.env.NEXT_PUBLIC_KH_ONLINE_URL || "https://kingdom-hospital.dmwanjala254.workers.dev";

export const shaLabel = () => (offlinePc() ? "SHA (coming soon)" : "SHA claims");

/** True only in the build made for the hospital PC (`NEXT_PUBLIC_KH_OFFLINE_PC=1` when it was built). */
export const offlinePc = () => process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1";

export const SHA_NOTE = "SHA will soon be available on the offline hospital system. For SHA, use the online hospital system (the web app).";
export const FOLLOW_NOTE = "The internet is working. Use the online hospital system (the web app).";
/** Offline, the PC refuses what cannot be sent back to the web app safely: staff accounts, passwords, e-mail and the check-in administration. */
export const ONLINE_ONLY_NOTE = "This needs the internet. Use the online hospital system (the web app).";
/** While the PC sends its offline work, it takes no new work. */
export const RETURNING_NOTE = "The internet is back. The hospital PC is sending the offline work to the web app. Try again in a minute.";

/** Where the web app (the online hospital system) lives; the PC links to it. */
export const ONLINE_URL = process.env.NEXT_PUBLIC_KH_ONLINE_URL || "https://kingdom-hospital.dmwanjala254.workers.dev";

/**
 * Cookie attributes. The web app is https and marks its cookies Secure. The PC serves plain http on the hospital's own
 * network, where a browser would never send a Secure cookie back.
 */
export const cookieFlags = () => (offlinePc() ? "HttpOnly; SameSite=Lax" : "HttpOnly; Secure; SameSite=Lax");

export const shaLabel = () => (offlinePc() ? "SHA (coming soon)" : "SHA claims");

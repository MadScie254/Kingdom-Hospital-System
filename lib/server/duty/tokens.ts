/**
 * The signed strings check in relies on. All are made with AUTH_SECRET, each kind under its own label,
 * so one kind can never be passed off as another or as a sign-in cookie.
 */
import { QR_SECONDS, SCAN_SECONDS } from "../../duty/rules";
import { cookieFlags } from "../../offline/mode";

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function mac(label: string, text: string): Promise<string> {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET is missing or too short");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`kh-duty:${label}:${text}`))));
}
/** Compares without stopping at the first difference. */
const same = (a: string, b: string) => {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

export async function seal(label: string, value: object): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(value)));
  return `${body}.${await mac(label, body)}`;
}
/** The value inside, or null when the string was not sealed here under this label. Expiry is the caller's `exp`. */
export async function unseal<T extends object>(label: string, token: unknown, now = Date.now()): Promise<T | null> {
  if (typeof token !== "string" || token.length > 2000) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined || !same(sig, await mac(label, body))) return null;
  try {
    const value = JSON.parse(new TextDecoder().decode(fromB64url(body))) as T & { exp?: number };
    return value.exp !== undefined && value.exp <= now ? null : value;
  } catch {
    return null;
  }
}

/** One network: a whole IPv4 address, or the first four groups of an IPv6 one, which a site shares. */
export function netKey(ip: string): string {
  const v4 = ip.replace(/^::ffff:/i, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return v4;
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const front = head ? head.split(":") : [], back = tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
/** A short fingerprint of a network, so the code and the pass never carry an address. */
export const netHash = async (ip: string) => (await mac("net", netKey(ip))).slice(0, 8);

const windowAt = (now: number) => Math.floor(now / (QR_SECONDS * 1000));
/** What the entrance screen's code holds: which screen, which half minute, and which network the screen is on. */
export async function qrToken(screenId: number, ip: string, now = Date.now()): Promise<string> {
  const body = `${screenId}.${windowAt(now).toString(36)}.${await netHash(ip)}`;
  return `${body}.${(await mac("qr", body)).slice(0, 16)}`;
}
/** A code works from the moment it shows until `SCAN_SECONDS` after it has left the screen. */
export async function readQr(token: unknown, now = Date.now()): Promise<{ screenId: number; net: string } | null> {
  if (typeof token !== "string" || token.length > 80) return null;
  const [screen, window, net, sig, extra] = token.split(".");
  if (!screen || !window || !net || !sig || extra !== undefined) return null;
  if (!same(sig, (await mac("qr", `${screen}.${window}.${net}`)).slice(0, 16))) return null;
  const age = windowAt(now) - parseInt(window, 36);
  return age >= 0 && age <= SCAN_SECONDS / QR_SECONDS ? { screenId: Number(screen), net } : null;
}

/**
 * Handed out when a code is scanned, or a staff number is typed on the screen. It lasts a few minutes.
 * For a phone, `at` is when it scanned and `ok` how it was shown to be at the hospital: without `ok` it
 * still has to say where it is. `p` is set only on the entrance screen, where the number said who it is.
 */
export type Pass = { s: number; n: string; exp: number; p?: number; at?: number; ok?: "wifi" | "place" | "any" };
export const sealPass = (pass: Omit<Pass, "exp">, seconds: number, now = Date.now()) => seal("pass", { ...pass, exp: now + seconds * 1000 });
export const readPass = (token: unknown, now = Date.now()) => unseal<Pass>("pass", token, now);

/** A new phone token, and what the database keeps of it. */
export const newToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
export async function tokenHash(token: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(token))), (b) => b.toString(16).padStart(2, "0")).join("");
}
export const PHONE_COOKIE = "kh_phone";
export const SCREEN_COOKIE = "kh_screen";
export const PASS_COOKIE = "kh_pass";
export const cookieOf = (req: Request, name: string) =>
  (req.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(name + "="))?.slice(name.length + 1) || "";
export const setCookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Path=/; ${cookieFlags()}; Max-Age=${maxAge}`;
export const PHONE_MAX_AGE = 365 * 86400;
export const SCREEN_MAX_AGE = 2 * 365 * 86400;
export const screenOf = (req: Request) => unseal<{ id: number }>("screen", cookieOf(req, SCREEN_COOKIE));

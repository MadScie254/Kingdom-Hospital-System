import type { NextConfig } from "next";
import { CHECK_IN_PERMISSIONS, SECURITY_HEADERS } from "./lib/security-headers";

// The hospital PC build (npm run pc:build) is the same code made with NEXT_PUBLIC_KH_OFFLINE_PC=1. The value is fixed at
// build time, so the web app's build always holds "" and never carries the PC's driver.
const PC = process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1";

const config: NextConfig = {
  env: { NEXT_PUBLIC_KH_OFFLINE_PC: PC ? "1" : "" },
  ...(PC ? { output: "standalone" as const, serverExternalPackages: ["pg"] } : {}),
  reactStrictMode: true,
  poweredByHeader: false,
  agentRules: false,
  devIndicators: false,
  // The Cloudflare wrapper adds these itself and leaves alone any already set. Elsewhere, such as Vercel, they come from here.
  async headers() {
    return [
      { source: "/:path*", headers: Object.entries(SECURITY_HEADERS).map(([key, value]) => ({ key, value })) },
      // A later rule wins: the check in page alone may ask a phone where it is.
      { source: "/in", headers: [{ key: "permissions-policy", value: CHECK_IN_PERMISSIONS }] },
    ];
  },
};

export default config;

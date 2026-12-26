import type { NextConfig } from "next";
import { CHECK_IN_PERMISSIONS, SECURITY_HEADERS } from "./lib/security-headers";

const config: NextConfig = {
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

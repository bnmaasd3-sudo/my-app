import type { NextConfig } from "next";

const securityHeaders = [
  // The reader must never be embedded in another site.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), display-capture=()",
  },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  experimental: {
    // The owner panel uploads chapters in batches of about 2MB and figures up
    // to 4MB; Vercel itself caps a request at 4.5MB.
    serverActions: { bodySizeLimit: "4.4mb" },
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The type test's «تكلّم» button types the taker's speech, so the test page alone may use the microphone.
      {
        source: "/:lang/test",
        headers: [
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(self), geolocation=(), display-capture=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;

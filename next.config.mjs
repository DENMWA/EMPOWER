const developmentScriptPolicy = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
const contentSecurityPolicy = `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob: https://*.supabase.co; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'${developmentScriptPolicy}; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.openai.com https://api.stripe.com https://api.resend.com; media-src 'self' blob:; worker-src 'self' blob:; upgrade-insecure-requests`;

if (process.env.VERCEL_GIT_COMMIT_REF === "release/roster-core") {
  if (process.env.VERCEL_ENV !== "preview"
    || process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") !== "https://zszaxthnldhxcrutredp.supabase.co") {
    throw new Error("Roster release builds require the isolated roster staging Supabase project in Vercel Preview.");
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async rewrites() {
    return [{ source: "/.ai/manifest.json", destination: "/api/public/ai-manifest" }];
  },
  async redirects() {
    return [{
      source: "/:path*",
      has: [{ type: "host", value: "empower-opal.vercel.app" }],
      destination: "https://www.empowernotes.org/:path*",
      permanent: true
    }];
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: contentSecurityPolicy },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), geolocation=(), payment=(), usb=()" }
      ]
    }];
  }
};

export default nextConfig;

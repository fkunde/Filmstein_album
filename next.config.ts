import path from "node:path";
import type { NextConfig } from "next";

const standalone = process.env.SNAPFLARE_BUILD_ARTIFACT === "1";
const nextConfig: NextConfig = {
  ...(standalone ? {
    output: "standalone" as const,
    experimental: { cpus: 1, webpackMemoryOptimizations: true },
  } : {}),
  allowedDevOrigins: ["127.0.0.1"],
  outputFileTracingExcludes: {
    "/**": ["./ai-lab/**", "./Preset_Collaction/**", "./storage/**"],
  },
  turbopack: {
    root: path.resolve(__dirname),
  },
};

export default nextConfig;


import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Use standalone output for Docker deployments,
  // but let Vercel manage its own build output.
  output: process.env.VERCEL ? undefined : "standalone",

  outputFileTracingRoot: process.cwd(),
};

export default nextConfig;

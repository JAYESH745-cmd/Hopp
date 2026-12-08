import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@contextbridge/context-engine", "@contextbridge/shared-types", "@contextbridge/validation", "@contextbridge/sync"],
};
export default nextConfig;

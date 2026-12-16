import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';

const nextConfig: NextConfig = {
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  transpilePackages: ['@speakingos/shared'],
  webpack: (config) => {
    // @speakingos/shared is consumed from source (tsconfig paths) and uses
    // NodeNext-style ".js" import specifiers for its TypeScript files;
    // teach webpack to resolve them back to the .ts sources.
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js'],
      '.jsx': ['.tsx', '.jsx'],
    };
    return config;
  },
};

export default nextConfig;

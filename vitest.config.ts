import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['src/**/*.test.{ts,tsx}'], environment: 'node', css: { include: [/booklet\.css(?:\?|$)/] } } });

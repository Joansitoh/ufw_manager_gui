import { defineConfig } from 'vitest/config'

// Generous: every step spawns real shells, which is slow on Windows.
export default defineConfig({ test: { testTimeout: 120_000, maxConcurrency: 4 } })

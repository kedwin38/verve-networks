import type { Config } from 'tailwindcss';

export default {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        noc: {
          bg: '#0b1220',
          panel: '#111a2e',
          border: '#1e293b',
          accent: '#38bdf8',
          ok: '#34d399',
          warn: '#fbbf24',
          crit: '#f87171',
        },
      },
      fontFamily: {
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
  plugins: [],
} satisfies Config;

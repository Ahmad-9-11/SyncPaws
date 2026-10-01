/**
 * Tailwind theme derived verbatim from Design.md — the Apple-style design
 * language that is the single source of truth for colour, type, spacing and
 * radius across the popup, settings and mascot surfaces.
 *
 * Two colour layers:
 *  1. Brand/absolute tokens (action blue, ink, parchment, tile greys …) — fixed
 *     hex values straight from Design.md.
 *  2. Semantic tokens (`surface`, `fg`, `line`, `accent` …) — resolved from CSS
 *     custom properties set in `theme.css`, so they flip with light/dark mode.
 */
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/**/*.{html,ts,tsx}'],
  darkMode: ['class', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        // ---- Brand / absolute (Design.md → colors) ----
        action: { DEFAULT: '#0066cc', focus: '#0071e3', dark: '#2997ff' },
        ink: '#1d1d1f',
        parchment: '#f5f5f7',
        pearl: '#fafafc',
        tile: { 1: '#272729', 2: '#2a2a2c', 3: '#252527' },
        chip: '#d2d2d7',
        hairline: '#e0e0e0',
        divider: '#f0f0f0',
        muted: { DEFAULT: '#7a7a7a', strong: '#333333', soft: '#cccccc' },

        // ---- Semantic (theme-driven via CSS vars in theme.css) ----
        surface: 'rgb(var(--sp-surface) / <alpha-value>)',
        'surface-2': 'rgb(var(--sp-surface-2) / <alpha-value>)',
        'surface-3': 'rgb(var(--sp-surface-3) / <alpha-value>)',
        fg: 'rgb(var(--sp-fg) / <alpha-value>)',
        'fg-muted': 'rgb(var(--sp-fg-muted) / <alpha-value>)',
        'fg-subtle': 'rgb(var(--sp-fg-subtle) / <alpha-value>)',
        line: 'rgb(var(--sp-line) / <alpha-value>)',
        accent: 'rgb(var(--sp-accent) / <alpha-value>)'
      },
      fontFamily: {
        // SF Pro resolves natively on Apple platforms; Inter is the documented
        // cross-platform substitute (Design.md → "Note on Font Substitutes").
        display: [
          'SF Pro Display',
          '-apple-system',
          'BlinkMacSystemFont',
          'Inter',
          'system-ui',
          'sans-serif'
        ],
        text: [
          'SF Pro Text',
          '-apple-system',
          'BlinkMacSystemFont',
          'Inter',
          'system-ui',
          'sans-serif'
        ]
      },
      fontSize: {
        // [size, { lineHeight, letterSpacing }] — Design.md → typography table.
        'display-lg': ['40px', { lineHeight: '1.1', letterSpacing: '0' }],
        'display-md': ['34px', { lineHeight: '1.47', letterSpacing: '-0.374px' }],
        lead: ['28px', { lineHeight: '1.14', letterSpacing: '0.196px' }],
        tagline: ['21px', { lineHeight: '1.19', letterSpacing: '0.231px' }],
        body: ['17px', { lineHeight: '1.47', letterSpacing: '-0.374px' }],
        caption: ['14px', { lineHeight: '1.43', letterSpacing: '-0.224px' }],
        fine: ['12px', { lineHeight: '1.2', letterSpacing: '-0.12px' }],
        micro: ['10px', { lineHeight: '1.3', letterSpacing: '-0.08px' }]
      },
      letterSpacing: {
        tightest: '-0.374px'
      },
      borderRadius: {
        none: '0px',
        xs: '5px',
        sm: '8px',
        md: '11px',
        lg: '18px',
        pill: '9999px'
      },
      spacing: {
        // Design.md → spacing scale (base unit 8px).
        xxs: '4px',
        xs: '8px',
        sm: '12px',
        md: '17px',
        lg: '24px',
        xl: '32px',
        xxl: '48px',
        section: '80px'
      },
      boxShadow: {
        // The single Apple "product" drop-shadow, reserved for imagery/thumbnails.
        product: '3px 5px 30px 0 rgba(0, 0, 0, 0.22)',
        // Elevation for the floating frameless popup itself.
        popup: '0 16px 48px -12px rgba(0, 0, 0, 0.40)'
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'pop-in': {
          '0%': { opacity: '0', transform: 'translateY(6px) scale(0.98)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' }
        }
      },
      animation: {
        'fade-in': 'fade-in 120ms ease-out',
        'pop-in': 'pop-in 140ms cubic-bezier(0.34, 1.56, 0.64, 1)'
      }
    }
  },
  plugins: []
}

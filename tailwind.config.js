/** @type {import('tailwindcss').Config} */
// Single source of truth for the UI palette and type. See DESIGN.md.
export default {
  content: [
    "./index.html",
    "./*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        paper: '#fbfaf6',        // page background
        ink: '#1a1814',          // primary text
        'ink-soft': '#4d483d',   // secondary text (>= 7:1 on paper)
        'ink-faint': '#6b6554',  // tertiary text, still >= 4.5:1 on paper
        rule: '#e3ded0',         // hairline dividers (decorative only)
        control: '#857f6c',      // borders of inputs/buttons (>= 3:1 on paper)
        liberal: '#2547c9',
        conservative: '#b5342a',
      },
      fontFamily: {
        display: ['Fraunces', 'Iowan Old Style', 'Palatino Linotype', 'serif'],
        sans: ['Archivo', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
}

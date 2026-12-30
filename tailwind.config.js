/** @type {import('tailwindcss').Config} */
export default {
  content: ['./client/**/*.{js,jsx,ts,tsx,html}'],
  theme: {
    extend: {
      colors: {
        // Groopy brand colours matching the original palette
        groopy: {
          dark:  '#33332d',
          gold:  '#fff0a5',
          move:  '#468966',
          add:   '#db4105',
          bye:   '#80176B',
          blue:  '#005fdf',
        },
      },
    },
  },
  plugins: [],
};

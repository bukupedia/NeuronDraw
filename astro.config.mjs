import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  // GitHub Pages project site: https://bukupedia.github.io/NeuronDraw/
  site: 'https://bukupedia.github.io',
  base: '/NeuronDraw',
  output: 'static',
  vite: {
    plugins: [tailwindcss()],
  },
});

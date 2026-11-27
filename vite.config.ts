import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset URLs ("./assets/…" instead of "/assets/…"), so the built
  // site works from any folder. GitHub Pages serves this repo under
  // /spectrum-visualizer-demo/, not at the domain root, where absolute URLs
  // would point at files that don't exist.
  base: './',
});

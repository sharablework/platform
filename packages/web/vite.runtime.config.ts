/**
 * The UI component runtime (§9.4): one script and one stylesheet that sandboxed component frames load from the app,
 * with React and the UI kit (and Mantine, for components written before the kit) at the app's own versions. Built after the app, into dist/component-runtime.
 */
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [react(), tailwindcss()],
	define: { 'process.env.NODE_ENV': JSON.stringify('production') },
	build: {
		outDir: 'dist/component-runtime',
		emptyOutDir: true,
		copyPublicDir: false,
		cssCodeSplit: false,
		minify: 'esbuild',
		lib: {
			entry: 'src/component-runtime/main.tsx',
			formats: ['iife'],
			name: 'SharableComponentRuntime',
			fileName: () => 'runtime.js',
			cssFileName: 'runtime',
		},
	},
});

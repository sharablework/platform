import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [react(), tailwindcss()],
	build: {
		rolldownOptions: {
			output: {
				codeSplitting: {
					groups: [
						{
							name: 'tabler-icons',
							test: /@tabler\/icons-react/,
							minShareCount: 2,
						},
					],
				},
			},
		},
	},
	server: {
		port: 5173,
		proxy: { '/api': { target: process.env.SHARABLE_API ?? 'http://localhost:4000' } },
	},
});

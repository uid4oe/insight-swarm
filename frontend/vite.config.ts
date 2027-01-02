import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [react(), tailwindcss()],
	build: {
		rollupOptions: {
			output: {
				experimentalMinChunkSize: 2048,
				manualChunks(id) {
					if (
						id.includes("node_modules/react") ||
						id.includes("node_modules/react-dom") ||
						id.includes("node_modules/scheduler") ||
						id.includes("node_modules/zustand")
					) {
						return "react-vendor";
					}
					if (id.includes("node_modules/sigma") || id.includes("node_modules/graphology")) {
						return "graph-vendor";
					}
					return undefined;
				},
			},
		},
	},
	server: {
		port: 5173,
		proxy: {
			"/api": {
				target: "http://localhost:3000",
				changeOrigin: true,
			},
		},
	},
});

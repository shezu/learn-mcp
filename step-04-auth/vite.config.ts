import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

// cf builds and serves the Worker through Cloudflare's Vite plugin.
export default defineConfig({
	plugins: [cloudflare()],
});

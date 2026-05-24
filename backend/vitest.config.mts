import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const testDirectory = fileURLToPath(new URL("./test", import.meta.url));

export default defineConfig({
	test: {
		environment: "node"
	},
	resolve: {
		alias: {
			"cloudflare:workers": `${testDirectory}/stubs/cloudflare-workers.ts`,
			"cloudflare:node": `${testDirectory}/stubs/cloudflare-node.ts`
		}
	}
});

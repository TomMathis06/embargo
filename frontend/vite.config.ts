import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Le navigateur ne parle jamais directement à l'API d'administration d'IPFS (port 5001) : seule
// la route « add » est relayée. nginx applique la même règle en production (nginx.conf).
const ipfsApi = process.env.IPFS_API_URL ?? "http://127.0.0.1:5001";
const ipfsGateway = process.env.IPFS_GATEWAY_URL ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api/v0/add": {
        target: ipfsApi,
        changeOrigin: true,
        // Kubo refuse les requêtes d'un navigateur venant d'une autre origine que la sienne.
        configure: (proxy) =>
          proxy.on("proxyReq", (request) => {
            request.setHeader("origin", "http://127.0.0.1:5001");
            request.removeHeader("referer");
          }),
      },
      "/ipfs/": {
        target: ipfsGateway,
        changeOrigin: true,
        // Comme nginx : un document venu d'IPFS ne doit exécuter aucun script.
        configure: (proxy) =>
          proxy.on("proxyRes", (response) => {
            response.headers["content-security-policy"] = "default-src 'none'; sandbox";
            response.headers["x-content-type-options"] = "nosniff";
          }),
      },
    },
  },
});

import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    projects: [
      { extends: true, test: { name: "unit", include: ["src/lib/**/*.test.ts"] } },
      {
        extends: true,
        test: {
          name: "db",
          include: ["src/server/**/*.test.ts"],
          setupFiles: ["test/setup-db-env.ts"],
          globalSetup: ["test/global-setup-db.ts"],
          // Une seule base de test : les fichiers s'exécutent l'un après l'autre.
          fileParallelism: false,
          testTimeout: 30_000,
        },
      },
    ],
  },
});

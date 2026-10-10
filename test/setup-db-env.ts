import { config } from "dotenv";

// Avant tout import de src/server/db : le client Prisma lit DATABASE_URL à sa création.
config({ path: ".env.test", override: true, quiet: true });

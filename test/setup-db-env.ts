import { config } from "dotenv";

// Before any import of src/server/db: the Prisma client reads DATABASE_URL when it is created.
config({ path: ".env.test", override: true, quiet: true });

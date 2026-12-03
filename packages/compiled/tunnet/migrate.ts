import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const connection = postgres(process.env.DATABASE_URL!, { max: 1 });
try {
  await migrate(drizzle(connection), { migrationsFolder: process.argv[2] });
  await connection`ALTER TABLE jwks ADD COLUMN IF NOT EXISTS alg text, ADD COLUMN IF NOT EXISTS crv text`;
} finally {
  await connection.end();
}

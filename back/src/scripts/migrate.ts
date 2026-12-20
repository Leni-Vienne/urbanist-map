import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");

const client = new SQL(url, { max: 1 });
try {
  console.log(`[${new Date().toISOString()}] Applying pending migrations`);
  await migrate(drizzle({ client }), { migrationsFolder: "./drizzle" });
  console.log(`[${new Date().toISOString()}] Migrations complete`);
} finally {
  await client.close();
}

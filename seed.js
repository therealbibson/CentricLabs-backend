require("dotenv").config();

const { connectDb, disconnectDb } = require("./config/db");
const { seedMissingSamples } = require("./utils/seedMissing");

/**
 * Seed script — inserts any sample products/services that are missing
 * from MongoDB, matched by `id` (see utils/seedMissing.js). Safe to run
 * twice, and safe to run after real products have been added: samples
 * that already exist are left alone, and documents that are not samples
 * are never modified or deleted.
 *
 * Usage:
 *   MONGODB_URI=mongodb://localhost:27017/centriclabs npm run seed
 *
 * Requires MongoDB to be running. It does NOT touch orders, quotes,
 * or customers.
 */
async function main() {
  const connected = await connectDb();
  if (!connected) {
    console.error(
      "Seed aborted: set MONGODB_URI and make sure MongoDB is running."
    );
    process.exit(1);
  }

  const seeded = await seedMissingSamples();
  console.log(`Seeded ${seeded.productsInserted} missing product(s).`);
  console.log(`Seeded ${seeded.servicesInserted} missing service(s).`);

  await disconnectDb();
  console.log("Seed complete.");
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});

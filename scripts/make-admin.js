// Make a customer an admin (or take it away):
//   npm run make-admin -- you@example.com          promote
//   npm run make-admin -- you@example.com --revoke  demote
//
// Run it where the backend runs, with the same .env — it reads
// MONGODB_URI from the environment. Roles live in MongoDB, so this
// refuses when no database is connected; the in-memory mode has no
// place to keep a role between restarts.
//
// The customer must already have an account: register on the store
// first (name, email, password), then run this. Once promoted, they
// sign in normally on the storefront and /admin opens for them —
// there is no separate admin login any more.
require("dotenv").config();
const mongoose = require("mongoose");
const CustomerModel = require("../models/Customer");

async function main() {
  const args = process.argv.slice(2);
  const email = args.find((a) => !a.startsWith("--"));
  const revoke = args.includes("--revoke");
  if (!email) {
    console.error("Usage: npm run make-admin -- <email> [--revoke]");
    process.exitCode = 2;
    return;
  }
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error(
      "MONGODB_URI is not set — roles need the database. Add it to the backend .env and run this again."
    );
    process.exitCode = 1;
    return;
  }
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  } catch (err) {
    console.error(
      `Could not connect to MongoDB (${err.message}) — check MONGODB_URI and that MongoDB is running.`
    );
    process.exitCode = 1;
    return;
  }
  const normalized = email.trim().toLowerCase();
  const customer = await CustomerModel.findOne({ email: normalized });
  if (!customer) {
    console.error(
      `No customer with the email ${normalized} — register on the store first, then run this again.`
    );
    await mongoose.disconnect();
    process.exitCode = 1;
    return;
  }
  if (revoke && customer.role === "admin") {
    const admins = await CustomerModel.countDocuments({ role: "admin" });
    if (admins <= 1) {
      console.error(
        "Cannot remove the last admin — make another user admin first."
      );
      await mongoose.disconnect();
      process.exitCode = 1;
      return;
    }
  }
  customer.role = revoke ? "customer" : "admin";
  await customer.save();
  if (revoke) {
    console.log(
      `${customer.name} (${customer.email}) is no longer an admin.`
    );
  } else {
    console.log(
      `${customer.name} (${customer.email}) is now an admin — sign in normally on the storefront to reach /admin.`
    );
  }
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(`make-admin failed: ${err.message}`);
  try {
    await mongoose.disconnect();
  } catch {
    // ignore
  }
  process.exitCode = 1;
});

const mongoose = require("mongoose");

// Customer accounts — the store's own sign-up. There is no separate
// admin login: admins are ordinary customer accounts with role "admin"
// (promote one with `npm run make-admin -- you@example.com`). passwordHash
// is NEVER returned in any API response; only the public shape
// { id, name, email, phone, role, createdAt } leaves the server.
const CustomerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    phone: { type: String, trim: true },
    passwordHash: { type: String, required: true },
    // "customer" by default; "admin" unlocks /admin and admin mail.
    role: {
      type: String,
      enum: ["customer", "admin"],
      default: "customer",
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Customer", CustomerSchema);

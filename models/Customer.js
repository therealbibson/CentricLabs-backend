const mongoose = require("mongoose");

// Customer accounts — the store's own sign-up, separate from the admin
// login (which is a shared password, not an account). passwordHash is
// NEVER returned in any API response; only the public shape
// { id, name, email, phone, createdAt } leaves the server.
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
  },
  { timestamps: true }
);

module.exports = mongoose.model("Customer", CustomerSchema);

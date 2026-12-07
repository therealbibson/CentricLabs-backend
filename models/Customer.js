const mongoose = require("mongoose");

// A saved delivery address. `id` is the store's own reference
// ("AD-…") — the subdocuments carry no Mongo _id of their own, so the
// same shape works in the in-memory store. One address is the default
// and checkout offers it first.
const AddressSchema = new mongoose.Schema(
  {
    _id: false,
    id: { type: String, required: true },
    label: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    address: { type: String, required: true, trim: true },
    city: { type: String, trim: true },
    isDefault: { type: Boolean, default: false },
  }
);

// Customer accounts — the store's own sign-up. There is no separate
// admin login: admins are ordinary customer accounts with role "admin"
// (promote one with `npm run make-admin -- you@example.com`), and
// super admins are the same with role "super_admin" (promote one with
// `npm run make-admin -- you@example.com --super`). Only a super
// admin can add or remove admins. passwordHash is NEVER returned in
// any API response; only the public shape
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
    // Saved delivery addresses, managed in Settings. At most one is
    // the default; the first address saved becomes the default.
    addresses: { type: [AddressSchema], default: [] },
    // Email verification (added after accounts already existed):
    // false until the signup code is entered. Accounts created before
    // this field existed have no value and count as verified — see
    // publicCustomer in components/customers.js.
    emailVerified: { type: Boolean, default: false },
    // Set on every password reset. JWTs issued before it are rejected
    // in the auth middleware, so a reset signs out other sessions.
    passwordChangedAt: { type: Date },
    // Bumped on every password reset. The JWT carries the version it
    // was issued with (pwdVer); a mismatch means the password changed
    // since the token was issued. This is the precise check — iat only
    // has second resolution, so a token issued in the same second as
    // a reset is indistinguishable from a fresh login by time alone.
    tokenVersion: { type: Number, default: 0 },
    // "customer" by default; "admin" unlocks /admin and admin mail;
    // "super_admin" unlocks all of that plus adding/removing admins.
    // Only a super admin can change anyone's role.
    role: {
      type: String,
      enum: ["customer", "admin", "super_admin"],
      default: "customer",
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Customer", CustomerSchema);

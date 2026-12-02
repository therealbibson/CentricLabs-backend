const mongoose = require("mongoose");

// One-time 6-digit email code, for signup verification and password
// reset. The plain code is NEVER stored — only its sha256 hash — so a
// leaked database cannot be used to verify as someone else.
//
// email: lowercase, so "Ada@Example.com" and "ada@example.com" are the
// same inbox. purpose: "signup" or "password-reset" — a signup code can
// never reset a password, and vice versa. attempts: wrong guesses so
// far; at 5 the code is dead and a new one must be requested.
// expiresAt: 10 minutes after issue. used: true once it has verified
// something, so a code can never be replayed.
const AuthCodeSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    codeHash: { type: String, required: true },
    purpose: {
      type: String,
      required: true,
      enum: ["signup", "password-reset"],
    },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    used: { type: Boolean, default: false },
  },
  { timestamps: true }
);

AuthCodeSchema.index({ email: 1, purpose: 1, createdAt: -1 });

module.exports = mongoose.model("AuthCode", AuthCodeSchema);

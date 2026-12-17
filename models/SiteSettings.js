const mongoose = require("mongoose");

// Singleton public site settings edited from the admin dashboard.
// The contact record uses key="contact"; the bank-transfer account
// customers pay into uses key="bank".
const SiteSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    email: { type: String, default: "centurytech.it@gmail.com" },
    phone: { type: String, default: "" },
    whatsapp: { type: String, default: "" },
    address: { type: String, default: "" },
    openingHours: { type: String, default: "" },
    instagram: { type: String, default: "" },
    facebook: { type: String, default: "" },
    x: { type: String, default: "" },
    linkedin: { type: String, default: "" },
    telegram: { type: String, default: "" },
    // Bank details for receiving payments (key="bank" record).
    bankName: { type: String, default: "" },
    accountNumber: { type: String, default: "" },
    accountName: { type: String, default: "" },
    // Homepage hero/storefront image (key="hero" record). Can be an
    // uploaded image URL or a compressed data URI fallback.
    heroImage: { type: String, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.model("SiteSettings", SiteSettingsSchema);

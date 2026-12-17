const { isDbConnected } = require("../config/db");
const SiteSettings = require("../models/SiteSettings");
const { store } = require("../utils/store");

const CONTACT_FIELDS = [
  "email",
  "phone",
  "whatsapp",
  "address",
  "openingHours",
  "instagram",
  "facebook",
  "x",
  "linkedin",
  "telegram",
];

const DEFAULT_CONTACT = {
  email: process.env.STORE_EMAIL || "centurytech.it@gmail.com",
  phone: "",
  whatsapp: "",
  address: "",
  openingHours: "",
  instagram: "",
  facebook: "",
  x: "",
  linkedin: "",
  telegram: "",
};

function cleanContact(input = {}) {
  const contact = {};
  for (const field of CONTACT_FIELDS) {
    const value = input[field];
    contact[field] =
      typeof value === "string" ? value.trim().slice(0, 500) : "";
  }
  if (!contact.email) contact.email = DEFAULT_CONTACT.email;
  return contact;
}

function publicContact(record) {
  return cleanContact({ ...DEFAULT_CONTACT, ...(record || {}) });
}

async function getContactSettings() {
  if (!isDbConnected()) {
    return publicContact(store.contactSettings);
  }
  const record = await SiteSettings.findOne({ key: "contact" }).lean();
  return publicContact(record);
}

async function updateContactSettings(input) {
  const contact = cleanContact(input);
  if (contact.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) {
    const error = new Error("Enter a valid contact email address.");
    error.status = 400;
    throw error;
  }

  if (!isDbConnected()) {
    store.contactSettings = contact;
    return publicContact(contact);
  }

  const record = await SiteSettings.findOneAndUpdate(
    { key: "contact" },
    { $set: contact },
    { new: true, upsert: true, runValidators: true }
  ).lean();
  return publicContact(record);
}

// Bank details for receiving payments — the account customers pay
// into by bank transfer, shown at checkout. Edited in Admin →
// Settings and stored in the database, not in .env. The old
// BANK_NAME / BANK_ACCOUNT_NUMBER / BANK_ACCOUNT_NAME env vars are
// read once, only to seed the database record the first time it is
// missing, so the live account carries over without a gap; after
// that the env vars are ignored and can be deleted. Note the env
// values were filled in swapped (BANK_NAME held the account name,
// BANK_ACCOUNT_NAME held the bank), so the seed maps them to the
// fields they actually describe.
const BANK_FIELDS = ["bankName", "accountNumber", "accountName"];

function cleanBank(input = {}) {
  const bank = {};
  for (const field of BANK_FIELDS) {
    const value = input[field];
    bank[field] =
      typeof value === "string" ? value.trim().slice(0, 200) : "";
  }
  bank.accountNumber = bank.accountNumber.replace(/[\s-]/g, "");
  return bank;
}

function envBankSeed() {
  return cleanBank({
    bankName: process.env.BANK_ACCOUNT_NAME || "",
    accountNumber: process.env.BANK_ACCOUNT_NUMBER || "",
    accountName: process.env.BANK_NAME || "",
  });
}

async function getBankSettings() {
  if (!isDbConnected()) {
    if (!store.bankSettings) store.bankSettings = envBankSeed();
    return cleanBank(store.bankSettings);
  }
  const record = await SiteSettings.findOne({ key: "bank" }).lean();
  if (record) return cleanBank(record);
  // First read after the move from .env: carry the live account into
  // the database so Admin → Settings owns it from here on.
  const seed = envBankSeed();
  await SiteSettings.findOneAndUpdate(
    { key: "bank" },
    { $set: seed },
    { upsert: true, runValidators: true }
  );
  return seed;
}

async function updateBankSettings(input) {
  const bank = cleanBank(input);
  if (!bank.bankName || !bank.accountName) {
    const error = new Error("Enter the bank name and the account name.");
    error.status = 400;
    throw error;
  }
  if (!/^\d{10}$/.test(bank.accountNumber)) {
    const error = new Error(
      "Enter a valid 10-digit account number."
    );
    error.status = 400;
    throw error;
  }

  if (!isDbConnected()) {
    store.bankSettings = bank;
    return cleanBank(bank);
  }

  const record = await SiteSettings.findOneAndUpdate(
    { key: "bank" },
    { $set: bank },
    { new: true, upsert: true, runValidators: true }
  ).lean();
  return cleanBank(record);
}

// Homepage hero image — admin-managed so Abeeb can replace the
// default Centric Labs signboard with a real storefront photo from
// Admin → Settings without a code change.
function cleanHero(input = {}) {
  const imageUrl =
    typeof input.imageUrl === "string"
      ? input.imageUrl.trim().slice(0, 1500000)
      : "";
  return { imageUrl };
}

function validateHero(hero) {
  if (
    hero.imageUrl &&
    !hero.imageUrl.startsWith("https://") &&
    !hero.imageUrl.startsWith("data:image/")
  ) {
    const error = new Error("Upload an image or use a secure https image link.");
    error.status = 400;
    throw error;
  }
}

async function getHeroSettings() {
  if (!isDbConnected()) return cleanHero(store.heroSettings);
  const record = await SiteSettings.findOne({ key: "hero" }).lean();
  return cleanHero(record ? { imageUrl: record.heroImage } : {});
}

async function updateHeroSettings(input) {
  const hero = cleanHero(input);
  validateHero(hero);
  if (!isDbConnected()) {
    store.heroSettings = hero;
    return hero;
  }
  await SiteSettings.findOneAndUpdate(
    { key: "hero" },
    { $set: { heroImage: hero.imageUrl } },
    { upsert: true, runValidators: true }
  );
  return hero;
}

module.exports = {
  CONTACT_FIELDS,
  DEFAULT_CONTACT,
  getContactSettings,
  updateContactSettings,
  BANK_FIELDS,
  getBankSettings,
  updateBankSettings,
  getHeroSettings,
  updateHeroSettings,
};

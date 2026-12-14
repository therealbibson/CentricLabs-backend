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

module.exports = {
  CONTACT_FIELDS,
  DEFAULT_CONTACT,
  getContactSettings,
  updateContactSettings,
};

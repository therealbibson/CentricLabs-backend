/**
 * Customer accounts — business logic / data access.
 * MongoDB when connected, otherwise the in-memory store (utils/store.js).
 *
 * Auth is JWT (jsonwebtoken), signed with JWT_SECRET from the env.
 * Passwords are hashed with bcryptjs (pure JS, 10 rounds) — the hash is
 * never returned in any response, and passwords/hashes/tokens are never
 * logged. If JWT_SECRET is not set, the auth routes refuse with a 503
 * (see routes/auth.js) instead of signing tokens with a fallback.
 */
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { isDbConnected } = require("../config/db");
const CustomerModel = require("../models/Customer");
const { store, newId } = require("../utils/store");

function jwtSecret() {
  return process.env.JWT_SECRET || "";
}

function isJwtConfigured() {
  return Boolean(jwtSecret());
}

function publicCustomer(d) {
  return {
    id: String(d._id ?? d.id),
    name: d.name,
    email: d.email,
    phone: d.phone,
    // Fresh from the DB on every request (see getCustomerById), so a
    // role change takes effect without the customer signing in again.
    role: d.role ?? "customer",
    createdAt: d.createdAt
      ? new Date(d.createdAt).toISOString()
      : new Date().toISOString(),
  };
}

function signToken(customerId) {
  return jwt.sign({ sub: String(customerId) }, jwtSecret(), {
    expiresIn: "7d",
  });
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function validateEmail(email) {
  return (
    typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  );
}

async function findByEmail(email) {
  const normalized = String(email).trim().toLowerCase();
  if (isDbConnected()) {
    return CustomerModel.findOne({ email: normalized }).lean();
  }
  return (
    store.customers.find(
      (c) => String(c.email).toLowerCase() === normalized
    ) ?? null
  );
}

async function findById(id) {
  if (isDbConnected()) {
    return CustomerModel.findById(id).lean();
  }
  return store.customers.find((c) => c.id === String(id)) ?? null;
}

async function registerCustomer({ name, email, phone, password }) {
  if (!name || !String(name).trim()) {
    throw badRequest("Your name is required.");
  }
  if (!validateEmail(email)) {
    throw badRequest("Enter a valid email address.");
  }
  if (!password || String(password).length < 8) {
    throw badRequest("Your password must be at least 8 characters.");
  }
  if (await findByEmail(email)) {
    throw badRequest("An account with this email already exists.");
  }
  const passwordHash = await bcrypt.hash(String(password), 10);
  const doc = {
    name: String(name).trim(),
    email: String(email).trim().toLowerCase(),
    phone: phone ? String(phone).trim() : undefined,
    passwordHash,
    role: "customer",
  };
  let customer;
  if (isDbConnected()) {
    customer = await CustomerModel.create(doc);
    customer = customer.toObject();
  } else {
    customer = {
      ...doc,
      id: newId("CU"),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.customers.push(customer);
  }
  const pub = publicCustomer(customer);
  return { token: signToken(pub.id), customer: pub };
}

async function loginCustomer({ email, password }) {
  // One generic message for both failure modes — never reveal whether
  // the email exists or the password was wrong.
  const invalid = badRequest("Invalid email or password.");
  invalid.status = 401;
  if (!validateEmail(email) || !password) throw invalid;
  const customer = await findByEmail(email);
  if (!customer) throw invalid;
  const ok = await bcrypt.compare(String(password), customer.passwordHash);
  if (!ok) throw invalid;
  const pub = publicCustomer(customer);
  return { token: signToken(pub.id), customer: pub };
}

async function getCustomerById(id) {
  const customer = await findById(id);
  return customer ? publicCustomer(customer) : null;
}

// How many admin users exist — the last one can never be demoted, or
// nobody would be left who can reach /admin.
async function countAdmins() {
  if (isDbConnected()) {
    return CustomerModel.countDocuments({ role: "admin" });
  }
  return store.customers.filter((c) => (c.role ?? "customer") === "admin")
    .length;
}

// Every admin user (for admin mail). In-memory roles only exist while
// the server runs; the make-admin script needs MongoDB for this reason.
async function getAdminCustomers() {
  if (isDbConnected()) {
    const docs = await CustomerModel.find({ role: "admin" }).lean();
    return docs.map(publicCustomer);
  }
  return store.customers
    .filter((c) => (c.role ?? "customer") === "admin")
    .map((c) => publicCustomer({ ...c, _id: undefined }));
}

// Change a customer's role. Returns the updated public shape, or null
// when the id does not exist. Demoting the last admin is refused with a
// 400 — make someone else admin first.
async function setCustomerRole(id, role) {
  if (role !== "admin" && role !== "customer") {
    throw badRequest("role must be 'admin' or 'customer'.");
  }
  const customer = await findById(id);
  if (!customer) return null;
  if (
    role === "customer" &&
    (customer.role ?? "customer") === "admin" &&
    (await countAdmins()) <= 1
  ) {
    const err = new Error(
      "Cannot remove the last admin — make another user admin first."
    );
    err.status = 400;
    throw err;
  }
  if (isDbConnected()) {
    const updated = await CustomerModel.findByIdAndUpdate(
      id,
      { role },
      { new: true }
    ).lean();
    return updated ? publicCustomer(updated) : null;
  }
  const stored = store.customers.find((c) => c.id === String(id));
  if (!stored) return null;
  stored.role = role;
  return publicCustomer(stored);
}

async function getAllCustomers() {
  if (isDbConnected()) {
    const docs = await CustomerModel.find().sort({ createdAt: -1 }).lean();
    return docs.map(publicCustomer);
  }
  return [...store.customers]
    .reverse()
    .map((c) => publicCustomer({ ...c, _id: undefined }));
}

module.exports = {
  isJwtConfigured,
  jwtSecret,
  publicCustomer,
  signToken,
  registerCustomer,
  loginCustomer,
  getCustomerById,
  getAllCustomers,
  countAdmins,
  getAdminCustomers,
  setCustomerRole,
};

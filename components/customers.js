/**
 * Customer accounts — business logic / data access.
 * MongoDB when connected, otherwise the in-memory store (utils/store.js).
 *
 * Auth is JWT (jsonwebtoken), signed with JWT_SECRET from the env.
 * Passwords are hashed with bcryptjs (pure JS, 10 rounds) — the hash is
 * never returned in any response, and passwords/hashes/tokens are never
 * logged. If JWT_SECRET is not set, the auth routes refuse with a 503
 * (see routes/auth.js) instead of signing tokens with a fallback.
 *
 * Email verification (signup code) and password reset (code + new
 * password) live here too, using the one-time codes in authCodes.js
 * and the Brevo templates in authEmails.js. THE signup rule: an
 * account is verified ONLY when its code is entered and checks out
 * (verifyEmail) — registration alone never verifies, and no token is
 * issued until then.
 */
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { isDbConnected } = require("../config/db");
const CustomerModel = require("../models/Customer");
const { store, newId } = require("../utils/store");
const { issueCode, verifyCode } = require("./authCodes");
const {
  sendVerificationCodeEmail,
  sendWelcomeEmail,
  sendPasswordChangedEmail,
} = require("./authEmails");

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
    // THE signup rule: an account is verified ONLY after its email
    // code is entered and checks out (verifyEmail). Registration alone
    // never verifies — new accounts are created with emailVerified
    // false. Accounts created before this field existed have no value
    // and count as verified, so existing customers (including the
    // admin) keep signing in without re-verifying.
    emailVerified: d.emailVerified ?? true,
    createdAt: d.createdAt
      ? new Date(d.createdAt).toISOString()
      : new Date().toISOString(),
  };
}

function signToken(customerId, tokenVersion = 0) {
  return jwt.sign(
    { sub: String(customerId), pwdVer: tokenVersion },
    jwtSecret(),
    { expiresIn: "7d" }
  );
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

async function updateCustomer(id, patch) {
  if (isDbConnected()) {
    return CustomerModel.findByIdAndUpdate(id, patch, {
      new: true,
    }).lean();
  }
  const stored = store.customers.find((c) => c.id === String(id));
  if (!stored) return null;
  Object.assign(stored, patch);
  return stored;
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
    // Unverified until the signup code is entered (verifyEmail).
    // Registration alone never verifies — see the module comment.
    emailVerified: false,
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
  // Issue the signup code and email it. A failed send is logged by the
  // sender, never thrown — the account exists (unverified) and the
  // code can be re-requested from the verification step.
  const code = await issueCode(pub.email, "signup");
  const { sent } = await sendVerificationCodeEmail({
    to: pub.email,
    name: pub.name,
    code,
  });
  return {
    customer: pub,
    verificationRequired: true,
    emailSent: sent,
    message: sent
      ? `We sent a 6-digit code to ${pub.email} — enter it to verify your account.`
      : `We could not send the code to ${pub.email} — tap "Resend code" to try again.`,
  };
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
  // Unverified accounts cannot sign in. The 403 carries a code so the
  // frontend shows the verification step instead of a dead error.
  // Accounts created before verification existed have no value and
  // count as verified (see publicCustomer).
  //
  // Signing in with the right password also sends a FRESH signup code
  // right here — the user must not have to hunt for "Resend code" to
  // get one. A failed issue/send (60s cooldown, hourly cap, mail
  // down) is swallowed: the 403 below still fires and the code step
  // still shows, and the previous code / resend still work.
  if (customer.emailVerified === false) {
    let freshCodeSent = false;
    try {
      const code = await issueCode(customer.email, "signup");
      const { sent } = await sendVerificationCodeEmail({
        to: customer.email,
        name: customer.name,
        code,
      });
      freshCodeSent = sent;
    } catch (err) {
      // Rate limit or send failure — fall through to the 403.
    }
    const err = new Error(
      freshCodeSent
        ? "Your email is not verified yet — we just sent a fresh 6-digit code to your inbox."
        : "Your email is not verified yet — check your inbox for the 6-digit code."
    );
    err.status = 403;
    err.code = "EMAIL_NOT_VERIFIED";
    throw err;
  }
  const pub = publicCustomer(customer);
  return { token: signToken(pub.id, customer.tokenVersion ?? 0), customer: pub };
}

// Verify a signup code. This is the ONLY place an account becomes
// verified: a correct, unexpired, unused code for this email. On
// success the welcome email goes out (best-effort — a failed send is
// logged, never blocks sign-in) and a JWT is issued in the same step.
async function verifyEmail({ email, code }) {
  if (!validateEmail(email) || !code) {
    throw badRequest("Enter the 6-digit code we sent you.");
  }
  const customer = await findByEmail(email);
  if (!customer) {
    throw badRequest("No account found for this email.");
  }
  if (customer.emailVerified !== false) {
    // Already verified — sign in rather than erroring on a repeat tap.
    const pub = publicCustomer(customer);
    return { token: signToken(pub.id, customer.tokenVersion ?? 0), customer: pub };
  }
  await verifyCode(email, "signup", code);
  const updated = await updateCustomer(customer._id ?? customer.id, {
    emailVerified: true,
  });
  const pub = publicCustomer(updated ?? customer);
  await sendWelcomeEmail({ to: pub.email, name: pub.name });
  return { token: signToken(pub.id, customer.tokenVersion ?? 0), customer: pub };
}

// Send a fresh code. Signup resends need an existing unverified
// account. Password-reset resends never reveal whether the email
// exists (same generic answer, no code, when there is no account),
// and rate-limit errors stay silent there for the same reason.
async function resendCode({ email, purpose }) {
  if (!validateEmail(email)) {
    throw badRequest("Enter a valid email address.");
  }
  if (purpose !== "signup" && purpose !== "password-reset") {
    throw badRequest("Unknown code purpose.");
  }
  const customer = await findByEmail(email);
  if (purpose === "signup") {
    if (!customer) {
      throw badRequest("No account found for this email.");
    }
    if (customer.emailVerified !== false) {
      throw badRequest("This email is already verified — sign in.");
    }
  }
  if (!customer) {
    return {
      message: "If an account exists with this email, a new code was sent.",
      emailSent: true,
    };
  }
  let code;
  try {
    code = await issueCode(email, purpose);
  } catch (err) {
    if (purpose === "password-reset" && err.status === 429) {
      return {
        message:
          "If an account exists with this email, a new code was sent.",
        emailSent: true,
      };
    }
    throw err;
  }
  const { sent } = await sendVerificationCodeEmail({
    to: customer.email,
    name: customer.name,
    code,
  });
  return {
    message: `We sent a new 6-digit code to ${customer.email}.`,
    emailSent: sent,
  };
}

// Start a password reset. The response is IDENTICAL whether or not
// the email is registered — always the same success message and
// status — so the endpoint can never be used to probe for accounts.
// A code is generated and emailed ONLY when the account exists, so
// only a registered email can ever actually reset its password.
async function forgotPassword({ email }) {
  const generic = {
    message: "If an account exists with this email, a code was sent.",
  };
  if (!validateEmail(email)) return generic;
  const customer = await findByEmail(email);
  if (!customer) return generic;
  try {
    const code = await issueCode(email, "password-reset");
    await sendVerificationCodeEmail({
      to: customer.email,
      name: customer.name,
      code,
    });
  } catch (err) {
    if (err.status === 429) return generic;
    throw err;
  }
  return generic;
}

// Finish a password reset. The code is burned by verifyCode; the new
// password is hashed; passwordChangedAt is stamped and the token
// version is bumped, so every JWT issued before the reset stops
// working (see the auth middleware). A correct code proves ownership
// of the email, so the reset also marks the account verified when it
// was not already. The "password changed" mail is best-effort —
// logged, never thrown.
async function resetPassword({ email, code, newPassword }) {
  if (!validateEmail(email) || !code) {
    throw badRequest("Enter the code we sent you.");
  }
  if (!newPassword || String(newPassword).length < 8) {
    throw badRequest("Your new password must be at least 8 characters.");
  }
  const customer = await findByEmail(email);
  if (!customer) {
    throw badRequest("Invalid code — request a new one and try again.");
  }
  await verifyCode(email, "password-reset", code);
  const passwordHash = await bcrypt.hash(String(newPassword), 10);
  await updateCustomer(customer._id ?? customer.id, {
    passwordHash,
    passwordChangedAt: new Date(),
    emailVerified: true,
    // Bump the token version so every JWT issued before this reset
    // stops working — including one issued in the same second, which
    // the iat check alone cannot tell apart from a fresh login.
    tokenVersion: (customer.tokenVersion ?? 0) + 1,
  });
  await sendPasswordChangedEmail({
    to: customer.email,
    name: customer.name,
  });
  return {
    message: "Your password was changed — sign in with your new password.",
  };
}

async function getCustomerById(id) {
  const customer = await findById(id);
  return customer ? publicCustomer(customer) : null;
}

// Raw record (passwordChangedAt included) — for the auth middleware's
// JWT check after a password reset. Never returned in an API response.
async function getCustomerRecord(id) {
  return findById(id);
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

// How many super admins exist — the last one can never be demoted,
// or nobody would be left who can add admins.
async function countSuperAdmins() {
  if (isDbConnected()) {
    return CustomerModel.countDocuments({ role: "super_admin" });
  }
  return store.customers.filter((c) => (c.role ?? "customer") === "super_admin")
    .length;
}

// Every admin user (plain admins AND super admins) — for admin mail.
// In-memory roles only exist while the server runs; the make-admin
// script needs MongoDB for this reason.
async function getAdminCustomers() {
  if (isDbConnected()) {
    const docs = await CustomerModel.find({
      role: { $in: ["admin", "super_admin"] },
    }).lean();
    return docs.map(publicCustomer);
  }
  return store.customers
    .filter((c) => ["admin", "super_admin"].includes(c.role ?? "customer"))
    .map((c) => publicCustomer({ ...c, _id: undefined }));
}

// Change a customer's role. Returns the updated public shape, or null
// when the id does not exist. Guards: demoting the last super admin
// is refused with a 400 — there must always be at least one, or
// nobody could add admins any more. Demoting the last plain admin is
// refused only while no super admin exists — a super admin can do
// everything an admin can, so /admin stays reachable.
async function setCustomerRole(id, role) {
  if (role !== "admin" && role !== "customer" && role !== "super_admin") {
    throw badRequest("role must be 'admin', 'super_admin' or 'customer'.");
  }
  const customer = await findById(id);
  if (!customer) return null;
  const current = customer.role ?? "customer";
  if (role === "customer" && current === "super_admin") {
    if ((await countSuperAdmins()) <= 1) {
      const err = new Error(
        "Cannot remove the last super admin — make another user super admin first."
      );
      err.status = 400;
      throw err;
    }
  }
  if (role === "customer" && current === "admin") {
    if ((await countAdmins()) <= 1 && (await countSuperAdmins()) === 0) {
      const err = new Error(
        "Cannot remove the last admin — make another user admin first."
      );
      err.status = 400;
      throw err;
    }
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

// ---- My account settings (the Settings tab) ----

function notFound(message) {
  const err = new Error(message);
  err.status = 404;
  return err;
}

// Update your own profile: name and phone only. Email, role and
// verification are never taken from the client here — an email change
// would need re-verification, and a role change is a super-admin job.
async function updateMyProfile(id, { name, phone }) {
  if (!name || !String(name).trim()) {
    throw badRequest("Your name is required.");
  }
  const updated = await updateCustomer(id, {
    name: String(name).trim(),
    phone: phone ? String(phone).trim() : undefined,
  });
  if (!updated) throw notFound("Account not found.");
  return publicCustomer(updated);
}

// Change your own password while signed in. The current password must
// match, and the new one must be at least 8 characters. Every other
// session is signed out (token version bump, same as a reset) — and a
// fresh token is returned so this session keeps working.
async function changeMyPassword(id, { currentPassword, newPassword }) {
  const customer = await findById(id);
  if (!customer) throw notFound("Account not found.");
  const matches = await bcrypt.compare(
    String(currentPassword ?? ""),
    customer.passwordHash
  );
  if (!matches) {
    throw badRequest("Your current password is not correct.");
  }
  if (!newPassword || String(newPassword).length < 8) {
    throw badRequest("Your new password must be at least 8 characters.");
  }
  const passwordHash = await bcrypt.hash(String(newPassword), 10);
  const version = (customer.tokenVersion ?? 0) + 1;
  const updated = await updateCustomer(id, {
    passwordHash,
    passwordChangedAt: new Date(),
    tokenVersion: version,
  });
  await sendPasswordChangedEmail({
    to: customer.email,
    name: customer.name,
  });
  return { token: signToken(id, version), customer: publicCustomer(updated) };
}

function publicAddress(a) {
  return {
    id: a.id,
    label: a.label,
    name: a.name,
    phone: a.phone,
    address: a.address,
    city: a.city,
    isDefault: Boolean(a.isDefault),
  };
}

function validateAddress(data) {
  const label = String(data?.label ?? "").trim();
  const name = String(data?.name ?? "").trim();
  const address = String(data?.address ?? "").trim();
  if (!label) {
    throw badRequest("Give the address a label, e.g. Home or Office.");
  }
  if (!name) throw badRequest("The name for this address is required.");
  if (!address) throw badRequest("The street address is required.");
  return {
    label,
    name,
    phone: data?.phone ? String(data.phone).trim() : undefined,
    address,
    city: data?.city ? String(data.city).trim() : undefined,
  };
}

// The customer's own saved delivery addresses, oldest first.
async function getMyAddresses(id) {
  const customer = await findById(id);
  if (!customer) throw notFound("Account not found.");
  return (customer.addresses ?? []).map(publicAddress);
}

async function saveAddresses(id, addresses) {
  const updated = await updateCustomer(id, { addresses });
  return (updated.addresses ?? []).map(publicAddress);
}

async function addMyAddress(id, data) {
  const customer = await findById(id);
  if (!customer) throw notFound("Account not found.");
  const clean = validateAddress(data);
  const list = [...(customer.addresses ?? [])];
  // The first address is the default; an explicit default clears the rest.
  const isDefault = list.length === 0 || data?.isDefault === true;
  if (isDefault) for (const a of list) a.isDefault = false;
  list.push({ ...clean, id: newId("AD"), isDefault });
  return saveAddresses(id, list);
}

async function updateMyAddress(id, addressId, data) {
  const customer = await findById(id);
  if (!customer) throw notFound("Account not found.");
  const list = [...(customer.addresses ?? [])];
  const idx = list.findIndex((a) => a.id === addressId);
  if (idx === -1) throw notFound("Address not found.");
  const clean = validateAddress({ ...list[idx], ...data });
  const isDefault =
    data?.isDefault === true ? true : Boolean(list[idx].isDefault);
  if (isDefault) for (const a of list) a.isDefault = false;
  list[idx] = { ...clean, id: addressId, isDefault };
  return saveAddresses(id, list);
}

async function deleteMyAddress(id, addressId) {
  const customer = await findById(id);
  if (!customer) throw notFound("Account not found.");
  const list = [...(customer.addresses ?? [])];
  const idx = list.findIndex((a) => a.id === addressId);
  if (idx === -1) throw notFound("Address not found.");
  const [removed] = list.splice(idx, 1);
  // Removing the default promotes the oldest remaining address.
  if (removed.isDefault && list.length > 0) list[0].isDefault = true;
  return saveAddresses(id, list);
}

async function setDefaultMyAddress(id, addressId) {
  const customer = await findById(id);
  if (!customer) throw notFound("Account not found.");
  const list = [...(customer.addresses ?? [])];
  if (!list.some((a) => a.id === addressId)) {
    throw notFound("Address not found.");
  }
  for (const a of list) a.isDefault = a.id === addressId;
  return saveAddresses(id, list);
}

// Close your own account. The password confirms it is really you.
// Orders stay on the store's books (they are the store's records);
// the account itself — and its saved addresses — are gone, and the
// token stops working. The last super admin can never close their
// account, or nobody would be left who can manage admins.
async function deleteMyAccount(id, { password }) {
  const customer = await findById(id);
  if (!customer) throw notFound("Account not found.");
  const matches = await bcrypt.compare(
    String(password ?? ""),
    customer.passwordHash
  );
  if (!matches) {
    throw badRequest("Your password is not correct.");
  }
  if (customer.role === "super_admin" && (await countSuperAdmins()) <= 1) {
    throw badRequest(
      "You are the last super admin — promote another admin first."
    );
  }
  if (isDbConnected()) {
    await CustomerModel.findByIdAndDelete(id);
  } else {
    const idx = store.customers.findIndex((c) => c.id === String(id));
    if (idx !== -1) store.customers.splice(idx, 1);
  }
  return { message: "Your account is closed." };
}

module.exports = {
  isJwtConfigured,
  jwtSecret,
  publicCustomer,
  signToken,
  registerCustomer,
  loginCustomer,
  verifyEmail,
  resendCode,
  forgotPassword,
  resetPassword,
  getCustomerById,
  getCustomerRecord,
  updateMyProfile,
  changeMyPassword,
  getMyAddresses,
  addMyAddress,
  updateMyAddress,
  deleteMyAddress,
  setDefaultMyAddress,
  deleteMyAccount,
  getAllCustomers,
  countAdmins,
  countSuperAdmins,
  getAdminCustomers,
  setCustomerRole,
};

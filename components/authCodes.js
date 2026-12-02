/**
 * One-time email codes — signup verification and password reset.
 *
 * The plain 6-digit code is never stored and never logged: only its
 * sha256 hash reaches the database. Codes live 10 minutes, die after 5
 * wrong guesses, and a new code invalidates the previous one for the
 * same email + purpose (a signup code can never reset a password).
 *
 * Rate limits are computed from the code records themselves, so they
 * hold in both stores: 60 seconds between sends, at most 5 codes per
 * hour per email.
 */
const crypto = require("crypto");
const { isDbConnected } = require("../config/db");
const AuthCodeModel = require("../models/AuthCode");
const { store, newId } = require("../utils/store");

const CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const MAX_CODES_PER_HOUR = 5;

function hashCode(code) {
  return crypto
    .createHash("sha256")
    .update(String(code).trim())
    .digest("hex");
}

function newCode() {
  // crypto.randomInt is uniform — 100000..999999, always 6 digits.
  return String(crypto.randomInt(100000, 1000000));
}

function clientError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalize(d, mongo) {
  return {
    key: mongo ? String(d._id) : d.id,
    mongo,
    email: d.email,
    codeHash: d.codeHash,
    purpose: d.purpose,
    expiresAt: new Date(d.expiresAt),
    attempts: d.attempts ?? 0,
    used: d.used ?? false,
    createdAt: new Date(d.createdAt),
  };
}

async function findLatest(email, purpose, { unusedOnly = false } = {}) {
  const normalized = String(email).trim().toLowerCase();
  if (isDbConnected()) {
    const query = { email: normalized, purpose };
    if (unusedOnly) query.used = false;
    const doc = await AuthCodeModel.findOne(query)
      .sort({ createdAt: -1 })
      .lean();
    return doc ? normalize(doc, true) : null;
  }
  const matches = store.authCodes
    .filter(
      (c) =>
        String(c.email).toLowerCase() === normalized &&
        c.purpose === purpose &&
        (!unusedOnly || !c.used)
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return matches.length > 0 ? normalize(matches[0], false) : null;
}

async function countRecent(email, purpose, sinceMs) {
  const normalized = String(email).trim().toLowerCase();
  const since = new Date(Date.now() - sinceMs);
  if (isDbConnected()) {
    return AuthCodeModel.countDocuments({
      email: normalized,
      purpose,
      createdAt: { $gte: since },
    });
  }
  return store.authCodes.filter(
    (c) =>
      String(c.email).toLowerCase() === normalized &&
      c.purpose === purpose &&
      new Date(c.createdAt) >= since
  ).length;
}

async function persistPatch(code, patch) {
  if (code.mongo) {
    await AuthCodeModel.updateOne({ _id: code.key }, { $set: patch });
  } else {
    const stored = store.authCodes.find((c) => c.id === code.key);
    if (stored) Object.assign(stored, patch);
  }
  Object.assign(code, patch);
}

async function invalidatePrevious(email, purpose) {
  const normalized = String(email).trim().toLowerCase();
  if (isDbConnected()) {
    await AuthCodeModel.updateMany(
      { email: normalized, purpose, used: false },
      { $set: { used: true } }
    );
    return;
  }
  for (const c of store.authCodes) {
    if (
      String(c.email).toLowerCase() === normalized &&
      c.purpose === purpose &&
      !c.used
    ) {
      c.used = true;
    }
  }
}

// Issue a fresh code for this email + purpose. Returns the plain code
// (the caller emails it — it is never stored or logged). Throws 429
// on the resend cooldown or the hourly cap.
async function issueCode(email, purpose) {
  const normalized = String(email).trim().toLowerCase();
  const now = Date.now();
  const latest = await findLatest(normalized, purpose);
  if (latest && now - latest.createdAt.getTime() < RESEND_COOLDOWN_MS) {
    const wait = Math.ceil(
      (RESEND_COOLDOWN_MS - (now - latest.createdAt.getTime())) / 1000
    );
    throw clientError(
      `Please wait ${wait} second${wait === 1 ? "" : "s"} before requesting another code.`,
      429
    );
  }
  const sentThisHour = await countRecent(
    normalized,
    purpose,
    60 * 60 * 1000
  );
  if (sentThisHour >= MAX_CODES_PER_HOUR) {
    throw clientError(
      "Too many codes requested — try again in an hour.",
      429
    );
  }
  await invalidatePrevious(normalized, purpose);
  const code = newCode();
  const record = {
    email: normalized,
    codeHash: hashCode(code),
    purpose,
    expiresAt: new Date(now + CODE_TTL_MS),
    attempts: 0,
    used: false,
  };
  if (isDbConnected()) {
    await AuthCodeModel.create(record);
  } else {
    store.authCodes.push({
      ...record,
      id: newId("AC"),
      expiresAt: record.expiresAt.toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  return code;
}

// Check a code. Returns true on success (and burns the code — it can
// never be replayed). Throws a 400 with a plain message otherwise:
// no code, expired, too many wrong attempts, or wrong code (with the
// attempts left, so the user knows where they stand).
async function verifyCode(email, purpose, code) {
  const normalized = String(email).trim().toLowerCase();
  const candidate = await findLatest(normalized, purpose, {
    unusedOnly: true,
  });
  if (!candidate) {
    throw clientError("No code found for this email — request a new one.");
  }
  if (Date.now() > candidate.expiresAt.getTime()) {
    await persistPatch(candidate, { used: true });
    throw clientError("This code has expired — request a new one.");
  }
  if (candidate.attempts >= MAX_ATTEMPTS) {
    await persistPatch(candidate, { used: true });
    throw clientError("Too many wrong attempts — request a new code.");
  }
  if (hashCode(code) !== candidate.codeHash) {
    const attempts = candidate.attempts + 1;
    const patch = { attempts };
    if (attempts >= MAX_ATTEMPTS) patch.used = true;
    await persistPatch(candidate, patch);
    const left = MAX_ATTEMPTS - attempts;
    throw clientError(
      left > 0
        ? `Wrong code — ${left} attempt${left === 1 ? "" : "s"} left.`
        : "Too many wrong attempts — request a new code."
    );
  }
  await persistPatch(candidate, { used: true });
  return true;
}

module.exports = { issueCode, verifyCode, CODE_TTL_MS };

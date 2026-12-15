// Customer JWT auth. Admins use the same JWT — requireAdmin
// (middlewares/adminAuth.js) is this check plus role "admin" or
// "super_admin".
// Customer tokens are JWTs signed with JWT_SECRET and live for 7 days.
const jwt = require("jsonwebtoken");
const {
  jwtSecret,
  getCustomerById,
  getCustomerRecord,
} = require("../components/customers");

function bearerToken(req) {
  const header = req.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

// A token issued before the customer's last password reset is dead.
// Two checks, because neither alone covers every case:
// - pwdVer: the JWT carries the token version it was issued with;
//   a reset bumps the version on the account, so any earlier token
//   mismatches — including one issued in the same second as the
//   reset, which time alone cannot tell apart from a fresh login.
// - iat: jsonwebtoken's issue time in seconds, against
//   passwordChangedAt in whole seconds, so a token from an earlier
//   second is dead even if it somehow carries a matching version.
// Tokens issued before this feature have no pwdVer and count as 0,
// so they keep working until a reset bumps the version.
async function tokenRevokedByReset(payload) {
  if (!payload?.sub) return false;
  const record = await getCustomerRecord(payload.sub);
  if (!record) return false;
  const version = record.tokenVersion ?? 0;
  if ((payload.pwdVer ?? 0) !== version) return true;
  if (!payload?.iat || !record.passwordChangedAt) return false;
  return (
    payload.iat <
    Math.floor(new Date(record.passwordChangedAt).getTime() / 1000)
  );
}

// Required: a valid customer token, or 401. Attaches the public customer
// shape (never the hash) as req.customer.
async function requireCustomer(req, res, next) {
  const token = bearerToken(req);
  if (!token) {
    res.status(401).json({ error: "Sign in to continue." });
    return;
  }
  let payload;
  try {
    payload = jwt.verify(token, jwtSecret());
  } catch {
    res.status(401).json({ error: "Sign in to continue." });
    return;
  }
  if (await tokenRevokedByReset(payload)) {
    res
      .status(401)
      .json({ error: "Your password was changed — sign in again." });
    return;
  }
  const customer = await getCustomerById(payload.sub);
  if (!customer) {
    res.status(401).json({ error: "Sign in to continue." });
    return;
  }
  req.customer = customer;
  next();
}

// Optional: when a valid customer token is present, attach the customer;
// when there is none (guest checkout), continue untouched. A bad token
// is treated as no token — guests must never be blocked by a stale token.
async function optionalCustomer(req, res, next) {
  const token = bearerToken(req);
  if (!token) return next();
  try {
    const payload = jwt.verify(token, jwtSecret());
    if (await tokenRevokedByReset(payload)) return next();
    const customer = await getCustomerById(payload.sub);
    if (customer) req.customer = customer;
  } catch {
    // ignore — guest
  }
  next();
}

module.exports = { requireCustomer, optionalCustomer, tokenRevokedByReset };

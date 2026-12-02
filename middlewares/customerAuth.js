// Customer JWT auth. Admins use the same JWT — requireAdmin
// (middlewares/adminAuth.js) is this check plus role === "admin".
// Customer tokens are JWTs signed with JWT_SECRET and live for 7 days.
const jwt = require("jsonwebtoken");
const { jwtSecret, getCustomerById } = require("../components/customers");

function bearerToken(req) {
  const header = req.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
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
    const customer = await getCustomerById(payload.sub);
    if (customer) req.customer = customer;
  } catch {
    // ignore — guest
  }
  next();
}

module.exports = { requireCustomer, optionalCustomer };

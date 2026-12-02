// Admin auth — role-based, no separate admin login and no shared
// password. Admins are ordinary customer accounts with role "admin"
// (see models/Customer.js; promote one with
// `npm run make-admin -- you@example.com`).
//
// requireAdmin verifies the same customer JWT as requireCustomer
// (middlewares/customerAuth.js) and then requires role === "admin".
// The role is re-read from the database on every request
// (getCustomerById), so promoting or demoting someone takes effect
// immediately — no re-login needed. 401 = not signed in (or a bad
// token); 403 = signed in but not an admin.
const jwt = require("jsonwebtoken");
const {
  jwtSecret,
  isJwtConfigured,
  getCustomerById,
} = require("../components/customers");

async function requireAdmin(req, res, next) {
  if (!isJwtConfigured()) {
    res.status(503).json({
      error:
        "Customer sign-in is not configured on this server — add JWT_SECRET to the backend .env file.",
    });
    return;
  }
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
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
  if (customer.role !== "admin") {
    res.status(403).json({ error: "You do not have admin access." });
    return;
  }
  req.customer = customer;
  next();
}

module.exports = { requireAdmin };

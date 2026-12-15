// Admin auth — role-based, no separate admin login and no shared
// password. Admins are ordinary customer accounts with role "admin"
// (see models/Customer.js; promote one with
// `npm run make-admin -- you@example.com`). Super admins (role
// "super_admin", `npm run make-admin -- you@example.com --super`)
// can do everything an admin can, plus add and remove admins — only
// a super admin can change anyone's role (see routes/admin.js).
//
// requireAdmin verifies the same customer JWT as requireCustomer
// (middlewares/customerAuth.js) and then requires role "admin" or
// "super_admin". requireSuperAdmin requires role "super_admin".
// The role is re-read from the database on every request
// (getCustomerById), so promoting or demoting someone takes effect
// immediately — no re-login needed. 401 = not signed in (or a bad
// token); 403 = signed in but without the required role.
const jwt = require("jsonwebtoken");
const {
  jwtSecret,
  isJwtConfigured,
  getCustomerById,
} = require("../components/customers");
const { tokenRevokedByReset } = require("./customerAuth");

function requireRoles(roles, forbiddenMessage) {
  return async function requireRole(req, res, next) {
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
    if (!roles.includes(customer.role)) {
      res.status(403).json({ error: forbiddenMessage });
      return;
    }
    req.customer = customer;
    next();
  };
}

const requireAdmin = requireRoles(
  ["admin", "super_admin"],
  "You do not have admin access."
);

const requireSuperAdmin = requireRoles(
  ["super_admin"],
  "Only a super admin can do that."
);

module.exports = { requireAdmin, requireSuperAdmin };

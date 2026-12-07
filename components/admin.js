/**
 * Admin — dashboard stats and customers.
 * Customers are now two groups: REGISTERED accounts (the customer
 * sign-up) first, then GUEST customers derived from orders + quotes,
 * grouped by phone as before. A guest order or quote whose phone or
 * email matches a registered account is folded into that account's
 * totals instead of listed twice — same person, one row.
 *
 * Phones are compared NORMALISED (spaces/dashes stripped, a leading
 * 234 country code becomes 0), and guests are merged by email as
 * well as phone — so "+234 803 000 0000" and "08030000000" are the
 * same person, and one guest email never produces two guest rows.
 */
const { getProducts } = require("./products");
const { getOrders } = require("./orders");
const { getQuotes } = require("./quotes");
const { getAllCustomers } = require("./customers");

// Normalise a Nigerian phone number for comparison: strip spaces,
// dashes and brackets, and turn a leading 234 country code into 0,
// so "+234 803 000 0000", "0803-000-0000" and "08030000000" all
// compare equal. Returns "" when there is no usable number.
function normalizePhone(phone) {
  if (!phone) return "";
  const digits = String(phone).replace(/[^0-9]/g, "");
  if (!digits) return "";
  if (digits.startsWith("234") && digits.length > 10)
    return "0" + digits.slice(3);
  return digits;
}

async function getStats() {
  const [allProducts, allOrders, allQuotes] = await Promise.all([
    getProducts(),
    getOrders(),
    getQuotes(),
  ]);
  // Revenue is money actually received: only orders whose payment is
  // confirmed count. An unpaid order — pay on delivery not yet collected,
  // an unconfirmed bank transfer, an abandoned online checkout — adds
  // nothing until it is marked paid, so revenue stays in sync with
  // payments everywhere it is shown.
  const revenue = allOrders
    .filter((o) => o.status !== "cancelled" && o.paymentStatus === "paid")
    .reduce((s, o) => s + o.total, 0);
  return {
    totalProducts: allProducts.length,
    totalOrders: allOrders.length,
    revenue,
    // Pending means still open — a quote marked "contacted" is not
    // done yet, so it still counts. Only "done" quotes drop out.
    pendingQuotes: allQuotes.filter((q) => q.status !== "done").length,
    totalQuotes: allQuotes.length,
    lowStock: allProducts.filter((p) => p.stock <= 5),
    recentOrders: allOrders.slice(0, 5),
  };
}

async function getCustomers() {
  const [allOrders, allQuotes, registered] = await Promise.all([
    getOrders(),
    getQuotes(),
    getAllCustomers(),
  ]);

  // Registered accounts first, keyed by id, phone and email for folding.
  const byId = new Map();
  const byKey = new Map();
  const entries = registered.map((c) => {
    const entry = {
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      // Needed by the Customers page's Make admin / Remove admin
      // buttons; guests have no account, so no id or role.
      role: c.role ?? "customer",
      // Verified status for the Customers page. Legacy accounts
      // (no emailVerified field) count as verified — same rule as
      // login (see publicCustomer in components/customers.js).
      emailVerified: c.emailVerified ?? true,
      // Joined date, for the Customers page sort. Guests have none —
      // the page falls back to lastSeen for them.
      createdAt: c.createdAt,
      orders: 0,
      totalSpent: 0,
      quotes: 0,
      lastSeen: c.createdAt,
      registered: true,
    };
    byId.set(c.id, entry);
    if (c.phone) {
      const phoneKey = normalizePhone(c.phone);
      if (phoneKey) byKey.set(`phone:${phoneKey}`, entry);
    }
    if (c.email) byKey.set(`email:${c.email.toLowerCase()}`, entry);
    return entry;
  });

  // Guests grouped by normalised phone or email — unless the
  // phone/email matches a registered account, in which case the
  // activity folds into it. One entry is indexed under every phone
  // and email ever seen for that guest, so a later order or quote
  // under either finds the same row.
  const guestByPhone = new Map();
  const guestByEmail = new Map();
  const guestEntries = new Set();
  const touch = (name, phone, email, createdAt) => {
    const normPhone = normalizePhone(phone);
    const normEmail = email ? String(email).toLowerCase() : "";
    const match =
      (normPhone && byKey.get(`phone:${normPhone}`)) ||
      (normEmail && byKey.get(`email:${normEmail}`));
    if (match) {
      if (createdAt > match.lastSeen) match.lastSeen = createdAt;
      return match;
    }
    const existing =
      (normEmail && guestByEmail.get(normEmail)) ||
      (normPhone && guestByPhone.get(normPhone));
    if (existing) {
      existing.name = name;
      if (email && !existing.email) existing.email = email;
      if (phone && !existing.phone) existing.phone = phone;
      if (createdAt > existing.lastSeen) existing.lastSeen = createdAt;
      if (normPhone) guestByPhone.set(normPhone, existing);
      if (normEmail) guestByEmail.set(normEmail, existing);
      return existing;
    }
    const entry = {
      name,
      email,
      phone,
      orders: 0,
      totalSpent: 0,
      quotes: 0,
      lastSeen: createdAt,
      registered: false,
    };
    guestEntries.add(entry);
    if (normPhone) guestByPhone.set(normPhone, entry);
    if (normEmail) guestByEmail.set(normEmail, entry);
    return entry;
  };

  for (const o of allOrders) {
    // Orders placed while signed in carry customerId — count them on the
    // account even if the order's phone differs from the account's.
    const c =
      (o.customerId && byId.get(o.customerId)) ||
      touch(o.customer.name, o.customer.phone, o.customer.email, o.createdAt);
    if (o.customerId && byId.get(o.customerId) && o.createdAt > c.lastSeen) {
      c.lastSeen = o.createdAt;
    }
    c.orders += 1;
    // Total spent is money actually received, same rule as revenue:
    // only paid orders count.
    if (o.status !== "cancelled" && o.paymentStatus === "paid")
      c.totalSpent += o.total;
  }
  for (const q of allQuotes) {
    const c = touch(q.name, q.phone, q.email, q.createdAt);
    c.quotes += 1;
  }
  const guests = [...guestEntries].sort((a, b) =>
    b.lastSeen.localeCompare(a.lastSeen)
  );
  const regs = entries.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  return [...regs, ...guests];
}

module.exports = { getStats, getCustomers };

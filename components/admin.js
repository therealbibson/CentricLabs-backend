/**
 * Admin — dashboard stats and customers.
 * Customers are now two groups: REGISTERED accounts (the customer
 * sign-up) first, then GUEST customers derived from orders + quotes,
 * grouped by phone as before. A guest order or quote whose phone or
 * email matches a registered account is folded into that account's
 * totals instead of listed twice — same person, one row.
 */
const { getProducts } = require("./products");
const { getOrders } = require("./orders");
const { getQuotes } = require("./quotes");
const { getAllCustomers } = require("./customers");

async function getStats() {
  const [allProducts, allOrders, allQuotes] = await Promise.all([
    getProducts(),
    getOrders(),
    getQuotes(),
  ]);
  const revenue = allOrders
    .filter((o) => o.status !== "cancelled")
    .reduce((s, o) => s + o.total, 0);
  return {
    totalProducts: allProducts.length,
    totalOrders: allOrders.length,
    revenue,
    pendingQuotes: allQuotes.filter((q) => q.status === "new").length,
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
    if (c.phone) byKey.set(`phone:${c.phone}`, entry);
    if (c.email) byKey.set(`email:${c.email.toLowerCase()}`, entry);
    return entry;
  });

  // Guests grouped by phone, as before — unless the phone/email matches
  // a registered account, in which case the activity folds into it.
  const guestByPhone = new Map();
  const touch = (name, phone, email, createdAt) => {
    const match =
      (phone && byKey.get(`phone:${phone}`)) ||
      (email && byKey.get(`email:${String(email).toLowerCase()}`));
    if (match) {
      if (createdAt > match.lastSeen) match.lastSeen = createdAt;
      return match;
    }
    const existing = guestByPhone.get(phone) ?? {
      name,
      email,
      phone,
      orders: 0,
      totalSpent: 0,
      quotes: 0,
      lastSeen: createdAt,
      registered: false,
    };
    existing.name = name;
    if (email) existing.email = email;
    if (createdAt > existing.lastSeen) existing.lastSeen = createdAt;
    guestByPhone.set(phone, existing);
    return existing;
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
    if (o.status !== "cancelled") c.totalSpent += o.total;
  }
  for (const q of allQuotes) {
    const c = touch(q.name, q.phone, q.email, q.createdAt);
    c.quotes += 1;
  }
  const guests = [...guestByPhone.values()].sort((a, b) =>
    b.lastSeen.localeCompare(a.lastSeen)
  );
  const regs = entries.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  return [...regs, ...guests];
}

module.exports = { getStats, getCustomers };

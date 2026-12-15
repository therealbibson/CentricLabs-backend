process.env.PORT = "4027";
process.env.MONGODB_URI = "";
process.env.JWT_SECRET = "test-secret";
process.env.BREVO_API_KEY = "";

const test = require("node:test");
const assert = require("node:assert/strict");
const { store } = require("../utils/store");

store.customers.push(
  {
    id: "admin-1",
    name: "Admin",
    email: "admin@example.com",
    phone: "0800",
    role: "admin",
    emailVerified: true,
    passwordHash: "x",
    tokenVersion: 2,
    createdAt: new Date().toISOString(),
  },
  {
    id: "customer-1",
    name: "Customer",
    email: "customer@example.com",
    phone: "0801",
    role: "customer",
    emailVerified: true,
    passwordHash: "x",
    tokenVersion: 0,
    createdAt: new Date().toISOString(),
  }
);

const { signToken } = require("../components/customers");
const adminToken = signToken("admin-1", 2);
const revokedAdminToken = signToken("admin-1", 1);
require("../app");

const base = "http://127.0.0.1:4027";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, options = {}) {
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

test.before(async () => {
  await wait(700);
});

test("quotes list requires admin", async () => {
  assert.equal((await request("/api/quotes")).status, 401);
  const ok = await request("/api/quotes", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(ok.status, 200);
});

test("admin token from before password change is revoked", async () => {
  const res = await request("/api/admin/stats", {
    headers: { Authorization: `Bearer ${revokedAdminToken}` },
  });
  assert.equal(res.status, 401);
});

test("manual order re-prices from catalogue and rejects negative qty", async () => {
  const product = store.products.find((p) => p.stock > 2);
  const beforeStock = product.stock;
  const created = await request("/api/orders", {
    method: "POST",
    body: JSON.stringify({
      customer: { name: "Guest", phone: "0802", address: "Ilorin" },
      items: [{ id: product.id, name: "Tampered", price: 1, qty: 2 }],
      paymentMethod: "Bank transfer",
    }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.total, product.price * 2);
  assert.equal(created.body.items[0].name, product.name);
  assert.ok(created.body.accessToken);
  assert.equal(product.stock, beforeStock - 2);

  const denied = await request(`/api/orders/${created.body.id}`);
  assert.equal(denied.status, 403);
  const allowed = await request(`/api/orders/${created.body.id}`, {
    headers: { "X-Order-Token": created.body.accessToken },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.accessTokenHash, undefined);

  const bad = await request("/api/orders", {
    method: "POST",
    body: JSON.stringify({
      customer: { name: "Guest", phone: "0802", address: "Ilorin" },
      items: [{ id: product.id, price: 1, qty: -5 }],
      paymentMethod: "Pay on delivery",
    }),
  });
  assert.equal(bad.status, 400);
  assert.equal(product.stock, beforeStock - 2);

  const cancelled = await request(`/api/orders/${created.body.id}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "cancelled" }),
  });
  assert.equal(cancelled.status, 200);
  assert.equal(product.stock, beforeStock);

  const reopen = await request(`/api/orders/${created.body.id}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "confirmed" }),
  });
  assert.equal(reopen.status, 400);
  assert.equal(product.stock, beforeStock);
});

test("product update rejects negative price and stock", async () => {
  const product = store.products[0];
  for (const patch of [{ price: -1 }, { stock: -1 }, { stock: 1.5 }]) {
    const res = await request(`/api/products/${product.id}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify(patch),
    });
    assert.equal(res.status, 400);
  }
});

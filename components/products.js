/**
 * Products — business logic / data access.
 * Talks to MongoDB when connected, otherwise the in-memory store
 * (utils/store.js), which holds a mutable copy of the sample catalogue.
 */
const { isDbConnected } = require("../config/db");
const ProductModel = require("../models/Product");
const { store, slugify } = require("../utils/store");

function toProduct(p) {
  return {
    id: p.id,
    name: p.name,
    category: p.category,
    price: p.price,
    oldPrice: p.oldPrice,
    description: p.description,
    stock: p.stock,
    badge: p.badge,
    hero: p.hero ?? false,
    image: p.image,
  };
}

async function getProducts(category, search) {
  let list;
  if (isDbConnected()) {
    const docs = await ProductModel.find().lean();
    list = docs.map(toProduct);
    // If the DB is connected but empty (not seeded yet), fall back to samples.
    if (list.length === 0) list = [...store.products];
  } else {
    list = [...store.products];
  }
  if (category && category !== "All") {
    list = list.filter((p) => p.category === category);
  }
  if (search && search.trim()) {
    const q = search.trim().toLowerCase();
    list = list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
    );
  }
  return list;
}

async function getProductById(id) {
  if (isDbConnected()) {
    const doc = await ProductModel.findOne({ id }).lean();
    if (doc) return toProduct(doc);
    // Empty/unseeded DB fallback matches getProducts().
    const count = await ProductModel.countDocuments();
    if (count > 0) return null;
  }
  return store.products.find((p) => p.id === id) || null;
}

function validateProductValues(product) {
  const checks = [
    ["price", product.price],
    ["stock", product.stock],
  ];
  if (product.oldPrice !== undefined) checks.push(["oldPrice", product.oldPrice]);
  for (const [field, value] of checks) {
    if (!Number.isFinite(value) || value < 0) {
      const err = new Error(`${field} must be a number of 0 or more.`);
      err.status = 400;
      throw err;
    }
  }
  if (!Number.isInteger(product.stock)) {
    const err = new Error("stock must be a whole number.");
    err.status = 400;
    throw err;
  }
}

async function getCategories() {
  const list = await getProducts();
  return Array.from(new Set(list.map((p) => p.category)));
}

async function createProduct(data) {
  const product = {
    // Honour a caller-supplied id (e.g. restoring a deleted catalogue
    // product with its original id); otherwise derive one from the name.
    id:
      data.id && String(data.id).trim()
        ? String(data.id).trim()
        : slugify(String(data.name)),
    name: String(data.name),
    category: String(data.category),
    price: Number(data.price),
    oldPrice:
      data.oldPrice === undefined || data.oldPrice === null || data.oldPrice === ""
        ? undefined
        : Number(data.oldPrice),
    description: String(data.description),
    stock: Number(data.stock),
    badge: data.badge ? String(data.badge) : undefined,
    // Never taken from the client — a new product is never the hero.
    hero: false,
    image: String(data.image),
  };
  validateProductValues(product);
  if (isDbConnected()) {
    const existing = await ProductModel.findOne({ id: product.id });
    if (existing) product.id = `${product.id}-${Date.now().toString(36)}`;
    await ProductModel.create(product);
  } else {
    if (store.products.some((p) => p.id === product.id)) {
      product.id = `${product.id}-${Date.now().toString(36)}`;
    }
    store.products.push(product);
  }
  return product;
}

async function updateProduct(id, updates) {
  const allowed = [
    "name",
    "category",
    "price",
    "oldPrice",
    "description",
    "stock",
    "badge",
    "hero",
    "image",
  ];
  const patch = {};
  for (const key of allowed) {
    if (updates[key] !== undefined) patch[key] = updates[key];
  }
  if (patch.price !== undefined) patch.price = Number(patch.price);
  if (patch.oldPrice !== undefined) {
    patch.oldPrice =
      patch.oldPrice === "" || patch.oldPrice === null
        ? undefined
        : Number(patch.oldPrice);
  }
  if (patch.stock !== undefined) patch.stock = Number(patch.stock);
  if (patch.hero !== undefined) patch.hero = Boolean(patch.hero);
  validateProductValues({
    price: patch.price ?? 0,
    stock: patch.stock ?? 0,
    oldPrice: patch.oldPrice,
  });

  if (isDbConnected()) {
    const doc = await ProductModel.findOneAndUpdate({ id }, patch, {
      new: true,
      runValidators: true,
    }).lean();
    if (!doc) return null;
    // At most one hero product: setting one clears the flag on every
    // other product, so the home page hero never has two candidates.
    if (patch.hero === true) {
      await ProductModel.updateMany(
        { id: { $ne: id } },
        { $set: { hero: false } }
      );
    }
    return toProduct(doc);
  }
  const product = store.products.find((p) => p.id === id);
  if (!product) return null;
  if (patch.hero === true) {
    for (const other of store.products) {
      if (other.id !== id) other.hero = false;
    }
  }
  Object.assign(product, patch);
  return product;
}

async function deleteProduct(id) {
  if (isDbConnected()) {
    const doc = await ProductModel.findOneAndDelete({ id });
    return Boolean(doc);
  }
  const idx = store.products.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  store.products.splice(idx, 1);
  return true;
}

// Take stock for an order: reduce each product's stock by the ordered
// quantity, so the shop, the cart and the admin all see the same number.
// Atomic per product (MongoDB only takes it when enough is left), so two
// checkouts racing for the last item cannot both win. Throws a 400 Error
// naming the product when there is not enough left — the whole order is
// refused, never partially taken. On a failure part-way through, the
// items already taken are put back.
async function decrementStock(items) {
  const taken = [];
  try {
    for (const it of items) {
      const qty = Number(it.qty);
      if (!Number.isInteger(qty) || qty < 1) {
        const err = new Error("Invalid item quantity.");
        err.status = 400;
        throw err;
      }
      const id = String(it.id);
      if (isDbConnected()) {
        const doc = await ProductModel.findOneAndUpdate(
          { id, stock: { $gte: qty } },
          { $inc: { stock: -qty } },
          { new: true }
        ).lean();
        if (!doc) {
          const product = await ProductModel.findOne({ id }).lean();
          const label = product ? product.name : it.name || "This product";
          const left = product ? product.stock : 0;
          const err = new Error(
            product && left > 0
              ? `Only ${left} left in stock for ${label} — reduce the quantity and try again.`
              : `${label} is out of stock.`
          );
          err.status = 400;
          throw err;
        }
        taken.push({ id, qty });
      } else {
        const product = store.products.find((p) => p.id === id);
        if (!product || product.stock < qty) {
          const label = product ? product.name : it.name || "This product";
          const left = product ? product.stock : 0;
          const err = new Error(
            product && left > 0
              ? `Only ${left} left in stock for ${label} — reduce the quantity and try again.`
              : `${label} is out of stock.`
          );
          err.status = 400;
          throw err;
        }
        product.stock -= qty;
        taken.push({ id, qty });
      }
    }
  } catch (err) {
    // Put back whatever was already taken, so a refused order never
    // leaves the stock short.
    for (const t of taken) {
      try {
        await restoreStock([t]);
      } catch {
        // Best effort — the original error is the one that matters.
      }
    }
    throw err;
  }
}

// Give stock back — when an order is cancelled, so the items can sell
// again. Best-effort: a product deleted since the order was placed is
// simply skipped, never an error.
async function restoreStock(items) {
  for (const it of items) {
    const qty = Number(it.qty);
    if (!Number.isInteger(qty) || qty < 1) continue;
    const id = String(it.id);
    if (isDbConnected()) {
      await ProductModel.findOneAndUpdate(
        { id },
        { $inc: { stock: qty } }
      ).lean();
    } else {
      const product = store.products.find((p) => p.id === id);
      if (product) product.stock += qty;
    }
  }
}

module.exports = {
  toProduct,
  getProducts,
  getProductById,
  getCategories,
  createProduct,
  updateProduct,
  deleteProduct,
  decrementStock,
  restoreStock,
};

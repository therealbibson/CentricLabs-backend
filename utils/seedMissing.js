/**
 * Seed any MISSING sample products/services into MongoDB, matched by `id`.
 *
 * Why this exists: the shop used to show the 16 in-memory samples whenever
 * the products collection was empty (see getProducts in
 * components/products.js). The moment the owner added his first real
 * product, the collection became non-empty, that fallback stopped
 * triggering, and the shop showed only his one product — the samples were
 * never in the database at all. Seeding only "when the collection is
 * empty" could never fix that, because the collection was no longer empty.
 *
 * The rule here is per-document, not per-collection:
 *  - a sample whose `id` has no document in the collection is inserted;
 *  - a sample whose `id` already exists is left exactly as it is;
 *  - documents that are not samples (e.g. the owner's own products) are
 *    never read for modification, never updated, and never deleted.
 *
 * That makes it safe to run on every backend startup (see app.js) and
 * safe to re-run by hand (see seed.js). It never touches orders, quotes,
 * customers, or anything other than the Product and Service collections.
 */
const ProductModel = require("../models/Product");
const ServiceModel = require("../models/Service");
const { products, services } = require("../data/sampleData");

/**
 * Insert the samples that are missing from a collection, one upsert per
 * sample. `$setOnInsert` means an existing document is never modified:
 * the update only applies when the document is being inserted.
 * Returns how many documents were actually inserted.
 */
async function insertMissing(Model, samples) {
  if (samples.length === 0) return 0;
  const ops = samples.map((sample) => ({
    updateOne: {
      filter: { id: sample.id },
      update: { $setOnInsert: sample },
      upsert: true,
    },
  }));
  const res = await Model.bulkWrite(ops, { ordered: false });
  return typeof res.upsertedCount === "number" ? res.upsertedCount : 0;
}

/**
 * Insert every missing sample product and service.
 * Returns { productsInserted, servicesInserted }.
 * Requires MongoDB to be connected; callers check that first.
 */
async function seedMissingSamples() {
  const productsInserted = await insertMissing(ProductModel, products);
  const servicesInserted = await insertMissing(ServiceModel, services);
  return { productsInserted, servicesInserted };
}

module.exports = { seedMissingSamples };

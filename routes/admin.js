const express = require("express");
const multer = require("multer");
const { asyncHandler } = require("../middlewares/errorHandler");
const { requireAdmin, requireSuperAdmin } = require("../middlewares/adminAuth");
const { getStats, getCustomers } = require("../components/admin");
const { getQuotes } = require("../components/quotes");
const { getOrderById, markOrderPaid } = require("../components/orders");
const { setCustomerRole } = require("../components/customers");
const {
  getContactSettings,
  updateContactSettings,
  getBankSettings,
  updateBankSettings,
  getHeroSettings,
  updateHeroSettings,
} = require("../components/siteSettings");
const { notifyMarkedPaid } = require("../components/notifications");
const {
  isCloudinaryConfigured,
  uploadImageBuffer,
} = require("../utils/cloudinary");

const router = express.Router();

router.get(
  "/stats",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getStats());
  })
);

router.get(
  "/contact-settings",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getContactSettings());
  })
);

router.put(
  "/contact-settings",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await updateContactSettings(req.body || {}));
  })
);

// Bank details for receiving payments — shown to customers at
// bank-transfer checkout. Admin-managed; stored in the database.
router.get(
  "/bank-settings",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getBankSettings());
  })
);

router.put(
  "/bank-settings",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await updateBankSettings(req.body || {}));
  })
);

router.get(
  "/hero-settings",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getHeroSettings());
  })
);

router.put(
  "/hero-settings",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await updateHeroSettings(req.body || {}));
  })
);

router.get(
  "/customers",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getCustomers());
  })
);

// Make a registered customer an admin (or take it away). Only a
// super admin can do this — a plain admin gets a 403. Only
// registered accounts can be admins — guests have no account to sign
// in with. Demoting the last admin is refused while no super admin
// exists, and demoting the last super admin is always refused
// (see setCustomerRole).
router.post(
  "/customers/:id/make-admin",
  requireSuperAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setCustomerRole(req.params.id, "admin");
    if (!updated) {
      res.status(404).json({ error: "Customer not found." });
      return;
    }
    res.json(updated);
  })
);

router.post(
  "/customers/:id/make-super-admin",
  requireSuperAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setCustomerRole(req.params.id, "super_admin");
    if (!updated) {
      res.status(404).json({ error: "Customer not found." });
      return;
    }
    res.json(updated);
  })
);

router.post(
  "/customers/:id/remove-admin",
  requireSuperAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setCustomerRole(req.params.id, "customer");
    if (!updated) {
      res.status(404).json({ error: "Customer not found." });
      return;
    }
    res.json(updated);
  })
);

router.get(
  "/quotes",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getQuotes());
  })
);

// Mark an order paid by hand — for bank transfer (money arrived in the
// account) and pay on delivery (cash collected). Online payments never
// come through here: only a provider verification marks those paid.
// The buyer is told their payment is confirmed.
router.post(
  "/orders/:id/mark-paid",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const order = await getOrderById(req.params.id);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    if (order.paymentStatus === "paid") {
      res.json(order);
      return;
    }
    if (order.status === "cancelled") {
      res.status(400).json({
        error: "A cancelled order cannot be marked paid — place a new order instead.",
      });
      return;
    }
    const { order: paid, alreadyPaid } = await markOrderPaid(req.params.id);
    if (!paid) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    if (!alreadyPaid) await notifyMarkedPaid(paid);
    res.json(paid);
  })
);

// Product image upload — admin only. The file is held in memory (never
// written to disk) and streamed to Cloudinary; the product record stores
// the returned web-sized Cloudinary URL, not the raw original. Existing
// products whose image is a data URI or an Unsplash URL keep working —
// this endpoint only produces new URLs, it never rewrites old ones.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES },
  fileFilter: (req, file, cb) => {
    if (file.mimetype && file.mimetype.startsWith("image/")) {
      return cb(null, true);
    }
    cb(new Error("NOT_AN_IMAGE"));
  },
});

router.post("/upload-image", requireAdmin, (req, res, next) => {
  imageUpload.single("image")(req, res, (err) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res
          .status(400)
          .json({ error: "That image is over 5MB — choose a smaller file." });
      }
      if (err.message === "NOT_AN_IMAGE") {
        return res.status(400).json({
          error: "That file is not an image — choose a JPG, PNG or WebP file.",
        });
      }
      return next(err);
    }
    if (!req.file) {
      return res.status(400).json({ error: "No image file was uploaded." });
    }
    if (!isCloudinaryConfigured()) {
      return res.status(503).json({
        error:
          "Cloudinary is not configured on this server — add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET to the backend .env file.",
      });
    }
    uploadImageBuffer(req.file.buffer)
      .then(({ url }) => res.json({ url }))
      .catch((err) => {
        // Cloudinary itself rejected the upload (wrong credentials is
        // the usual cause) — say so plainly instead of letting the
        // error handler turn it into a bare 500 that hides the cause.
        // The full error still reaches the server logs.
        console.error(err);
        return res.status(502).json({
          error:
            "Cloudinary rejected the upload — check CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in the backend .env",
        });
      });
  });
});

module.exports = router;

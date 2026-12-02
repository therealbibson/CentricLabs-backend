const express = require("express");
const multer = require("multer");
const { asyncHandler } = require("../middlewares/errorHandler");
const {
  issueAdminToken,
  checkAdminPassword,
  requireAdmin,
} = require("../middlewares/adminAuth");
const { getStats, getCustomers } = require("../components/admin");
const { getQuotes } = require("../components/quotes");
const {
  isCloudinaryConfigured,
  uploadImageBuffer,
} = require("../utils/cloudinary");

const router = express.Router();

router.post("/login", (req, res) => {
  const { password } = req.body ?? {};
  if (!checkAdminPassword(password)) {
    res.status(401).json({ error: "Wrong password" });
    return;
  }
  res.json({ token: issueAdminToken() });
});

router.get(
  "/stats",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getStats());
  })
);

router.get(
  "/customers",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getCustomers());
  })
);

router.get(
  "/quotes",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await getQuotes());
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
      .catch(next);
  });
});

module.exports = router;

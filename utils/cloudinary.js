// ---------------------------------------------------------------------------
// Cloudinary image storage for product photos.
//
// Configured ONLY from env vars — CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY,
// CLOUDINARY_API_SECRET (see backend/.env.example). No credential is
// hardcoded or logged anywhere in this file. When any of the three is
// missing, uploads are refused with a 503 instead of crashing — see
// isCloudinaryConfigured() and the /api/admin/upload-image route.
// ---------------------------------------------------------------------------
const cloudinary = require("cloudinary").v2;

const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } =
  process.env;

const configured = Boolean(
  CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET
);

if (configured) {
  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
  });
}

function isCloudinaryConfigured() {
  return configured;
}

// Uploaded images live under centriclabs/products. The URL returned to the
// caller is the web-sized transformed version (max 1200px wide, automatic
// quality and format) — the product record stores that URL, never the raw
// original.
const UPLOAD_FOLDER = "centriclabs/products";
const WEB_TRANSFORMATION = [
  { width: 1200, crop: "limit", quality: "auto", fetch_format: "auto" },
];

function uploadImageBuffer(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: UPLOAD_FOLDER, resource_type: "image" },
      (err, result) => {
        if (err) return reject(err);
        if (!result || !result.public_id) {
          return reject(new Error("Cloudinary upload returned no file."));
        }
        const url = cloudinary.url(result.public_id, {
          secure: true,
          transformation: WEB_TRANSFORMATION,
        });
        resolve({ url, publicId: result.public_id });
      }
    );
    stream.end(buffer);
  });
}

module.exports = { isCloudinaryConfigured, uploadImageBuffer };

const express = require("express");
const { asyncHandler } = require("../middlewares/errorHandler");
const payments = require("../components/payments");

const router = express.Router();

// Run a payment handler and turn its thrown validation errors (err.status)
// into the matching HTTP response; anything else goes to the error
// handler as a 500.
async function run(res, fn) {
  try {
    res.json(await fn());
  } catch (err) {
    if (err.status) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
}

function paystackGuard(req, res, next) {
  if (!payments.isPaystackConfigured()) {
    res.status(503).json({
      error:
        "Paystack is not connected on this server — add PAYSTACK_PUBLIC_KEY and PAYSTACK_SECRET_KEY to the backend .env file.",
    });
    return;
  }
  next();
}

function flutterwaveGuard(req, res, next) {
  if (!payments.isFlutterwaveConfigured()) {
    res.status(503).json({
      error:
        "Flutterwave is not connected on this server — add FLUTTERWAVE_PUBLIC_KEY and FLUTTERWAVE_SECRET_KEY to the backend .env file.",
    });
    return;
  }
  next();
}

router.post(
  "/paystack/initialize",
  paystackGuard,
  asyncHandler(async (req, res) => {
    await run(res, () => payments.initializePaystack(req.body));
  })
);

router.post(
  "/paystack/verify",
  paystackGuard,
  asyncHandler(async (req, res) => {
    await run(res, () => payments.verifyPaystack(req.body?.reference));
  })
);

router.post(
  "/flutterwave/initialize",
  flutterwaveGuard,
  asyncHandler(async (req, res) => {
    await run(res, () => payments.initializeFlutterwave(req.body));
  })
);

router.post(
  "/flutterwave/verify",
  flutterwaveGuard,
  asyncHandler(async (req, res) => {
    await run(res, () =>
      payments.verifyFlutterwave({
        reference: req.body?.reference,
        transaction_id: req.body?.transaction_id,
      })
    );
  })
);

module.exports = router;

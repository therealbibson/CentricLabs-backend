const express = require("express");
const { isPaystackConfigured, isFlutterwaveConfigured } = require("../components/payments");
const { isEmailConfigured } = require("../components/notifications");
const {
  getContactSettings,
  getBankSettings,
  getHeroSettings,
} = require("../components/siteSettings");
const { asyncHandler } = require("../middlewares/errorHandler");

const router = express.Router();

// Public store configuration the checkout needs: the bank account a
// transfer goes to, and which online providers are connected. Only
// values that are meant to be shown to customers — no secrets here.
// Bank details are managed in Admin → Settings and stored in the
// database; when any is missing the checkout says so plainly instead
// of showing a blank box.
router.get("/", asyncHandler(async (req, res) => {
  const bank = await getBankSettings();
  res.json({
    bank: {
      name: bank.bankName,
      accountNumber: bank.accountNumber,
      accountName: bank.accountName,
      configured: Boolean(
        bank.bankName && bank.accountNumber && bank.accountName
      ),
    },
    payments: {
      paystack: isPaystackConfigured(),
      flutterwave: isFlutterwaveConfigured(),
    },
    notifications: {
      email: isEmailConfigured(),
    },
    contact: await getContactSettings(),
    hero: await getHeroSettings(),
  });
}));

module.exports = router;

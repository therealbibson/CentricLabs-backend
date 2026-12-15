require("dotenv").config();

const cors = require("cors");
const express = require("express");
const { connectDb, isDbConnected } = require("./config/db");
const { seedMissingSamples } = require("./utils/seedMissing");
const { getProducts } = require("./components/products");
const { cancelStaleUnpaidOrders } = require("./components/orders");
const { errorHandler } = require("./middlewares/errorHandler");
const productsRouter = require("./routes/products");
const ordersRouter = require("./routes/orders");
const quotesRouter = require("./routes/quotes");
const servicesRouter = require("./routes/services");
const adminRouter = require("./routes/admin");
const paymentsRouter = require("./routes/payments");
const authRouter = require("./routes/auth");
const configRouter = require("./routes/config");
const notificationsRouter = require("./routes/notifications");

const app = express();
const PORT = process.env.PORT ? Number(process.env.PORT) : 4000;

app.set("trust proxy", 1);
const allowedOrigins = new Set([
  "https://centric-labs-frontend.vercel.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL.replace(/\/$/, "")] : []),
]);
app.use(
  cors({
    origin(origin, callback) {
      // Non-browser clients send no Origin; browser calls must come
      // from the storefront (or local development).
      if (!origin || allowedOrigins.has(origin)) return callback(null, true);
      return callback(new Error("Origin not allowed by CORS"));
    },
  })
);
app.use(express.json({ limit: "2mb" }));

// Health
app.get("/health", async (req, res, next) => {
  try {
    const list = await getProducts();
    res.json({
      ok: true,
      service: "centriclabs-backend",
      database: isDbConnected() ? "mongodb" : "in-memory",
      products: list.length,
    });
  } catch (err) {
    next(err);
  }
});

// API routes
app.use("/api/products", productsRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/quotes", quotesRouter);
app.use("/api/admin", adminRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/auth", authRouter);
app.use("/api/config", configRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api", servicesRouter); // GET /api/categories, GET /api/services

// 404 for anything else
app.use((req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use(errorHandler);

// Connect to MongoDB if MONGODB_URI is set; if it fails (or is unset) the
// server still starts and serves the in-memory sample data.
connectDb().then(async () => {
  // Fill in any sample products/services missing from the database
  // (matched by id — existing documents are never touched). The shop
  // used to show the in-memory samples whenever the products collection
  // was empty, so the first real product added made the whole sample
  // catalogue vanish from the shop; seeding the missing samples here,
  // before the server starts listening, closes that trap for good.
  // A failure must never stop the server — it logs and the shop keeps
  // working on whatever the database already has.
  if (isDbConnected()) {
    try {
      const seeded = await seedMissingSamples();
      if (seeded.productsInserted > 0 || seeded.servicesInserted > 0) {
        // eslint-disable-next-line no-console
        console.log(
          `Seeded ${seeded.productsInserted} missing product(s) and ` +
            `${seeded.servicesInserted} missing service(s).`
        );
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        "Sample seeding failed (continuing with existing data):",
        err instanceof Error ? err.message : err
      );
    }
  }
  // Sweep abandoned online checkouts: a customer who closes the payment
  // tab never calls verify, so these pending+unpaid orders would sit in
  // the admin list forever. Run once at startup and hourly after that.
  // A failed sweep must never stop the server — it logs and retries
  // next hour.
  const sweep = () => {
    cancelStaleUnpaidOrders()
      .then((n) => {
        if (n > 0) {
          // eslint-disable-next-line no-console
          console.log(`Cancelled ${n} stale unpaid order(s).`);
        }
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.error("Stale-order sweep failed:", err.message);
      });
  };
  sweep();
  setInterval(sweep, 60 * 60 * 1000);
  app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`CentricLabs API running on http://localhost:${PORT}`);
  });
});

module.exports = app;

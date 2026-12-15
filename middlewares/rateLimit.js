// Small in-memory rate limiter for sensitive public endpoints.
// Render runs one instance for this store; this is a brake on
// credential stuffing / order spam, not a distributed quota system.
function rateLimit({ windowMs, max, message }) {
  const hits = new Map();
  return function limiter(req, res, next) {
    const now = Date.now();
    const key = `${req.ip || req.socket?.remoteAddress || "unknown"}:${req.path}`;
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      res.status(429).json({
        error: message || "Too many attempts — wait a few minutes and try again.",
      });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 5000) {
      for (const [k, times] of hits) {
        if (!times.some((t) => now - t < windowMs)) hits.delete(k);
      }
    }
    next();
  };
}

module.exports = { rateLimit };

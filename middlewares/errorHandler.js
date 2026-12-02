// Wrap an async route handler so rejected promises reach the error
// handler instead of hanging the request.
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// Final error handler — must be mounted after all routes in app.js.
 // eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  // express.json() rejects malformed JSON with a SyntaxError — that is a
  // client error (400), not a server error (500).
  if (err instanceof SyntaxError && err.status === 400) {
    return res.status(400).json({ error: "Invalid JSON in request body" });
  }
  // Route handlers throw Errors with a `status` for expected client
  // failures (bad input 400, wrong credentials 401, not found 404).
  // Honour it instead of turning every one into a bare 500. A `code`
  // on the error (e.g. EMAIL_NOT_VERIFIED) is passed through too, so
  // the frontend can branch on it instead of parsing the message.
  if (
    typeof err.status === "number" &&
    err.status >= 400 &&
    err.status < 600
  ) {
    const body = { error: err.message };
    if (typeof err.code === "string" && err.code) body.code = err.code;
    return res.status(err.status).json(body);
  }
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
}

module.exports = { asyncHandler, errorHandler };

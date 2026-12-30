const mongoose = require('mongoose');
const config = require('./constants');
const Book = require('../models/Book');
const BookIssue = require('../models/BookIssue');
const ProgramMinutes = require('../models/ProgramMinutes');
const User = require('../models/User');

// MongoDB derives an index's default name from its key pattern. When a schema
// later pins an explicit name, a database that already carries the same keys
// under the older default name rejects createIndexes with "Index already exists
// with a different name" — and awaiting that here used to abort connectDB,
// taking the whole API down over a difference that affects nothing but the
// index's label.
//
// So: if the existing index is equivalent (same keys, same options, only the
// name differs) drop it and create the declared one; anything else is logged
// and startup continues, because a missing index costs query speed, not the
// server.
function keySignature(keys) {
  return JSON.stringify(Object.entries(keys || {}).sort());
}
function optionSignature(opts) {
  const out = {};
  ['unique', 'sparse', 'expireAfterSeconds', 'partialFilterExpression'].forEach((k) => {
    if (opts && opts[k] !== undefined && opts[k] !== false) out[k] = opts[k];
  });
  return JSON.stringify(out);
}

async function ensureIndexes(model) {
  try {
    await model.createIndexes();
  } catch (err) {
    const m = /already exists with a different name:\s*(\S+)/i.exec(err.message || '');
    if (!m) {
      console.warn(`[db] ${model.modelName}: indexes not created: ${err.message}`);
      return;
    }
    const staleName = m[1];
    try {
      const stale = (await model.collection.indexes()).find((i) => i.name === staleName);
      const equivalent = model.schema
        .indexes()
        .find(
          ([keys, opts]) =>
            stale &&
            keySignature(keys) === keySignature(stale.key) &&
            optionSignature(opts) === optionSignature(stale)
        );
      if (!equivalent) {
        console.warn(
          `[db] ${model.modelName}: "${staleName}" conflicts with a declared index but is not equivalent; leaving it in place`
        );
        return;
      }
      await model.collection.dropIndex(staleName);
      await model.createIndexes();
      console.warn(`[db] ${model.modelName}: replaced stale index "${staleName}" with the declared name`);
    } catch (e2) {
      console.warn(`[db] ${model.modelName}: could not reconcile index "${staleName}": ${e2.message}`);
    }
  }
}

// Never print Atlas credentials in Render logs. Replaces the userinfo section
// of any mongodb:// or mongodb+srv:// URI with **** while keeping host + db.
function maskMongoUri(uri) {
  const raw = String(uri || '');
  try {
    const u = new URL(raw);
    if (u.username || u.password) {
      u.username = '****';
      u.password = '';
      return u.toString();
    }
    return raw;
  } catch {
    return raw.replace(/(\/\/[^/@\s]+@)/, '//****@');
  }
}

// A production service pointed at localhost can never reach Atlas. Catch that
// before waiting for a 30-second server-selection timeout, and name the exact
// Render env var to fix.
function assertMongoUri(uri = config.MONGO_URI, nodeEnv = config.NODE_ENV) {
  const raw = String(uri || '').trim();
  if (!raw) return 'MONGO_URI is empty. Set it in Render → Environment to your MongoDB Atlas SRV URI.';
  if (!/^mongodb(\+srv)?:\/\//i.test(raw)) {
    return 'MONGO_URI must start with mongodb+srv:// (Atlas) or mongodb://.';
  }
  if (nodeEnv === 'production' && /^mongodb:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i.test(raw)) {
    return (
      'MONGO_URI points at localhost, which cannot reach MongoDB Atlas from Render. ' +
      'Set MONGO_URI in Render → Environment to ' +
      'mongodb+srv://<user>:<url-encoded-password>@<cluster>.mongodb.net/<db>?retryWrites=true&w=majority'
    );
  }
  return null;
}

// Turn the raw driver error into actionable Render/Atlas instructions without
// ever echoing credentials.
function explainMongoError(err, maskedUri) {
  const name = String((err && err.name) || '');
  const code = err && err.code;
  const msg = String((err && err.message) || '');
  const lower = `${name} ${msg}`.toLowerCase();

  const hints = [];
  if (
    name === 'MongoServerSelectionError' ||
    lower.includes('could not connect to any servers') ||
    lower.includes('server selection') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('etimedout') ||
    lower.includes('network is unreachable')
  ) {
    hints.push(
      'Atlas Network Access: add 0.0.0.0/0 (Allow Access from Anywhere), or add every Render egress IP. ' +
        'Render free-plan outbound IPs rotate, so 0.0.0.0/0 is the reliable choice.'
    );
    hints.push('Atlas cluster: confirm the cluster is not paused and its region/DNS resolves.');
    hints.push('MONGO_URI: confirm the host matches the Atlas cluster and the database user has readWrite on the target DB.');
  }
  if (code === 18 || lower.includes('authenticationfailed') || lower.includes('bad auth') || lower.includes('auth failed')) {
    hints.push(
      'Atlas Database User: confirm username + password, and URL-encode special characters in the password ' +
        '(@ -> %40, # -> %23, : -> %3A, / -> %2F, % -> %25).'
    );
  }
  if (name === 'MongoParseError' || lower.includes('invalid scheme') || lower.includes('invalid connection string')) {
    hints.push('MONGO_URI syntax: use mongodb+srv://<user>:<url-encoded-password>@<cluster>.mongodb.net/<db>?retryWrites=true&w=majority');
  }
  if (!hints.length) {
    hints.push('Check MONGO_URI, Atlas Network Access, and the Atlas Database User for this service.');
  }
  hints.push(`Configured MONGO_URI (masked): ${maskedUri}`);
  return hints;
}

async function connectDB() {
  const uri = config.MONGO_URI;
  const maskedUri = maskMongoUri(uri);
  const uriProblem = assertMongoUri(uri, config.NODE_ENV);
  if (uriProblem) {
    console.error(`[db] MONGO_URI configuration error: ${uriProblem}`);
    process.exit(1);
  }

  const serverSelectionTimeoutMS = parseInt(
    process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS || '15000',
    10
  );
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS });
    // Drop the old "stockNumber+title+author+category" text index (if a build
    // from an earlier run left it behind) and create the Unicode-safe
    // "catalog_text" index defined in the Book schema.
    try {
      await Book.syncIndexes();
    } catch (err) {
      console.warn(`[db] Book.syncIndexes skipped: ${err.message}`);
    }
    // Everything else uses createIndexes rather than syncIndexes on purpose:
    // syncIndexes DROPS any index not declared in the schema, and these models
    // carry indexes added by hand or by scripts. createIndexes is additive, so
    // booting the API can never quietly delete an index that is not visible in
    // the model files.
    //
    // These back the home page reads: the loan-availability lookup on BookIssue
    // (status + stockNumber), the approved-events strip on ProgramMinutes
    // (status + date) and the member counters on User (status + membershipId).
    await ensureIndexes(BookIssue);
    await ensureIndexes(ProgramMinutes);
    await ensureIndexes(User);
    // eslint-disable-next-line no-console
    console.log(`MongoDB connected: ${maskedUri} (db: ${mongoose.connection.name})`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[db] MongoDB connection error: ${err.message}`);
    for (const hint of explainMongoError(err, maskedUri)) {
      console.error(`  - ${hint}`);
    }
    process.exit(1);
  }
}

module.exports = connectDB;
module.exports.maskMongoUri = maskMongoUri;
module.exports.assertMongoUri = assertMongoUri;
module.exports.explainMongoError = explainMongoError;

// Zoezi admin authentication: token signing and route guards
const jwt = require('jsonwebtoken');
const AdminUser = require('../models/AdminUser');

const ADMIN_TOKEN_TTL_SECONDS = 24 * 60 * 60;

const getAdminSecret = () => process.env.ZOEZI_ADMIN_JWT_SECRET;

// While 'true' is not set, guards only log requests they would have blocked.
// Lets the server ship before the admin panel starts sending tokens.
const isEnforcing = () => process.env.ZOEZI_ADMIN_AUTH_ENFORCE === 'true';

// Legacy credentials from ZOEZI_ADMIN_USERS / ZOEZI_ADMIN_PASSWORDS (comma-separated, matched by position)
const getEnvAdmins = () => {
  const users = (process.env.ZOEZI_ADMIN_USERS || '').split(',').map(u => u.trim());
  const passwords = (process.env.ZOEZI_ADMIN_PASSWORDS || '').split(',').map(p => p.trim());
  return users
    .map((username, i) => ({ username, password: passwords[i] }))
    .filter(a => a.username);
};

const signAdminToken = (admin) => jwt.sign(
  { sub: admin._id.toString(), username: admin.username, tv: admin.tokenVersion, type: 'admin' },
  getAdminSecret(),
  { expiresIn: ADMIN_TOKEN_TTL_SECONDS }
);

const getBearerToken = (req) => {
  const auth = req.headers.authorization || '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : null;
};

// Returns the admin for a valid admin token, otherwise null
const resolveAdmin = async (token) => {
  const secret = getAdminSecret();
  if (!token || !secret) return null;

  let payload;
  try {
    payload = jwt.verify(token, secret);
  } catch {
    return null;
  }
  if (payload.type !== 'admin') return null;

  const admin = await AdminUser.findById(payload.sub).select('username active tokenVersion');
  if (!admin || !admin.active || admin.tokenVersion !== payload.tv) return null;
  return admin;
};

// Returns { id, type } for a valid student/tutor/alumni token, otherwise null
const resolveUser = (token) => {
  // Same secret (and fallback) that routes/auth.js signs user tokens with
  const secret = process.env.ZOEZI_JWT_SECRET || 'zoezi_secret';
  if (!token) return null;
  try {
    const payload = jwt.verify(token, secret);
    return payload.id ? { id: String(payload.id), type: payload.type } : null;
  } catch {
    return null;
  }
};

const deny = (req, res, next, reason) => {
  if (!isEnforcing()) {
    console.warn(`[admin-auth] would block ${req.method} ${req.originalUrl}: ${reason}`);
    return next();
  }
  return res.status(401).json({ status: 'error', message: 'Admin authentication required' });
};

/**
 * Allow the request if it carries a valid admin token, or a user token that passes `allowUser`.
 * allowUser(user, req) receives { id, type } from the student/tutor/alumni JWT.
 */
const guard = (allowUser) => async (req, res, next) => {
  try {
    const token = getBearerToken(req);
    const admin = await resolveAdmin(token);
    if (admin) {
      req.admin = admin;
      return next();
    }
    if (allowUser) {
      const user = resolveUser(token);
      if (user && allowUser(user, req)) {
        req.authUser = user;
        return next();
      }
    }
    return deny(req, res, next, token ? 'invalid or unauthorized token' : 'no token');
  } catch (err) {
    console.error('[admin-auth] guard error:', err);
    return res.status(500).json({ status: 'error', message: 'Authentication check failed' });
  }
};

// Admin only
const requireAdmin = guard(null);

// Admin, or a logged-in user of one of the given types (e.g. tutors managing curriculum)
const requireAdminOrUserType = (...types) => guard((user) => types.includes(user.type));

// Admin, or the user whose id is in req.params[param]
const requireAdminOrSelf = (param) => guard((user, req) => user.id === String(req.params[param]));

// Admin only, enforced even while ZOEZI_ADMIN_AUTH_ENFORCE is off (used for managing admin accounts)
const requireAdminStrict = async (req, res, next) => {
  try {
    const admin = await resolveAdmin(getBearerToken(req));
    if (!admin) {
      return res.status(401).json({ status: 'error', message: 'Admin authentication required' });
    }
    req.admin = admin;
    next();
  } catch (err) {
    console.error('[admin-auth] guard error:', err);
    return res.status(500).json({ status: 'error', message: 'Authentication check failed' });
  }
};

module.exports = {
  ADMIN_TOKEN_TTL_SECONDS,
  getAdminSecret,
  getEnvAdmins,
  signAdminToken,
  getBearerToken,
  resolveAdmin,
  requireAdmin,
  requireAdminOrUserType,
  requireAdminOrSelf,
  requireAdminStrict
};

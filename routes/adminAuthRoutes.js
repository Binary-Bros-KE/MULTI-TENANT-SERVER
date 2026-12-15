// Admin Auth Routes - Zoezi admin panel login backed by the AdminUser collection
const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const AdminUser = require('../models/AdminUser');
const {
  ADMIN_TOKEN_TTL_SECONDS,
  getAdminSecret,
  signAdminToken,
  getBearerToken,
  resolveAdmin
} = require('../utils/adminAuth');

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const SALT_ROUNDS = parseInt(process.env.ZOEZI_BCRYPT_SALT_ROUNDS || '10');

// Compared against when the username is unknown, so response time doesn't reveal which usernames exist
const DUMMY_HASH = bcrypt.hashSync('zoezi-admin-dummy-password', SALT_ROUNDS);

const invalidCredentials = (res) => res.status(401).json({
  status: 'error',
  message: 'Invalid username or password'
});

// Legacy credentials from ZOEZI_ADMIN_USERS / ZOEZI_ADMIN_PASSWORDS (comma-separated, matched by position)
const findEnvPassword = (username) => {
  const users = (process.env.ZOEZI_ADMIN_USERS || '').split(',').map(u => u.trim());
  const passwords = (process.env.ZOEZI_ADMIN_PASSWORDS || '').split(',').map(p => p.trim());
  const index = users.indexOf(username);
  return index === -1 || !users[index] ? null : passwords[index];
};

// Creates the DB account for an admin that so far only exists in the env file
const migrateEnvAdmin = async (username, password) => {
  const envPassword = findEnvPassword(username);
  if (!envPassword || password !== envPassword) return null;

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  try {
    const admin = await AdminUser.create({ username, passwordHash, createdFrom: 'env' });
    console.log(`[admin-auth] migrated admin "${username}" from env to database`);
    return admin;
  } catch (err) {
    // Another login created the account at the same moment
    if (err.code === 11000) return AdminUser.findOne({ username });
    throw err;
  }
};

/**
 * POST /api/admin/auth
 * Log in with username/password and receive a signed admin token
 */
router.post('/auth', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!getAdminSecret()) {
      console.error('[admin-auth] ZOEZI_ADMIN_JWT_SECRET is not set');
      return res.status(500).json({ status: 'error', message: 'Admin authentication not configured' });
    }

    if (!username || !password) {
      return res.status(400).json({ status: 'error', message: 'Username and password are required' });
    }

    let admin = await AdminUser.findOne({ username });

    if (!admin) {
      admin = await migrateEnvAdmin(username, password);
      if (!admin) {
        await bcrypt.compare(password, DUMMY_HASH);
        return invalidCredentials(res);
      }
    } else {
      if (!admin.active) return invalidCredentials(res);

      if (admin.lockUntil && admin.lockUntil > new Date()) {
        return res.status(429).json({
          status: 'error',
          message: 'Too many failed attempts. Please try again in a few minutes.'
        });
      }

      const valid = await bcrypt.compare(password, admin.passwordHash);
      if (!valid) {
        admin.failedLoginAttempts += 1;
        if (admin.failedLoginAttempts >= MAX_FAILED_ATTEMPTS) {
          admin.failedLoginAttempts = 0;
          admin.lockUntil = new Date(Date.now() + LOCK_MINUTES * 60 * 1000);
        }
        await admin.save();
        return invalidCredentials(res);
      }
    }

    admin.failedLoginAttempts = 0;
    admin.lockUntil = undefined;
    admin.lastLoginAt = new Date();
    await admin.save();

    const token = signAdminToken(admin);
    const expiresAt = new Date(Date.now() + ADMIN_TOKEN_TTL_SECONDS * 1000);

    res.status(200).json({
      status: 'success',
      message: 'Authentication successful',
      data: {
        authenticated: true,
        username: admin.username,
        token,
        expiresAt: expiresAt.toISOString()
      }
    });
  } catch (error) {
    console.error('Admin auth error:', error);
    res.status(500).json({ status: 'error', message: 'Authentication failed' });
  }
});

/**
 * GET /api/admin/me
 * Confirm the current admin token is still valid
 */
router.get('/me', async (req, res) => {
  const admin = await resolveAdmin(getBearerToken(req)).catch(() => null);
  if (!admin) {
    return res.status(401).json({ status: 'error', message: 'Admin authentication required' });
  }
  res.status(200).json({ status: 'success', data: { username: admin.username } });
});

// Admin authentication check endpoint
router.get('/check-auth', (req, res) => {
  // This endpoint just confirms the server is running and admin auth is available
  res.status(200).json({
    status: 'success',
    message: 'Admin auth service available',
    requiresAuth: true
  });
});

module.exports = router;

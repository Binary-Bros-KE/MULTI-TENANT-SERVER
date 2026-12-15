// Admin User Routes - manage Zoezi admin panel accounts (list, create, edit, reset password, delete)
const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const asyncHandler = require('express-async-handler');
const AdminUser = require('../models/AdminUser');
const {
  ADMIN_TOKEN_TTL_SECONDS,
  getEnvAdmins,
  signAdminToken,
  requireAdminStrict
} = require('../utils/adminAuth');

const SALT_ROUNDS = parseInt(process.env.ZOEZI_BCRYPT_SALT_ROUNDS || '10');
const MIN_PASSWORD_LENGTH = 8;
const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,50}$/;

// Every route here manages admin accounts, so it is always enforced
router.use(requireAdminStrict);

const fail = (res, code, message) => res.status(code).json({ status: 'error', message });

const passwordError = (password) => {
  if (!password || typeof password !== 'string') return 'Password is required';
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  return null;
};

// An env admin whose DB record is deleted or renamed would be re-created from ZOEZI_ADMIN_USERS on next login
const isEnvAdmin = (username) => getEnvAdmins().some(a => a.username === username);

const countOtherActiveAdmins = (id) => AdminUser.countDocuments({ _id: { $ne: id }, active: true });

const toPublic = (admin, currentAdminId) => ({
  _id: admin._id,
  username: admin.username,
  active: admin.active,
  locked: Boolean(admin.lockUntil && admin.lockUntil > new Date()),
  lastLoginAt: admin.lastLoginAt,
  createdAt: admin.createdAt,
  createdFrom: admin.createdFrom,
  inEnv: isEnvAdmin(admin.username),
  isSelf: String(admin._id) === String(currentAdminId)
});

const findTarget = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    fail(res, 404, 'Admin not found');
    return null;
  }
  const admin = await AdminUser.findById(req.params.id);
  if (!admin) fail(res, 404, 'Admin not found');
  return admin;
};

/**
 * GET /api/admin/users
 * List admin accounts, plus env admins that haven't logged in yet (no DB account)
 */
router.get('/', asyncHandler(async (req, res) => {
  const admins = await AdminUser.find().sort({ createdAt: 1 });
  const dbUsernames = new Set(admins.map(a => a.username));
  const pendingEnvAdmins = getEnvAdmins().map(a => a.username).filter(u => !dbUsernames.has(u));

  res.status(200).json({
    status: 'success',
    data: {
      admins: admins.map(a => toPublic(a, req.admin._id)),
      pendingEnvAdmins
    }
  });
}));

/**
 * POST /api/admin/users
 * Create an admin account
 */
router.post('/', asyncHandler(async (req, res) => {
  const username = (req.body.username || '').trim();
  const { password } = req.body;

  if (!USERNAME_PATTERN.test(username)) {
    return fail(res, 400, 'Username must be 3-50 characters: letters, numbers, dots, dashes or underscores');
  }
  const pwError = passwordError(password);
  if (pwError) return fail(res, 400, pwError);

  if (await AdminUser.exists({ username })) return fail(res, 409, 'An admin with that username already exists');

  const admin = await AdminUser.create({
    username,
    passwordHash: await bcrypt.hash(password, SALT_ROUNDS),
    createdFrom: 'manual'
  });

  res.status(201).json({ status: 'success', message: `Admin "${username}" created`, data: toPublic(admin, req.admin._id) });
}));

/**
 * PUT /api/admin/users/me/password
 * Change your own password (requires current password). Returns a fresh token for this session.
 */
router.put('/me/password', asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const admin = await AdminUser.findById(req.admin._id);

  if (!currentPassword || !(await bcrypt.compare(currentPassword, admin.passwordHash))) {
    return fail(res, 400, 'Current password is incorrect');
  }
  const pwError = passwordError(newPassword);
  if (pwError) return fail(res, 400, pwError);

  admin.passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
  admin.tokenVersion += 1; // log out other sessions
  await admin.save();

  res.status(200).json({
    status: 'success',
    message: 'Password changed',
    data: {
      token: signAdminToken(admin),
      expiresAt: new Date(Date.now() + ADMIN_TOKEN_TTL_SECONDS * 1000).toISOString()
    }
  });
}));

/**
 * PATCH /api/admin/users/:id
 * Rename and/or activate/deactivate an admin
 */
router.patch('/:id', asyncHandler(async (req, res) => {
  const admin = await findTarget(req, res);
  if (!admin) return;
  const isSelf = String(admin._id) === String(req.admin._id);

  if (req.body.username !== undefined) {
    const username = String(req.body.username).trim();
    if (username !== admin.username) {
      if (!USERNAME_PATTERN.test(username)) {
        return fail(res, 400, 'Username must be 3-50 characters: letters, numbers, dots, dashes or underscores');
      }
      if (isEnvAdmin(admin.username)) {
        return fail(res, 400, `"${admin.username}" is still listed in ZOEZI_ADMIN_USERS. Remove it there before renaming, or it would be re-created on next login.`);
      }
      if (await AdminUser.exists({ username })) return fail(res, 409, 'An admin with that username already exists');
      admin.username = username;
    }
  }

  if (req.body.active !== undefined) {
    const active = Boolean(req.body.active);
    if (!active && admin.active) {
      if (isSelf) return fail(res, 400, 'You cannot deactivate your own account');
      if ((await countOtherActiveAdmins(admin._id)) === 0) return fail(res, 400, 'At least one active admin is required');
      admin.tokenVersion += 1; // end their sessions now
    }
    admin.active = active;
  }

  await admin.save();
  res.status(200).json({ status: 'success', message: 'Admin updated', data: toPublic(admin, req.admin._id) });
}));

/**
 * PUT /api/admin/users/:id/password
 * Set a new password for another admin (logs them out everywhere)
 */
router.put('/:id/password', asyncHandler(async (req, res) => {
  const admin = await findTarget(req, res);
  if (!admin) return;

  if (String(admin._id) === String(req.admin._id)) {
    return fail(res, 400, 'Use "Change my password" to change your own password');
  }
  const pwError = passwordError(req.body.password);
  if (pwError) return fail(res, 400, pwError);

  admin.passwordHash = await bcrypt.hash(req.body.password, SALT_ROUNDS);
  admin.tokenVersion += 1;
  admin.failedLoginAttempts = 0;
  admin.lockUntil = undefined;
  await admin.save();

  res.status(200).json({ status: 'success', message: `Password reset for "${admin.username}"`, data: toPublic(admin, req.admin._id) });
}));

/**
 * POST /api/admin/users/:id/unlock
 * Clear a lockout caused by too many failed logins
 */
router.post('/:id/unlock', asyncHandler(async (req, res) => {
  const admin = await findTarget(req, res);
  if (!admin) return;

  admin.failedLoginAttempts = 0;
  admin.lockUntil = undefined;
  await admin.save();

  res.status(200).json({ status: 'success', message: `"${admin.username}" unlocked`, data: toPublic(admin, req.admin._id) });
}));

/**
 * DELETE /api/admin/users/:id
 * Permanently delete an admin account
 */
router.delete('/:id', asyncHandler(async (req, res) => {
  const admin = await findTarget(req, res);
  if (!admin) return;

  if (String(admin._id) === String(req.admin._id)) return fail(res, 400, 'You cannot delete your own account');
  if (isEnvAdmin(admin.username)) {
    return fail(res, 400, `"${admin.username}" is still listed in ZOEZI_ADMIN_USERS and would be re-created on next login. Deactivate it instead, or remove it from the env file first.`);
  }
  if (admin.active && (await countOtherActiveAdmins(admin._id)) === 0) {
    return fail(res, 400, 'At least one active admin is required');
  }

  await AdminUser.deleteOne({ _id: admin._id });
  res.status(200).json({ status: 'success', message: `Admin "${admin.username}" deleted` });
}));

module.exports = router;

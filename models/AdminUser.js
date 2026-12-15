// Admin User Model - Zoezi admin panel accounts
const mongoose = require('mongoose');

const adminUserSchema = new mongoose.Schema({
  username: {
    type: String,
    required: true,
    unique: true,
    trim: true
  },
  passwordHash: {
    type: String,
    required: true
  },
  role: {
    type: String,
    enum: ['admin'],
    default: 'admin'
  },
  active: {
    type: Boolean,
    default: true
  },
  // Bump to invalidate every token already issued to this admin
  tokenVersion: {
    type: Number,
    default: 0
  },
  failedLoginAttempts: {
    type: Number,
    default: 0
  },
  lockUntil: {
    type: Date
  },
  lastLoginAt: {
    type: Date
  },
  // 'env' when created automatically from ZOEZI_ADMIN_USERS on first login
  createdFrom: {
    type: String,
    enum: ['env', 'manual'],
    default: 'manual'
  }
}, { timestamps: true });

const AdminUser = mongoose.model('AdminUser', adminUserSchema);

module.exports = AdminUser;

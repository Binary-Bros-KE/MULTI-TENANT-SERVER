const mongoose = require('mongoose');
const { getRegistryDB } = require('../config/db');

const registryConnection = getRegistryDB();

// A qualification Arobisca has awarded. Only verified credentials appear publicly;
// revoked ones still resolve on the verify page so employers see the status.
const CredentialSchema = new mongoose.Schema({
  credentialId: { type: String, required: true, unique: true },
  profile: { type: mongoose.Schema.Types.ObjectId, ref: 'AlumniProfile', required: true, index: true },
  qualification: { type: String, required: true, trim: true },
  courseName: { type: String, trim: true },
  level: { type: String, trim: true },
  admissionNumber: { type: String, trim: true },
  sourceAlumniId: { type: mongoose.Schema.Types.ObjectId },
  // Issued to a current student when their results passed (see utils/registryStudents.js).
  sourceStudentId: { type: mongoose.Schema.Types.ObjectId },
  exams: [{
    name: { type: String, trim: true },
    date: Date,
    result: { type: String, trim: true }
  }],
  completedOn: Date,
  awardedOn: Date,
  status: { type: String, enum: ['pending', 'verified', 'revoked'], default: 'pending', index: true },
  verifiedAt: Date,
  verifiedBy: String,
  revokedAt: Date,
  revokedReason: String,
  isDemo: { type: Boolean, default: false }
}, { timestamps: true });

CredentialSchema.index({ sourceAlumniId: 1 }, { unique: true, partialFilterExpression: { sourceAlumniId: { $exists: true } } });
CredentialSchema.index({ sourceStudentId: 1 }, { unique: true, partialFilterExpression: { sourceStudentId: { $exists: true } } });
CredentialSchema.index({ qualification: 1 });

module.exports = registryConnection.models.Credential || registryConnection.model('Credential', CredentialSchema);

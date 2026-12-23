const mongoose = require('mongoose');
const { getRegistryDB } = require('../config/db');

const registryConnection = getRegistryDB();

// One registry profile per person. Qualifications live in Credential documents
// controlled by Arobisca; alumni may only edit contact, location, employment and visibility.
const AlumniProfileSchema = new mongoose.Schema({
  profileNumber: { type: String, required: true, unique: true },
  firstName: { type: String, required: true, trim: true },
  lastName: { type: String, required: true, trim: true },
  gender: String,
  nationalId: { type: String, trim: true },
  email: { type: String, trim: true, lowercase: true },
  phoneNumber: { type: String, trim: true },
  admissionNumbers: [{ type: String, trim: true }],
  sourceAlumniIds: [{ type: mongoose.Schema.Types.ObjectId }],
  about: { type: String, trim: true, maxlength: 400 },
  location: {
    town: { type: String, trim: true },
    county: { type: String, trim: true },
    country: { type: String, trim: true, default: 'Kenya' }
  },
  // Profile photo carried over from the student record (printed on certificates
  // whose design has a photo box).
  photo: {
    url: String,
    publicId: String
  },
  employment: {
    employer: { type: String, trim: true },
    jobTitle: { type: String, trim: true },
    startedOn: Date,
    updatedAt: Date
  },
  visibility: {
    listed: { type: Boolean, default: true },
    showEmployment: { type: Boolean, default: true },
    showLocation: { type: Boolean, default: true },
    // Opt-in: email and phone appear on the public profile only when the alumnus enables this.
    showContact: { type: Boolean, default: false }
  },
  account: {
    passwordHash: String,
    claimedAt: Date,
    lastLoginAt: Date
  },
  claim: {
    codeHash: String,
    expiresAt: Date,
    attempts: { type: Number, default: 0 },
    issuedBy: String
  },
  // Still a student: issued a certificate on passing, but kept out of the public
  // directory and alumni accounts until they graduate.
  enrolled: { type: Boolean, default: false },
  isDemo: { type: Boolean, default: false }
}, { timestamps: true });

AlumniProfileSchema.index({ email: 1 });
AlumniProfileSchema.index({ nationalId: 1 });
AlumniProfileSchema.index({ admissionNumbers: 1 });
AlumniProfileSchema.index({ 'location.county': 1 });

AlumniProfileSchema.virtual('fullName').get(function () {
  return `${this.firstName} ${this.lastName}`.trim();
});

module.exports = registryConnection.models.AlumniProfile || registryConnection.model('AlumniProfile', AlumniProfileSchema);

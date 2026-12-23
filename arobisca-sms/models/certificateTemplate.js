const mongoose = require('mongoose');
const { getRegistryDB } = require('../config/db');

const registryConnection = getRegistryDB();

// A certificate design Arobisca uploads once; every certificate for the qualifications it
// covers is drawn from it on demand instead of storing one file per alumnus.
// Positions and sizes are fractions/percentages of the background, so they survive a
// background being replaced with a higher-resolution copy of the same design.
const CertificateTemplateSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  qualifications: [{ type: String, trim: true }],
  // Used for any verified qualification that no other template names.
  isDefault: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
  background: {
    originalName: String,
    storedName: { type: String, required: true },
    mimeType: { type: String, required: true },
    width: Number,
    height: Number,
    size: Number,
    sha256: String
  },
  // Each field is a line of text with {placeholders}, e.g. "Awarded on {awardedOn}".
  fields: [{
    text: { type: String, required: true },
    x: Number,
    y: Number,
    size: Number,
    maxWidth: Number,
    font: String,
    color: String,
    align: { type: String, enum: ['left', 'center', 'right'], default: 'center' }
  }],
  // Box for the student's profile photo, when the design has one.
  photo: {
    enabled: { type: Boolean, default: false },
    x: Number,
    y: Number,
    width: Number,
    height: Number
  },
  qr: {
    enabled: { type: Boolean, default: true },
    x: Number,
    y: Number,
    size: Number
  },
  updatedBy: String
}, { timestamps: true });

CertificateTemplateSchema.index({ qualifications: 1 });

module.exports = registryConnection.models.CertificateTemplate
  || registryConnection.model('CertificateTemplate', CertificateTemplateSchema);

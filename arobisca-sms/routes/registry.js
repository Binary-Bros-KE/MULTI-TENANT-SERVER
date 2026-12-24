const express = require('express');
const asyncHandler = require('express-async-handler');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const mongoose = require('mongoose');
const protect = require('../middleware/auth');
const { getRegistryMode } = require('../config/db');
const AlumniProfile = require('../models/alumniProfile');
const Credential = require('../models/credential');
const Alumni = require('../models/alumni');
const Admin = require('../models/admin');
const Course = require('../models/courses');
const CertificateTemplate = require('../models/certificateTemplate');
const {
  KENYA_COUNTIES, emailConfigured, escapeRegex, hashCode, newClaimCode, newCredentialId, newProfileNumber,
  ownProfile, publicCredential, publicProfile, publicSiteUrl, rateLimit, sendClaimCodeEmail
} = require('../utils/registry');
const { DEMO_PASSWORD, seedDemoRegistry } = require('../utils/registryDemoSeed');
const certificates = require('../utils/certificates');
const { syncGraduates } = require('../utils/registryGraduates');
const { issueForAllStudents } = require('../utils/registryStudents');

const router = express.Router();

// Certificate designs are images only: the admin editor has to show them on screen.
const templateUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, callback) => callback(null, Boolean(certificates.TEMPLATE_TYPES[file.mimetype]))
});

const isDemo = () => getRegistryMode() === 'demo';
const isObjectId = (value) => mongoose.isValidObjectId(value);
const clean = (value, max = 120) => (typeof value === 'string' ? value.trim().slice(0, max) : undefined);
const toDate = (value) => {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
};
const fail = (res, status, message) => res.status(status).json({ success: false, message });

const requireRole = (role) => [protect, (req, res, next) => (
  req.user?.role === role ? next() : fail(res, 403, 'You do not have access to this action.')
)];
const requireAdmin = requireRole('admin');
const requireAlumni = requireRole('alumni');

const adminName = async (req) => {
  const admin = isObjectId(req.user.id) ? await Admin.findById(req.user.id).select('username').lean() : null;
  return admin?.username || 'Arobisca admin';
};

const signAlumniToken = (profile) => jwt.sign(
  { id: profile._id, role: 'alumni' },
  process.env.AROBISCA_SMS_JWT_SECRET,
  { expiresIn: '7d' }
);

const findByIdentifier = (identifier) => {
  const value = clean(identifier, 120);
  if (!value) return null;
  return AlumniProfile.findOne({
    enrolled: { $ne: true },
    ...(value.includes('@') ? { email: value.toLowerCase() } : { admissionNumbers: new RegExp(`^${escapeRegex(value)}$`, 'i') })
  });
};

// Draws the certificate from the template for this qualification. Anything not yet
// verified is stamped so a preview can never pass for the real certificate.
// publicOnly: the public site never shows a current student's certificate; they are
// only on the public registry once they graduate.
const sendGeneratedCertificate = async (res, credential, { disposition = 'inline', template, publicOnly = false } = {}) => {
  const profile = await AlumniProfile.findById(credential.profile).lean();
  if (!profile || (publicOnly && profile.enrolled)) return fail(res, 404, 'No verified credential matches this ID.');
  let pdf;
  try {
    pdf = await certificates.renderCredentialCertificate({ credential, profile, template });
  } catch (error) {
    if (error.code === 'ENOENT') return fail(res, 404, 'The certificate design file is missing. Please contact Arobisca.');
    throw error;
  }
  if (!pdf) return fail(res, 404, 'No certificate is available for this qualification yet.');
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${disposition}; filename="${credential.credentialId}.pdf"`,
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff'
  });
  return res.send(Buffer.from(pdf));
};

// Certificate previews for verified credentials of graduates (one design lookup per
// qualification per request).
const previewsFor = async (pairs) => {
  const designs = new Map();
  const previews = new Map();
  for (const { credential, profile } of pairs) {
    if (!profile || profile.enrolled || credential.status !== 'verified') continue;
    if (!designs.has(credential.qualification)) designs.set(credential.qualification, await certificates.findTemplateFor(CertificateTemplate, credential.qualification));
    const design = designs.get(credential.qualification);
    if (design) previews.set(credential.credentialId, certificates.previewLayout(design, certificates.fieldValues(credential, profile)));
  }
  return previews;
};
const attachPreviews = (publicCredentials, previews) => {
  for (const item of publicCredentials) if (previews.has(item.credentialId)) item.preview = previews.get(item.credentialId);
};

const readCredentialInput = (body) => {
  const exams = Array.isArray(body.exams) ? body.exams.slice(0, 10).map(exam => ({
    name: clean(exam?.name, 80),
    date: toDate(exam?.date),
    result: clean(exam?.result, 60)
  })).filter(exam => exam.name) : undefined;
  return {
    qualification: clean(body.qualification, 160),
    courseName: clean(body.courseName ?? body.qualification, 160),
    level: clean(body.level, 60),
    admissionNumber: clean(body.admissionNumber, 60),
    exams,
    completedOn: toDate(body.completedOn),
    awardedOn: toDate(body.awardedOn)
  };
};

const applyContactAndCareer = (profile, body) => {
  if (body.phoneNumber !== undefined) profile.phoneNumber = clean(body.phoneNumber, 30);
  if (body.about !== undefined) profile.about = clean(body.about, 400);
  if (body.location) {
    profile.location = {
      town: clean(body.location.town, 80),
      county: KENYA_COUNTIES.includes(body.location.county) ? body.location.county : undefined,
      country: clean(body.location.country, 60) || 'Kenya'
    };
  }
  if (body.employment) {
    profile.employment = {
      employer: clean(body.employment.employer, 120),
      jobTitle: clean(body.employment.jobTitle, 120),
      startedOn: toDate(body.employment.startedOn),
      updatedAt: new Date()
    };
  }
  if (body.visibility) {
    profile.visibility = {
      listed: body.visibility.listed !== false,
      showEmployment: body.visibility.showEmployment !== false,
      showLocation: body.visibility.showLocation !== false,
      showContact: body.visibility.showContact === true
    };
  }
};

const setEmail = async (profile, email) => {
  const value = clean(email, 120)?.toLowerCase();
  if (!value) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'Enter a valid email address.';
  if (await AlumniProfile.exists({ email: value, _id: { $ne: profile._id } })) return 'That email is already used by another alumni profile.';
  profile.email = value;
  return null;
};

// =====================================================================
// PUBLIC: search, profiles and credential verification
// =====================================================================

// Keeps the "certificate available" flags on public credentials current (cheap: one
// small query at most every 30 seconds).
router.use(asyncHandler(async (req, res, next) => {
  await certificates.refreshCoverage(CertificateTemplate);
  next();
}));

const searchLimit = rateLimit({ windowMs: 60 * 1000, max: 120, keyPrefix: 'registry-search' });
const verifyLimit = rateLimit({ windowMs: 60 * 1000, max: 60, keyPrefix: 'registry-verify' });

router.get('/config', searchLimit, asyncHandler(async (req, res) => {
  const listedIds = await AlumniProfile.distinct('_id', { 'visibility.listed': { $ne: false }, enrolled: { $ne: true } });
  const [qualifications, counties] = await Promise.all([
    Credential.distinct('qualification', { status: 'verified', profile: { $in: listedIds } }),
    AlumniProfile.distinct('location.county', { _id: { $in: listedIds }, 'visibility.showLocation': { $ne: false } })
  ]);
  res.json({
    success: true,
    data: {
      mode: getRegistryMode(),
      siteUrl: publicSiteUrl(),
      qualifications: qualifications.sort(),
      counties: counties.filter(Boolean).sort(),
      allCounties: KENYA_COUNTIES
    }
  });
}));

router.get('/search', searchLimit, asyncHandler(async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(48, Math.max(1, Number.parseInt(req.query.limit, 10) || 12));
  const q = clean(req.query.q, 80);
  const qualification = clean(req.query.qualification, 160);
  const county = clean(req.query.county, 60);
  const town = clean(req.query.town, 80);

  const credentialFilter = { status: 'verified' };
  if (qualification) credentialFilter.qualification = qualification;
  const profileIds = await Credential.distinct('profile', credentialFilter);

  const filter = { _id: { $in: profileIds }, 'visibility.listed': { $ne: false }, enrolled: { $ne: true } };
  const and = [];
  // Alumni who hide their location must never be matched by a location search.
  if (county || town) filter['visibility.showLocation'] = { $ne: false };
  if (county) filter['location.county'] = new RegExp(`^${escapeRegex(county)}$`, 'i');
  if (town) filter['location.town'] = new RegExp(escapeRegex(town), 'i');
  for (const term of (q || '').split(/\s+/).filter(Boolean).slice(0, 5)) {
    const pattern = new RegExp(escapeRegex(term), 'i');
    and.push({ $or: [
      { firstName: pattern },
      { lastName: pattern },
      { 'employment.employer': pattern, 'visibility.showEmployment': { $ne: false } },
      { 'employment.jobTitle': pattern, 'visibility.showEmployment': { $ne: false } }
    ] });
  }
  if (and.length) filter.$and = and;

  const [total, profiles] = await Promise.all([
    AlumniProfile.countDocuments(filter),
    AlumniProfile.find(filter).sort({ lastName: 1, firstName: 1 }).skip((page - 1) * limit).limit(limit).lean()
  ]);
  const credentials = await Credential.find({ profile: { $in: profiles.map(profile => profile._id) }, status: 'verified' })
    .sort({ completedOn: -1 }).lean();
  const byProfile = new Map();
  for (const credential of credentials) {
    const key = String(credential.profile);
    byProfile.set(key, [...(byProfile.get(key) || []), credential]);
  }

  const data = profiles.map(profile => publicProfile(profile, byProfile.get(String(profile._id)) || []));
  const profileById = new Map(profiles.map(profile => [String(profile._id), profile]));
  attachPreviews(data.flatMap(person => person.qualifications),
    await previewsFor(credentials.map(credential => ({ credential, profile: profileById.get(String(credential.profile)) }))));

  res.json({
    success: true,
    data,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    mode: getRegistryMode()
  });
}));

router.get('/profiles/:profileNumber', searchLimit, asyncHandler(async (req, res) => {
  const profile = await AlumniProfile.findOne({ profileNumber: String(req.params.profileNumber).toUpperCase(), 'visibility.listed': { $ne: false }, enrolled: { $ne: true } }).lean();
  const credentials = profile ? await Credential.find({ profile: profile._id, status: 'verified' }).sort({ completedOn: -1 }).lean() : [];
  if (!profile || credentials.length === 0) return fail(res, 404, 'This alumni profile is not available.');
  const data = publicProfile(profile, credentials, { withContact: true });
  attachPreviews(data.qualifications, await previewsFor(credentials.map(credential => ({ credential, profile }))));
  res.json({ success: true, data, mode: getRegistryMode() });
}));

// A certificate is looked up by the admission number printed on it, or by its credential ID
// (used in QR codes and older links). Each admission is one course, so one certificate.
const findCertificate = async (reference, filter = {}) => {
  const value = String(reference || '').trim();
  if (!value) return null;
  return await Credential.findOne({ ...filter, credentialId: value.toUpperCase() }).lean()
    || await Credential.findOne({ ...filter, admissionNumber: new RegExp(`^${escapeRegex(value)}$`, 'i') }).sort({ status: -1, updatedAt: -1 }).lean();
};
const NOT_FOUND = 'No Arobisca certificate matches this admission number. Check it and try again.';

router.get('/verify/:credentialId', verifyLimit, asyncHandler(async (req, res) => {
  const credential = await findCertificate(req.params.credentialId);
  if (!credential) return fail(res, 404, NOT_FOUND);
  const profile = await AlumniProfile.findById(credential.profile).lean();
  // Current students are not on the public registry until they graduate.
  if (!profile || profile.enrolled) return fail(res, 404, NOT_FOUND);
  // Holder name and qualification are shown even for unlisted alumni: verifying a
  // certificate someone presented is the purpose of the registry.
  res.json({
    success: true,
    data: {
      credential: { ...publicCredential(credential), admissionNumber: credential.admissionNumber, preview: (await previewsFor([{ credential, profile }])).get(credential.credentialId) },
      holder: {
        firstName: profile.firstName,
        lastName: profile.lastName,
        profileNumber: profile.visibility?.listed === false || profile.enrolled ? null : profile.profileNumber
      },
      revokedReason: credential.status === 'revoked' ? credential.revokedReason : undefined
    },
    mode: getRegistryMode()
  });
}));

// A design's background image, for drawing certificate previews. The URL carries the
// image's hash, so it can be cached for good.
router.get('/certificate-designs/:id/background', searchLimit, asyncHandler(async (req, res) => {
  const design = isObjectId(req.params.id) ? await CertificateTemplate.findOne({ _id: req.params.id, active: true }).lean() : null;
  if (!design) return fail(res, 404, 'Certificate design not found.');
  try {
    const data = await certificates.readBackground(design);
    res.set({ 'Content-Type': design.background.mimeType, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
    return res.send(data);
  } catch (error) {
    if (error.code === 'ENOENT') return fail(res, 404, 'The certificate design file is missing.');
    throw error;
  }
}));

// Certificate files go only to their holder: alumni through /account below, students
// through their dashboard. The public sees the certificate drawn from its preview data.
router.get('/verify/:credentialId/certificate', verifyLimit, (req, res) => fail(res, 403,
  'Certificates can only be downloaded by their holder. Sign in to the alumni portal to download yours.'));

// =====================================================================
// ALUMNI ACCOUNT: claim with a one-time code, sign in, edit own details
// =====================================================================

const claimStartLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 6, keyPrefix: 'registry-claim-start' });
const signInLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 15, keyPrefix: 'registry-sign-in' });

router.post('/account/claim/start', claimStartLimit, asyncHandler(async (req, res) => {
  const profile = await findByIdentifier(req.body.identifier);
  const generic = isDemo() || emailConfigured()
    ? 'If your details match an Arobisca alumni record, an access code has been sent to the email address Arobisca has on file.'
    : 'If your details match an Arobisca alumni record, please contact Arobisca to receive your access code.';
  const response = { success: true, message: generic };

  if (profile) {
    const code = newClaimCode();
    profile.claim = { codeHash: hashCode(code), expiresAt: new Date(Date.now() + 15 * 60 * 1000), attempts: 0, issuedBy: 'self' };
    await profile.save();
    if (isDemo()) {
      // Demo mode: fictional alumni have no real inbox, so the code is shown on screen.
      response.demoCode = code;
    } else if (emailConfigured() && profile.email) {
      try { await sendClaimCodeEmail(profile, code); } catch (error) { console.error('[registry] claim email failed:', error.message); }
    }
  }
  res.json(response);
}));

router.post('/account/claim/complete', signInLimit, asyncHandler(async (req, res) => {
  const { code, password } = req.body;
  if (typeof password !== 'string' || password.length < 8) return fail(res, 400, 'Choose a password of at least 8 characters.');
  const profile = await findByIdentifier(req.body.identifier);
  const claim = profile?.claim;
  if (!profile || !claim?.codeHash || !claim.expiresAt || claim.expiresAt < new Date()) {
    return fail(res, 400, 'This code is invalid or has expired. Request a new code.');
  }
  if (claim.attempts >= 5) return fail(res, 400, 'Too many wrong codes. Request a new code.');
  if (hashCode(String(code || '').trim()) !== claim.codeHash) {
    profile.claim.attempts += 1;
    await profile.save();
    return fail(res, 400, 'That code is not correct.');
  }
  profile.account = { passwordHash: await bcrypt.hash(password, 10), claimedAt: profile.account?.claimedAt || new Date(), lastLoginAt: new Date() };
  profile.claim = undefined;
  await profile.save();
  res.json({ success: true, message: 'Your alumni account is ready.', token: signAlumniToken(profile), data: { firstName: profile.firstName, lastName: profile.lastName } });
}));

router.post('/account/login', signInLimit, asyncHandler(async (req, res) => {
  const profile = await findByIdentifier(req.body.identifier);
  const valid = profile?.account?.passwordHash && typeof req.body.password === 'string'
    && await bcrypt.compare(req.body.password, profile.account.passwordHash);
  if (!valid) return fail(res, 401, 'Those details do not match an activated alumni account. First time here? Activate your account.');
  profile.account.lastLoginAt = new Date();
  await profile.save();
  res.json({ success: true, token: signAlumniToken(profile), data: { firstName: profile.firstName, lastName: profile.lastName } });
}));

router.get('/account/me', requireAlumni, asyncHandler(async (req, res) => {
  const profile = isObjectId(req.user.id) ? await AlumniProfile.findById(req.user.id) : null;
  if (!profile) return fail(res, 404, 'Alumni profile not found.');
  const credentials = await Credential.find({ profile: profile._id, status: { $ne: 'revoked' } }).sort({ completedOn: -1 }).lean();
  res.json({ success: true, data: ownProfile(profile, credentials), mode: getRegistryMode() });
}));

// The signed-in alumnus's own certificate (drawn from the design covering the qualification).
router.get('/account/credentials/:credentialId/certificate', requireAlumni, asyncHandler(async (req, res) => {
  const credential = isObjectId(req.user.id) && await Credential.findOne({
    credentialId: String(req.params.credentialId).trim().toUpperCase(), profile: req.user.id, status: 'verified'
  }).lean();
  if (!credential) return fail(res, 404, 'No verified certificate of yours matches this ID.');
  return sendGeneratedCertificate(res, credential, { disposition: req.query.download ? 'attachment' : 'inline' });
}));

router.put('/account/me', requireAlumni, asyncHandler(async (req, res) => {
  const profile = isObjectId(req.user.id) ? await AlumniProfile.findById(req.user.id) : null;
  if (!profile) return fail(res, 404, 'Alumni profile not found.');
  if (req.body.email !== undefined) {
    const error = await setEmail(profile, req.body.email);
    if (error) return fail(res, 400, error);
  }
  // Names and qualifications stay under Arobisca's control; only these fields are accepted here.
  applyContactAndCareer(profile, req.body);
  await profile.save();
  const credentials = await Credential.find({ profile: profile._id, status: { $ne: 'revoked' } }).sort({ completedOn: -1 }).lean();
  res.json({ success: true, message: 'Your profile has been updated.', data: ownProfile(profile, credentials) });
}));

router.put('/account/password', requireAlumni, asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const profile = isObjectId(req.user.id) ? await AlumniProfile.findById(req.user.id) : null;
  if (!profile?.account?.passwordHash) return fail(res, 404, 'Alumni profile not found.');
  if (typeof newPassword !== 'string' || newPassword.length < 8) return fail(res, 400, 'Choose a password of at least 8 characters.');
  if (!(await bcrypt.compare(String(currentPassword || ''), profile.account.passwordHash))) return fail(res, 400, 'Your current password is not correct.');
  profile.account.passwordHash = await bcrypt.hash(newPassword, 10);
  await profile.save();
  res.json({ success: true, message: 'Password changed.' });
}));

// =====================================================================
// ADMIN: Arobisca manages profiles, qualifications, verification and files
// =====================================================================

const adminProfile = (profile) => {
  const plain = profile.toObject ? profile.toObject() : { ...profile };
  const hasClaimCode = Boolean(plain.claim?.codeHash && plain.claim.expiresAt > new Date());
  delete plain.claim;
  return { ...plain, account: { claimedAt: plain.account?.claimedAt, lastLoginAt: plain.account?.lastLoginAt }, hasClaimCode };
};

router.get('/admin/overview', requireAdmin, asyncHandler(async (req, res) => {
  // Picks up any graduation whose registry step failed (no-op if run recently).
  await syncGraduates().catch(error => console.error(`Alumni registry catch-up failed: ${error.message}`));
  await issueForAllStudents().catch(error => console.error(`Student certificate catch-up failed: ${error.message}`));
  const alumniOnly = { enrolled: { $ne: true } };
  const [profiles, listed, claimed, statusCounts, certificatesAvailable, studentsCertified] = await Promise.all([
    AlumniProfile.countDocuments(alumniOnly),
    // Same rule as the public search: listed, with at least one verified qualification.
    Credential.distinct('profile', { status: 'verified' })
      .then(ids => AlumniProfile.countDocuments({ ...alumniOnly, _id: { $in: ids }, 'visibility.listed': { $ne: false } })),
    AlumniProfile.countDocuments({ ...alumniOnly, 'account.claimedAt': { $exists: true } }),
    Credential.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    CertificateTemplate.find({ active: true }).select('qualifications isDefault').lean().then(templates => {
      if (!templates.length) return 0;
      const filter = { status: 'verified' };
      if (!templates.some(template => template.isDefault)) filter.qualification = { $in: templates.flatMap(template => template.qualifications || []) };
      return Credential.countDocuments(filter);
    }),
    AlumniProfile.countDocuments({ enrolled: true })
  ]);
  const credentials = Object.fromEntries(['pending', 'verified', 'revoked'].map(status => [status, statusCounts.find(row => row._id === status)?.count || 0]));
  res.json({
    success: true,
    data: {
      mode: getRegistryMode(),
      emailConfigured: emailConfigured(),
      siteUrl: publicSiteUrl(),
      demoPassword: isDemo() ? DEMO_PASSWORD : undefined,
      alumniRecords: await Alumni.countDocuments(),
      profiles, listed, claimed, certificates: certificatesAvailable, studentsCertified, credentials
    }
  });
}));

router.get('/admin/qualifications', requireAdmin, asyncHandler(async (req, res) => {
  const [courses, used] = await Promise.all([Course.distinct('name'), Credential.distinct('qualification')]);
  // Drop the delivery-mode suffix so "(Online)" and "(On-site)" share one qualification name.
  const names = new Set([...courses.map(name => String(name).replace(/\s*\((online|on-site)\)\s*$/i, '')), ...used].filter(Boolean));
  res.json({ success: true, data: [...names].sort() });
}));

router.get('/admin/profiles', requireAdmin, asyncHandler(async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
  // Current students who already hold a certificate are listed only when asked for.
  const filter = { enrolled: req.query.filter === 'students' ? true : { $ne: true } };
  const q = clean(req.query.q, 80);
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    const credentialMatches = await Credential.distinct('profile', { $or: [{ credentialId: pattern }, { qualification: pattern }] });
    filter.$or = [{ firstName: pattern }, { lastName: pattern }, { email: pattern }, { phoneNumber: pattern },
      { admissionNumbers: pattern }, { profileNumber: pattern }, { 'employment.employer': pattern }, { _id: { $in: credentialMatches } }];
  }
  if (req.query.filter === 'pending') filter._id = { $in: await Credential.distinct('profile', { status: 'pending' }) };
  if (req.query.filter === 'unclaimed') filter['account.claimedAt'] = { $exists: false };
  if (req.query.filter === 'hidden') filter['visibility.listed'] = false;

  const [total, profiles] = await Promise.all([
    AlumniProfile.countDocuments(filter),
    AlumniProfile.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit)
  ]);
  const counts = await Credential.aggregate([
    { $match: { profile: { $in: profiles.map(profile => profile._id) } } },
    { $group: { _id: { profile: '$profile', status: '$status' }, count: { $sum: 1 } } }
  ]);
  const statusFor = (id) => Object.fromEntries(counts.filter(row => String(row._id.profile) === String(id)).map(row => [row._id.status, row.count]));
  res.json({
    success: true,
    data: profiles.map(profile => ({ ...adminProfile(profile), credentialCounts: statusFor(profile._id) })),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) }
  });
}));

router.get('/admin/profiles/:id', requireAdmin, asyncHandler(async (req, res) => {
  const profile = isObjectId(req.params.id) ? await AlumniProfile.findById(req.params.id) : null;
  if (!profile) return fail(res, 404, 'Alumni profile not found.');
  const [credentials, schoolRecords] = await Promise.all([
    Credential.find({ profile: profile._id }).sort({ completedOn: -1 }).lean(),
    // The school's own graduation records for this person (fees, exam scores, tutor).
    profile.sourceAlumniIds?.length
      ? Alumni.find({ _id: { $in: profile.sourceAlumniIds } })
        .select('admissionNumber courseName academicYear admissionDate graduationDate courseFee upfrontFee exams tutorName recordOrigin importSource')
        .sort({ graduationDate: -1 }).lean()
      : []
  ]);
  res.json({ success: true, data: { ...adminProfile(profile), credentials, schoolRecords } });
}));

router.post('/admin/profiles', requireAdmin, asyncHandler(async (req, res) => {
  const firstName = clean(req.body.firstName, 60);
  const lastName = clean(req.body.lastName, 60);
  if (!firstName || !lastName) return fail(res, 400, 'First and last name are required.');
  const profile = new AlumniProfile({
    profileNumber: await newProfileNumber(AlumniProfile),
    firstName, lastName,
    gender: clean(req.body.gender, 20),
    nationalId: clean(req.body.nationalId, 30),
    admissionNumbers: clean(req.body.admissionNumber, 60) ? [clean(req.body.admissionNumber, 60)] : [],
    isDemo: isDemo()
  });
  if (req.body.email) {
    const error = await setEmail(profile, req.body.email);
    if (error) return fail(res, 400, error);
  }
  applyContactAndCareer(profile, req.body);
  await profile.save();
  res.status(201).json({ success: true, message: 'Alumni profile created.', data: adminProfile(profile) });
}));

router.put('/admin/profiles/:id', requireAdmin, asyncHandler(async (req, res) => {
  const profile = isObjectId(req.params.id) ? await AlumniProfile.findById(req.params.id) : null;
  if (!profile) return fail(res, 404, 'Alumni profile not found.');
  for (const field of ['firstName', 'lastName']) {
    if (req.body[field] !== undefined) {
      const value = clean(req.body[field], 60);
      if (!value) return fail(res, 400, 'First and last name are required.');
      profile[field] = value;
    }
  }
  if (req.body.gender !== undefined) profile.gender = clean(req.body.gender, 20);
  if (req.body.nationalId !== undefined) profile.nationalId = clean(req.body.nationalId, 30);
  if (Array.isArray(req.body.admissionNumbers)) profile.admissionNumbers = req.body.admissionNumbers.map(value => clean(value, 60)).filter(Boolean);
  if (req.body.email !== undefined) {
    const error = await setEmail(profile, req.body.email);
    if (error) return fail(res, 400, error);
  }
  applyContactAndCareer(profile, req.body);
  await profile.save();
  res.json({ success: true, message: 'Alumni profile updated.', data: adminProfile(profile) });
}));

router.delete('/admin/profiles/:id', requireAdmin, asyncHandler(async (req, res) => {
  const profile = isObjectId(req.params.id) ? await AlumniProfile.findById(req.params.id) : null;
  if (!profile) return fail(res, 404, 'Alumni profile not found.');
  await Credential.deleteMany({ profile: profile._id });
  await profile.deleteOne();
  res.json({ success: true, message: 'Alumni profile and its credentials were deleted.' });
}));

router.post('/admin/profiles/:id/claim-code', requireAdmin, asyncHandler(async (req, res) => {
  const profile = isObjectId(req.params.id) ? await AlumniProfile.findById(req.params.id) : null;
  if (!profile) return fail(res, 404, 'Alumni profile not found.');
  const code = newClaimCode();
  profile.claim = { codeHash: hashCode(code), expiresAt: new Date(Date.now() + 7 * 86400000), attempts: 0, issuedBy: await adminName(req) };
  await profile.save();
  const identifier = profile.admissionNumbers[0] || profile.email;
  res.json({
    success: true,
    message: 'Share this code with the alumnus. It works once and expires in 7 days.',
    data: { code, identifier, expiresAt: profile.claim.expiresAt, activateUrl: `${publicSiteUrl()}/alumni/portal/login?activate=1` }
  });
}));

router.post('/admin/profiles/:id/credentials', requireAdmin, asyncHandler(async (req, res) => {
  const profile = isObjectId(req.params.id) ? await AlumniProfile.findById(req.params.id) : null;
  if (!profile) return fail(res, 404, 'Alumni profile not found.');
  const input = readCredentialInput(req.body);
  if (!input.qualification) return fail(res, 400, 'Qualification is required.');
  const year = (input.completedOn || input.awardedOn || new Date()).getFullYear();
  const credential = await Credential.create({ ...input, credentialId: await newCredentialId(Credential, year), profile: profile._id, isDemo: isDemo() });
  if (input.admissionNumber && !profile.admissionNumbers.includes(input.admissionNumber)) {
    profile.admissionNumbers.push(input.admissionNumber);
    await profile.save();
  }
  res.status(201).json({ success: true, message: 'Qualification added. Verify it to publish it.', data: credential });
}));

router.put('/admin/credentials/:id', requireAdmin, asyncHandler(async (req, res) => {
  const credential = isObjectId(req.params.id) ? await Credential.findById(req.params.id) : null;
  if (!credential) return fail(res, 404, 'Credential not found.');
  const input = readCredentialInput(req.body);
  for (const [key, value] of Object.entries(input)) {
    if (req.body[key] !== undefined || (key === 'courseName' && req.body.qualification !== undefined)) credential[key] = value;
  }
  if (!credential.qualification) return fail(res, 400, 'Qualification is required.');
  await credential.save();
  res.json({ success: true, message: 'Qualification updated.', data: credential });
}));

router.delete('/admin/credentials/:id', requireAdmin, asyncHandler(async (req, res) => {
  const credential = isObjectId(req.params.id) ? await Credential.findById(req.params.id) : null;
  if (!credential) return fail(res, 404, 'Credential not found.');
  await credential.deleteOne();
  res.json({ success: true, message: 'Qualification deleted.' });
}));

const verifyCredential = async (credential, verifiedBy) => {
  credential.status = 'verified';
  credential.verifiedAt = new Date();
  credential.verifiedBy = verifiedBy;
  credential.awardedOn = credential.awardedOn || credential.completedOn || new Date();
  credential.revokedAt = undefined;
  credential.revokedReason = undefined;
  await credential.save();
};

router.post('/admin/credentials/bulk-verify', requireAdmin, asyncHandler(async (req, res) => {
  // allPending verifies every qualification awaiting verification (used after an import).
  const ids = req.body.allPending === true
    ? await Credential.distinct('_id', { status: 'pending' })
    : (Array.isArray(req.body.ids) ? req.body.ids : []).filter(isObjectId).slice(0, 500);
  const verifiedBy = await adminName(req);
  const credentials = await Credential.find({ _id: { $in: ids }, status: 'pending' });
  for (const credential of credentials) await verifyCredential(credential, verifiedBy);
  res.json({ success: true, message: `${credentials.length} qualification(s) verified.`, data: { verified: credentials.length } });
}));

router.post('/admin/credentials/:id/verify', requireAdmin, asyncHandler(async (req, res) => {
  const credential = isObjectId(req.params.id) ? await Credential.findById(req.params.id) : null;
  if (!credential) return fail(res, 404, 'Credential not found.');
  await verifyCredential(credential, await adminName(req));
  res.json({ success: true, message: 'Qualification verified and published.', data: credential });
}));

router.post('/admin/credentials/:id/revoke', requireAdmin, asyncHandler(async (req, res) => {
  const credential = isObjectId(req.params.id) ? await Credential.findById(req.params.id) : null;
  if (!credential) return fail(res, 404, 'Credential not found.');
  const reason = clean(req.body.reason, 300);
  if (!reason) return fail(res, 400, 'Give a reason for revoking. Employers will see it on the verify page.');
  credential.status = 'revoked';
  credential.revokedAt = new Date();
  credential.revokedReason = reason;
  await credential.save();
  res.json({ success: true, message: 'Qualification revoked.', data: credential });
}));

router.get('/admin/credentials/:id/certificate/generated', requireAdmin, asyncHandler(async (req, res) => {
  const credential = isObjectId(req.params.id) ? await Credential.findById(req.params.id).lean() : null;
  if (!credential) return fail(res, 404, 'Credential not found.');
  return sendGeneratedCertificate(res, credential);
}));

// =====================================================================
// CERTIFICATE TEMPLATES: one design per group of qualifications, drawn on demand
// =====================================================================

const templateSummary = (template) => {
  const plain = template.toObject ? template.toObject() : template;
  return { ...plain, background: { ...plain.background, storedName: undefined } };
};

const readTemplateSettings = (body) => {
  const settings = certificates.readLayout(body);
  if (body.name !== undefined) settings.name = clean(body.name, 120) || 'Certificate template';
  if (Array.isArray(body.qualifications)) settings.qualifications = [...new Set(body.qualifications.map(name => clean(name, 160)).filter(Boolean))].slice(0, 100);
  if (body.isDefault !== undefined) settings.isDefault = body.isDefault === true;
  if (body.active !== undefined) settings.active = body.active !== false;
  return settings;
};

const parseJsonField = (value) => {
  if (typeof value !== 'string') return value || {};
  try { return JSON.parse(value); } catch { return {}; }
};

const readUploadedBackground = (file) => certificates.saveBackground(file.buffer, file.mimetype, clean(file.originalname, 160))
  .catch(() => null);

// A qualification belongs to one template, and only one template is the fallback.
const claimQualifications = async (template) => {
  if (template.qualifications?.length) {
    await CertificateTemplate.updateMany({ _id: { $ne: template._id } }, { $pull: { qualifications: { $in: template.qualifications } } });
  }
  if (template.isDefault) await CertificateTemplate.updateMany({ _id: { $ne: template._id } }, { isDefault: false });
  await certificates.refreshCoverage(CertificateTemplate, { force: true });
};

router.get('/admin/certificate-templates', requireAdmin, asyncHandler(async (req, res) => {
  const templates = await CertificateTemplate.find().sort({ createdAt: 1 }).lean();
  res.json({
    success: true,
    data: templates.map(templateSummary),
    placeholders: Object.entries(certificates.PLACEHOLDERS).map(([key, { label, sample }]) => ({ key, label, sample })),
    fonts: Object.entries(certificates.FONTS).map(([key, { label }]) => ({ key, label }))
  });
}));

// Either a design image (multipart "background") or { sample: true } to start from
// the bundled Arobisca sample design.
router.post('/admin/certificate-templates', requireAdmin, templateUpload.single('background'), asyncHandler(async (req, res) => {
  const updatedBy = await adminName(req);
  let template;
  if (req.file) {
    const background = await readUploadedBackground(req.file);
    if (!background) return fail(res, 400, 'That image could not be read. Upload a PNG or JPG of the certificate design.');
    template = await CertificateTemplate.create({
      name: clean(req.file.originalname, 120)?.replace(/\.(png|jpe?g)$/i, '') || 'Certificate template',
      ...certificates.STARTER_LAYOUT,
      ...readTemplateSettings(parseJsonField(req.body?.settings)),
      background,
      updatedBy
    });
  } else if (req.body?.sample === true || req.body?.sample === 'true') {
    template = await certificates.createSampleTemplate(CertificateTemplate, { updatedBy });
  } else {
    return fail(res, 400, 'Upload the certificate design as a PNG or JPG image (up to 10 MB).');
  }
  await claimQualifications(template);
  res.status(201).json({ success: true, message: 'Certificate template created.', data: templateSummary(template) });
}));

router.put('/admin/certificate-templates/:id', requireAdmin, asyncHandler(async (req, res) => {
  const template = isObjectId(req.params.id) ? await CertificateTemplate.findById(req.params.id) : null;
  if (!template) return fail(res, 404, 'Certificate template not found.');
  template.set({ ...readTemplateSettings(req.body || {}), updatedBy: await adminName(req) });
  await template.save();
  await claimQualifications(template);
  res.json({ success: true, message: 'Certificate template saved.', data: templateSummary(template) });
}));

router.post('/admin/certificate-templates/:id/background', requireAdmin, templateUpload.single('background'), asyncHandler(async (req, res) => {
  const template = isObjectId(req.params.id) ? await CertificateTemplate.findById(req.params.id) : null;
  if (!template) return fail(res, 404, 'Certificate template not found.');
  if (!req.file) return fail(res, 400, 'Upload the certificate design as a PNG or JPG image (up to 10 MB).');
  const background = await readUploadedBackground(req.file);
  if (!background) return fail(res, 400, 'That image could not be read. Upload a PNG or JPG of the certificate design.');
  const previous = template.background?.storedName;
  template.background = background;
  template.updatedBy = await adminName(req);
  await template.save();
  await certificates.removeBackground(previous);
  res.json({ success: true, message: 'Certificate design replaced.', data: templateSummary(template) });
}));

router.delete('/admin/certificate-templates/:id', requireAdmin, asyncHandler(async (req, res) => {
  const template = isObjectId(req.params.id) ? await CertificateTemplate.findByIdAndDelete(req.params.id) : null;
  if (!template) return fail(res, 404, 'Certificate template not found.');
  await certificates.removeBackground(template.background?.storedName);
  await certificates.refreshCoverage(CertificateTemplate, { force: true });
  res.json({ success: true, message: 'Certificate template deleted.' });
}));

router.get('/admin/certificate-templates/:id/background', requireAdmin, asyncHandler(async (req, res) => {
  const template = isObjectId(req.params.id) ? await CertificateTemplate.findById(req.params.id).lean() : null;
  if (!template) return fail(res, 404, 'Certificate template not found.');
  try {
    const data = await certificates.readBackground(template);
    res.set({ 'Content-Type': template.background.mimeType, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
    return res.send(data);
  } catch (error) {
    if (error.code === 'ENOENT') return fail(res, 404, 'The certificate design file is missing.');
    throw error;
  }
}));

// Renders the layout being edited (unsaved) with sample details, or with a real
// credential's details when credentialId is given.
router.post('/admin/certificate-templates/:id/preview', requireAdmin, asyncHandler(async (req, res) => {
  const template = isObjectId(req.params.id) ? await CertificateTemplate.findById(req.params.id).lean() : null;
  if (!template) return fail(res, 404, 'Certificate template not found.');
  const layout = { ...template, ...certificates.readLayout(req.body || {}) };
  const credentialId = clean(req.body?.credentialId, 40)?.toUpperCase();
  if (credentialId) {
    const credential = await Credential.findOne({ credentialId }).lean();
    if (!credential) return fail(res, 404, 'No credential matches that ID.');
    return sendGeneratedCertificate(res, credential, { template: layout });
  }
  let background;
  try {
    background = await certificates.readBackground(template);
  } catch (error) {
    if (error.code === 'ENOENT') return fail(res, 404, 'The certificate design file is missing.');
    throw error;
  }
  const pdf = await certificates.renderCertificate({
    template, layout, background, values: certificates.sampleValues(), watermark: 'SAMPLE', title: 'Certificate preview'
  });
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="certificate-preview.pdf"', 'Cache-Control': 'no-store' });
  return res.send(Buffer.from(pdf));
}));

router.post('/admin/demo/reset', requireAdmin, asyncHandler(async (req, res) => {
  if (!isDemo()) return fail(res, 400, 'Demo data can only be reset in demo mode.');
  const summary = await seedDemoRegistry({ AlumniProfile, Credential });
  // Give the demo a certificate design to show if it has none.
  if (!(await CertificateTemplate.exists({}))) {
    await certificates.createSampleTemplate(CertificateTemplate, { updatedBy: 'Demo setup', isDefault: true });
  }
  res.json({ success: true, message: `Demo registry reset with ${summary.profiles} alumni and ${summary.credentials} qualifications.`, data: summary });
}));

router.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    return fail(res, 400, error.code === 'LIMIT_FILE_SIZE' ? 'Certificate designs must be 10 MB or smaller.' : error.message);
  }
  return next(error);
});

module.exports = router;

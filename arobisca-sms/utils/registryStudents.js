const { getRegistryMode } = require('../config/db');
const { newCredentialId, newProfileNumber, qualificationName, realValue } = require('./registry');

// A student earns their certificate as soon as every exam has a passing result
// (at least half its weight; a score of 0 counts as not yet entered, as on the
// graduation screen). The credential is verified straight away, so the student can
// download it and its QR code verifies, but their profile stays out of the public
// directory (enrolled) until they graduate. Live mode only, like graduation sync.
const RESULTS_AMENDED = 'Exam results were amended below the pass mark.';

const studentPassed = (student) => Array.isArray(student.exams) && student.exams.length > 0
  && student.exams.every(exam => exam.weight > 0 && exam.score > 0 && exam.score >= exam.weight / 2);

const findOrCreateProfile = async (AlumniProfile, student) => {
  const email = realValue(student.email)?.toLowerCase();
  let profile = await AlumniProfile.findOne({ $or: [
    { admissionNumbers: student.admissionNumber },
    ...(email ? [{ email }] : [])
  ] });
  if (!profile) {
    profile = new AlumniProfile({
      profileNumber: await newProfileNumber(AlumniProfile),
      firstName: String(student.firstName).trim(),
      lastName: String(student.lastName).trim(),
      gender: realValue(student.gender) || undefined,
      nationalId: realValue(student.nationalId) || undefined,
      email: email || undefined,
      phoneNumber: realValue(student.phoneNumber) || undefined,
      location: { country: 'Kenya' },
      enrolled: true
    });
  }
  if (!profile.admissionNumbers.includes(student.admissionNumber)) profile.admissionNumbers.push(student.admissionNumber);
  if (student.profileImage && profile.photo?.url !== student.profileImage) profile.photo = { url: student.profileImage, publicId: student.profilePicPublicId };
  await profile.save();
  return profile;
};

// Issues, updates or withdraws the student's certificate to match their current results.
// Safe to call repeatedly; returns the credential (or null when there is none).
const issueStudentCertificate = async (student) => {
  if (getRegistryMode() !== 'live' || !student?._id) return null;
  // Required lazily: the models bind to the registry connection when first loaded.
  const AlumniProfile = require('../models/alumniProfile');
  const Credential = require('../models/credential');

  const credential = await Credential.findOne({ sourceStudentId: student._id });
  if (!studentPassed(student)) {
    if (credential?.status === 'verified') {
      credential.set({ status: 'revoked', revokedAt: new Date(), revokedReason: RESULTS_AMENDED });
      await credential.save();
    }
    return credential;
  }

  const details = {
    qualification: qualificationName(student.courseName),
    courseName: student.courseName,
    admissionNumber: student.admissionNumber,
    exams: student.exams.map(exam => ({ name: exam.name, result: 'Pass' }))
  };
  if (credential) {
    // Keep the profile photo current (students can change theirs before graduating).
    if (student.profileImage) {
      await AlumniProfile.updateOne({ _id: credential.profile, 'photo.url': { $ne: student.profileImage } },
        { $set: { photo: { url: student.profileImage, publicId: student.profilePicPublicId } } });
    }
    credential.set(details);
    // Withdrawn only because results dipped below the pass mark: reinstate it.
    if (credential.status === 'revoked' && credential.revokedReason === RESULTS_AMENDED) {
      credential.set({ status: 'verified', revokedAt: undefined, revokedReason: undefined });
    }
    await credential.save();
    return credential;
  }

  const profile = await findOrCreateProfile(AlumniProfile, student);
  const now = new Date();
  try {
    return await Credential.create({
      ...details,
      credentialId: await newCredentialId(Credential),
      profile: profile._id,
      sourceStudentId: student._id,
      completedOn: now,
      awardedOn: now,
      status: 'verified',
      verifiedAt: now,
      verifiedBy: 'Exam results'
    });
  } catch (error) {
    // Two saves for the same student raced; the other one issued it.
    if (error.code === 11000) return Credential.findOne({ sourceStudentId: student._id });
    throw error;
  }
};

// Catch-up for students whose results were entered before this existed, or whose
// issue step failed. At most every few minutes; triggered from the admin Alumni page.
const CATCH_UP_INTERVAL = 5 * 60 * 1000;
let lastSweep = 0;
let sweeping = null;
const issueForAllStudents = () => {
  if (getRegistryMode() !== 'live') return Promise.resolve(null);
  if (sweeping) return sweeping;
  if (Date.now() - lastSweep < CATCH_UP_INTERVAL) return Promise.resolve(null);
  sweeping = (async () => {
    const Student = require('../models/student');
    const students = await Student.find().select('firstName lastName gender nationalId email phoneNumber admissionNumber courseName exams profileImage profilePicPublicId');
    for (const student of students) await issueStudentCertificate(student);
    lastSweep = Date.now();
  })().finally(() => { sweeping = null; });
  return sweeping;
};

module.exports = { issueForAllStudents, issueStudentCertificate, studentPassed };

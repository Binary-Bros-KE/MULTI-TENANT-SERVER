const { getRegistryMode } = require('../config/db');
const { syncFromAlumni } = require('./registry');

// Graduating a student is Arobisca's sign-off, so graduates go straight into the public
// registry as verified. Runs right after each graduation and, as a catch-up for any
// graduation whose registry step failed, at most every few minutes when admins open
// the alumni screen. Live mode only: demo mode must never see real records.
const CATCH_UP_INTERVAL = 5 * 60 * 1000;
let lastRun = 0;
let running = null;

const syncGraduates = ({ force = false } = {}) => {
  if (getRegistryMode() !== 'live') return Promise.resolve(null);
  if (running) return running;
  if (!force && Date.now() - lastRun < CATCH_UP_INTERVAL) return Promise.resolve(null);
  running = (async () => {
    // Required lazily: the models bind to the registry connection when first loaded.
    const Alumni = require('../models/alumni');
    const AlumniProfile = require('../models/alumniProfile');
    const Credential = require('../models/credential');
    const summary = await syncFromAlumni({ Alumni, AlumniProfile, Credential, verifiedBy: 'Graduation' });
    lastRun = Date.now();
    return summary;
  })().finally(() => { running = null; });
  return running;
};

module.exports = { syncGraduates };

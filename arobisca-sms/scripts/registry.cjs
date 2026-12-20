// Usage: node scripts/registry.cjs seed-demo | sync-live [--dry-run]
//   seed-demo  Replace the demo registry with fictional alumni (demo mode only).
//   sync-live  Publish graduates from the alumni records in the registry (live mode only;
//              normally automatic on graduation).
//              --dry-run reports what would be imported without writing anything.
// Settings live in the multi-tenant server's root .env.
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env'), quiet: true });
const { connectArobiscaSmsDB, getArobiscaSmsDB, getRegistryMode } = require('../config/db');

async function main() {
  const command = process.argv[2];
  if (!['seed-demo', 'sync-live'].includes(command)) throw new Error('Usage: node scripts/registry.cjs seed-demo | sync-live');
  const mode = getRegistryMode();
  if (command === 'seed-demo' && mode !== 'demo') throw new Error('seed-demo only runs with AROBISCA_SMS_REGISTRY_MODE=demo.');
  if (command === 'sync-live' && mode !== 'live') throw new Error('sync-live only runs with AROBISCA_SMS_REGISTRY_MODE=live.');

  await connectArobiscaSmsDB();
  const AlumniProfile = require('../models/alumniProfile');
  const Credential = require('../models/credential');
  const dryRun = process.argv.includes('--dry-run');
  if (!dryRun) await Promise.all([AlumniProfile.syncIndexes(), Credential.syncIndexes()]);

  if (command === 'seed-demo') {
    const { seedDemoRegistry } = require('../utils/registryDemoSeed');
    console.log(`Database: ${AlumniProfile.db.name}`);
    console.log(await seedDemoRegistry({ AlumniProfile, Credential }));
    const CertificateTemplate = require('../models/certificateTemplate');
    if (!(await CertificateTemplate.exists({}))) {
      const { createSampleTemplate } = require('../utils/certificates');
      await createSampleTemplate(CertificateTemplate, { updatedBy: 'Demo setup', isDefault: true });
      console.log('Added the sample certificate design as the default template.');
    }
  } else {
    const Alumni = require('../models/alumni');
    const { syncFromAlumni } = require('../utils/registry');
    console.log(`Database: ${AlumniProfile.db.name}${dryRun ? ' (dry run, nothing written)' : ''}`);
    // Graduates are published as verified, the same as a graduation in the app.
    console.log(await syncFromAlumni({ Alumni, AlumniProfile, Credential, dryRun, verifiedBy: 'Graduation' }));
  }
}

main()
  .catch(error => { console.error(error.message); process.exitCode = 1; })
  .finally(async () => { try { await getArobiscaSmsDB().close(); } catch { /* Not connected. */ } });

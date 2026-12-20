const bcrypt = require('bcrypt');
const { newCredentialId, newProfileNumber } = require('./registry');

const DEMO_PASSWORD = 'Demo@2026';

// Fictional people and employers for the demo registry. Qualification names match
// the courses Arobisca actually offers so the demo reflects the real catalogue.
const FIRST_NAMES = ['Amani', 'Wanjiru', 'Otieno', 'Achieng', 'Kiprono', 'Nyambura', 'Mutua', 'Chebet', 'Baraka', 'Zawadi',
  'Kamau', 'Atieno', 'Kipchoge', 'Njeri', 'Omondi', 'Wambui', 'Juma', 'Akinyi', 'Mwangi', 'Jepkosgei',
  'Halima', 'Brian', 'Faith', 'Kevin', 'Mercy', 'Dennis', 'Grace', 'Collins', 'Esther', 'Victor',
  'Sharon', 'Ian', 'Lilian', 'Samuel', 'Naliaka', 'Tobias'];
const LAST_NAMES = ['Mwende', 'Kariuki', 'Odhiambo', 'Wekesa', 'Cheruiyot', 'Mugo', 'Musyoka', 'Langat', 'Ndungu', 'Owino',
  'Njoroge', 'Barasa', 'Rotich', 'Wairimu', 'Ochieng', 'Kimani', 'Hassan', 'Anyango', 'Gitau', 'Kosgei',
  'Abdi', 'Muriuki', 'Nekesa', 'Kiptoo', 'Wangari', 'Okoth', 'Maina', 'Simiyu', 'Kamande', 'Onyango',
  'Chepkemoi', 'Macharia', 'Auma', 'Kirui', 'Wafula', 'Mbugua'];

const PLACES = [
  { town: 'Westlands', county: 'Nairobi' }, { town: 'Karen', county: 'Nairobi' }, { town: 'Kilimani', county: 'Nairobi' },
  { town: 'Nyali', county: 'Mombasa' }, { town: 'Diani', county: 'Kwale' }, { town: 'Watamu', county: 'Kilifi' },
  { town: 'Malindi', county: 'Kilifi' }, { town: 'Naivasha', county: 'Nakuru' }, { town: 'Nakuru', county: 'Nakuru' },
  { town: 'Kisumu', county: 'Kisumu' }, { town: 'Eldoret', county: 'Uasin Gishu' }, { town: 'Nanyuki', county: 'Laikipia' },
  { town: 'Narok', county: 'Narok' }, { town: 'Ruiru', county: 'Kiambu' }, { town: 'Thika', county: 'Kiambu' },
  { town: 'Lamu', county: 'Lamu' }, { town: 'Kajiado', county: 'Kajiado' }, { town: 'Nyeri', county: 'Nyeri' }
];

const JOBS = [
  { employer: 'Savanna Crest Hotel', jobTitle: 'Head Barista' },
  { employer: 'Lantana Coffee House', jobTitle: 'Café Manager' },
  { employer: 'Coral Reef Beach Resort', jobTitle: 'Food & Beverage Supervisor' },
  { employer: 'Acacia Ridge Safari Lodge', jobTitle: 'Beverage Manager' },
  { employer: 'Mlima Coffee Exporters', jobTitle: 'Coffee Quality Analyst' },
  { employer: 'Highlands Roastery', jobTitle: 'Assistant Roaster' },
  { employer: 'Pwani Boutique Hotels', jobTitle: 'Restaurant Manager' },
  { employer: 'Rift Valley Coffee Co.', jobTitle: 'Brand Ambassador' },
  { employer: 'Skyline Rooftop Lounge', jobTitle: 'Head Mixologist' },
  { employer: 'Jacaranda Espresso Bar', jobTitle: 'Barista' },
  { employer: 'Tamu Catering Services', jobTitle: 'Events Beverage Lead' },
  { employer: 'East Africa Cruise Lines', jobTitle: 'Bar Supervisor' },
  { employer: 'Kilele Coffee Merchants', jobTitle: 'Retail Coffee Consultant' },
  { employer: 'Baobab Airport Lounge', jobTitle: 'Lounge Beverage Host' },
  { employer: 'Self-employed', jobTitle: 'Coffee Trainer & Consultant' }
];

// Progression paths, from first course to latest; each alumnus takes a prefix of one.
const PATHS = [
  ['Professional Barista Course', 'Manual Brewing course', 'Professional Roasting Course'],
  ['Professional Barista Course', 'Mixology Course'],
  ['Green Coffee', 'Professional Roasting Course'],
  ['Professional Barista Course', 'SENSORY'],
  ['Mixology Course']
];

const EXAMS = {
  'Professional Barista Course': [['Theory', ['Pass', 'Credit', 'Distinction']], ['Espresso', ['Pass', 'Credit']], ['Filter', ['Pass']]],
  'Manual Brewing course': [['Theory', ['Pass', 'Credit']]],
  'Professional Roasting Course': [['Theory', ['Pass', 'Credit', 'Distinction']]],
  'Green Coffee': [['Theory', ['Pass']]],
  'Mixology Course': [['Theory', ['Pass', 'Credit']]],
  'SENSORY': [['Theory', ['Pass']]]
};
// Arobisca courses have no levels.
const levelOf = () => undefined;

// Deterministic pseudo-random sequence so every reset produces the same demo registry.
const seeded = (seed) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

const seedDemoRegistry = async ({ AlumniProfile, Credential }) => {
  await Credential.deleteMany({ isDemo: true });
  await AlumniProfile.deleteMany({ isDemo: true });

  const random = seeded(20261219);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const now = new Date();
  const demoPasswordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  let credentials = 0;

  for (let index = 0; index < FIRST_NAMES.length; index += 1) {
    const firstName = FIRST_NAMES[index];
    const lastName = LAST_NAMES[index];
    const path = pick(PATHS);
    const courseCount = 1 + Math.floor(random() * path.length);
    const place = pick(PLACES);
    const job = pick(JOBS);
    const admissionNumbers = [];
    // Hide a few profiles or details so the demo shows the privacy controls working.
    const hidden = index % 12 === 11;

    const profile = await AlumniProfile.create({
      profileNumber: await newProfileNumber(AlumniProfile),
      firstName,
      lastName,
      gender: index % 2 ? 'Male' : 'Female',
      email: `${firstName}.${lastName}@example.com`.toLowerCase(),
      phoneNumber: `+2547${String(10000000 + Math.floor(random() * 89999999))}`,
      about: index % 3 === 0 ? `${job.jobTitle} passionate about showcasing Kenyan coffee from farm to cup.` : undefined,
      location: { ...place, country: 'Kenya' },
      employment: { ...job, startedOn: new Date(2022 + Math.floor(random() * 4), Math.floor(random() * 12), 1), updatedAt: now },
      // Every fourth alumnus has opted in to sharing contact details on their profile.
      visibility: { listed: !hidden, showEmployment: index % 9 !== 4, showLocation: index % 10 !== 7, showContact: index % 4 === 0 },
      // Every third demo alumnus has already claimed their account (password: DEMO_PASSWORD).
      account: index % 3 === 0 ? { passwordHash: demoPasswordHash, claimedAt: now } : undefined,
      isDemo: true
    });

    let examDate = new Date(2021 + Math.floor(random() * 2), Math.floor(random() * 12), 5 + Math.floor(random() * 20));
    for (const qualification of path.slice(0, courseCount)) {
      examDate = new Date(examDate.getTime() + (90 + Math.floor(random() * 300)) * 86400000);
      if (examDate > now) examDate = new Date(now.getTime() - (30 + Math.floor(random() * 60)) * 86400000);
      const admissionNumber = `ARB/${examDate.getFullYear()}/${String(100 + index * 3 + admissionNumbers.length).padStart(4, '0')}`;
      admissionNumbers.push(admissionNumber);
      const exams = EXAMS[qualification].map(([name, results], examIndex) => ({
        name,
        date: new Date(examDate.getTime() + examIndex * 86400000),
        result: pick(results)
      }));
      const awardedOn = new Date(examDate.getTime() + 42 * 86400000);
      // The newest qualification of every seventh alumnus is still awaiting verification.
      const isLatest = qualification === path[courseCount - 1];
      const pending = isLatest && index % 7 === 3;
      await Credential.create({
        credentialId: await newCredentialId(Credential, examDate.getFullYear()),
        profile: profile._id,
        qualification,
        courseName: qualification,
        level: levelOf(qualification),
        admissionNumber,
        exams,
        completedOn: examDate,
        awardedOn: pending ? undefined : awardedOn,
        status: pending ? 'pending' : 'verified',
        verifiedAt: pending ? undefined : awardedOn,
        verifiedBy: pending ? undefined : 'Arobisca Registrar (demo)',
        isDemo: true
      });
      credentials += 1;
    }
    profile.admissionNumbers = admissionNumbers;
    await profile.save();
  }
  return { profiles: FIRST_NAMES.length, credentials };
};

module.exports = { DEMO_PASSWORD, seedDemoRegistry };

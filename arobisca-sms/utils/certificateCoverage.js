// Which qualifications have an active certificate template. Kept in memory so the
// synchronous public serialisers can say whether a certificate can be downloaded;
// utils/certificates.js refreshes it (at most every 30 seconds, and after every edit).
let coverage = { hasDefault: false, qualifications: new Set(), loadedAt: 0 };

const setCoverage = ({ hasDefault, qualifications }) => {
  coverage = { hasDefault, qualifications: new Set(qualifications), loadedAt: Date.now() };
};

const coverageAge = () => Date.now() - coverage.loadedAt;

const templateCovers = (qualification) => coverage.hasDefault || coverage.qualifications.has(qualification);

module.exports = { coverageAge, setCoverage, templateCovers };

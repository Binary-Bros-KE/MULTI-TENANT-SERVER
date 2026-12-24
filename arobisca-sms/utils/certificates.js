const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument, StandardFonts, clip, degrees, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const QRCode = require('qrcode');
const { coverageAge, setCoverage } = require('./certificateCoverage');
const { registryUploadDir, verifySiteUrl } = require('./registry');

const ASSETS = path.join(__dirname, '..', 'assets', 'certificates');
const TEMPLATE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png' };

// Placeholders a template line may use, with the sample values shown in previews.
const PLACEHOLDERS = {
  fullName: { label: 'Full name', sample: 'Amani Wanjiru Mwende' },
  firstName: { label: 'First name', sample: 'Amani' },
  lastName: { label: 'Last name', sample: 'Mwende' },
  qualification: { label: 'Qualification', sample: 'Professional Barista Course' },
  level: { label: 'Level', sample: 'Level 2' },
  result: { label: 'Result', sample: 'Pass with Merit' },
  examDate: { label: 'Exam date', sample: '7 March 2026' },
  completedOn: { label: 'Completed on', sample: '7 March 2026' },
  awardedOn: { label: 'Awarded on', sample: '18 April 2026' },
  credentialId: { label: 'Credential ID', sample: 'ARB-2026-SAMPLE' },
  admissionNumber: { label: 'Admission number', sample: 'ARB/2026/0123' },
  nationalId: { label: 'ID number', sample: '30515330' },
  awardedOnNumeric: { label: 'Award date (dd/mm/yyyy)', sample: '18/04/2026' },
  verifyUrl: { label: 'Verify link', sample: 'arobiscatrainingsms.com/verify/ARB-2026-SAMPLE' }
};

const FONTS = {
  'times': { label: 'Serif', standard: StandardFonts.TimesRoman },
  'times-bold': { label: 'Serif bold', standard: StandardFonts.TimesRomanBold },
  'times-italic': { label: 'Serif italic', standard: StandardFonts.TimesRomanItalic },
  'helvetica': { label: 'Sans', standard: StandardFonts.Helvetica },
  'helvetica-bold': { label: 'Sans bold', standard: StandardFonts.HelveticaBold },
  'courier': { label: 'Monospace', standard: StandardFonts.Courier },
  'script': { label: 'Script (Great Vibes)', file: 'GreatVibes-Regular.ttf', wordGap: 0.22 },
  // Free stand-in for Gotham Bold, which Canva-made certificates commonly use.
  'montserrat-bold': { label: 'Montserrat bold (Gotham style)', file: 'Montserrat-Bold.ttf' }
};

// Layout for the bundled sample design (assets/certificates/arobisca-sample-background.jpg).
const SAMPLE_LAYOUT = {
  fields: [
    { text: '{fullName}', x: 0.5, y: 0.47, size: 5.2, maxWidth: 52, font: 'script', color: '#1f2d22', align: 'center' },
    { text: '{qualification}', x: 0.5, y: 0.615, size: 2.5, maxWidth: 70, font: 'times-bold', color: '#166534', align: 'center' },
    { text: 'Awarded on {awardedOn}', x: 0.5, y: 0.675, size: 1.5, maxWidth: 60, font: 'times-italic', color: '#4b5a4e', align: 'center' },
    { text: 'Credential ID: {credentialId}', x: 0.11, y: 0.872, size: 1.05, maxWidth: 30, font: 'helvetica-bold', color: '#1f2d22', align: 'left' },
    { text: 'Verify at {verifyUrl}', x: 0.11, y: 0.897, size: 0.9, maxWidth: 32, font: 'helvetica', color: '#4b5a4e', align: 'left' }
  ],
  qr: { enabled: true, x: 0.8, y: 0.888, size: 5 }
};

// Starting layout for a newly uploaded design; Arobisca then drags fields into place.
const STARTER_LAYOUT = {
  fields: [
    { text: '{fullName}', x: 0.5, y: 0.45, size: 4.5, maxWidth: 60, font: 'script', color: '#222222', align: 'center' },
    { text: '{qualification}', x: 0.5, y: 0.58, size: 2.4, maxWidth: 70, font: 'times-bold', color: '#222222', align: 'center' },
    { text: 'Awarded on {awardedOn}', x: 0.5, y: 0.65, size: 1.5, maxWidth: 60, font: 'times-italic', color: '#444444', align: 'center' },
    { text: 'Credential ID: {credentialId}', x: 0.1, y: 0.9, size: 1.1, maxWidth: 35, font: 'helvetica', color: '#444444', align: 'left' }
  ],
  qr: { enabled: true, x: 0.88, y: 0.84, size: 7 }
};

// ---- Input -------------------------------------------------------------------

const clamp = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

const readLayout = (body = {}) => {
  const layout = {};
  if (Array.isArray(body.fields)) {
    layout.fields = body.fields.slice(0, 20).map(field => ({
      text: typeof field?.text === 'string' ? field.text.slice(0, 200) : '',
      x: clamp(field.x, 0, 1, 0.5),
      y: clamp(field.y, 0, 1, 0.5),
      size: clamp(field.size, 0.4, 15, 2),
      maxWidth: clamp(field.maxWidth, 5, 100, 80),
      font: FONTS[field.font] ? field.font : 'times',
      color: /^#[0-9a-f]{6}$/i.test(field.color) ? field.color : '#222222',
      align: ['left', 'center', 'right'].includes(field.align) ? field.align : 'center'
    })).filter(field => field.text.trim());
  }
  if (body.photo) {
    // Centre point (fractions of the page) and size (% of the page width).
    layout.photo = {
      enabled: body.photo.enabled === true,
      x: clamp(body.photo.x, 0, 1, 0.8),
      y: clamp(body.photo.y, 0, 1, 0.2),
      width: clamp(body.photo.width, 3, 40, 15),
      height: clamp(body.photo.height, 3, 40, 18)
    };
  }
  if (body.qr) {
    layout.qr = {
      enabled: body.qr.enabled !== false,
      x: clamp(body.qr.x, 0, 1, 0.88),
      y: clamp(body.qr.y, 0, 1, 0.84),
      size: clamp(body.qr.size, 2, 30, 7)
    };
  }
  return layout;
};

// ---- Values ------------------------------------------------------------------

const longDate = (value) => value
  ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' })
  : '';

// dd/mm/yyyy, as printed on many Kenyan certificates.
const numericDate = (value) => value
  ? new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Africa/Nairobi' })
  : '';
const nationalIdOf = (profile) => {
  const value = String(profile.nationalId || '').trim();
  return /^[-–—]*$|^n\/?a$/i.test(value) ? '' : value;
};

const fieldValues = (credential, profile) => {
  const exams = (credential.exams || []).filter(exam => exam.date || exam.result);
  const lastExamDate = exams.map(exam => exam.date).filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0];
  const results = [...new Set(exams.map(exam => exam.result).filter(Boolean))];
  const verifyUrl = `${verifySiteUrl()}/verify/${credential.credentialId}`;
  return {
    fullName: [profile.firstName, profile.lastName].filter(Boolean).join(' '),
    firstName: profile.firstName || '',
    lastName: profile.lastName || '',
    qualification: credential.qualification || '',
    level: credential.level || '',
    result: results.join(' / '),
    examDate: longDate(lastExamDate || credential.completedOn),
    completedOn: longDate(credential.completedOn),
    // Imported records have no award date; the exam date is the closest true date.
    awardedOn: longDate(credential.awardedOn || credential.completedOn),
    credentialId: credential.credentialId || '',
    admissionNumber: credential.admissionNumber || '',
    nationalId: nationalIdOf(profile),
    awardedOnNumeric: numericDate(credential.awardedOn || credential.completedOn),
    verifyUrl: verifyUrl.replace(/^https?:\/\//, ''),
    qrUrl: verifyUrl,
    photoUrl: profile.photo?.url || ''
  };
};

const sampleValues = () => ({
  ...Object.fromEntries(Object.entries(PLACEHOLDERS).map(([key, { sample }]) => [key, sample])),
  verifyUrl: `${verifySiteUrl().replace(/^https?:\/\//, '')}/verify/ARB-2026-SAMPLE`,
  photoSample: true,
  qrUrl: `${verifySiteUrl()}/verify/ARB-2026-SAMPLE`
});

// A line whose placeholders are all empty (e.g. "Awarded on {awardedOn}" before the
// award date is set) is left off rather than printed half-filled. "{fullName|upper}"
// prints the value in capitals.
const fillText = (text, values) => {
  let missing = false;
  const filled = text.replace(/\{(\w+)(\|upper)?\}/g, (match, key, upper) => {
    if (!(key in PLACEHOLDERS)) return match;
    if (!values[key]) missing = true;
    const value = values[key] || '';
    return upper ? value.toUpperCase() : value;
  });
  return missing ? '' : filled.trim();
};

// ---- Files -------------------------------------------------------------------

const templateDir = () => path.join(registryUploadDir(), 'templates');
const backgroundPath = (storedName) => path.join(templateDir(), path.basename(storedName));

// Validates the image with the same embedder the renderer uses and reports its size.
const inspectBackground = async (buffer, mimeType) => {
  const doc = await PDFDocument.create();
  const image = mimeType === 'image/png' ? await doc.embedPng(buffer) : await doc.embedJpg(buffer);
  return { width: image.width, height: image.height };
};

const saveBackground = async (buffer, mimeType, originalName) => {
  const { width, height } = await inspectBackground(buffer, mimeType);
  const storedName = `template-${crypto.randomBytes(8).toString('hex')}${TEMPLATE_TYPES[mimeType]}`;
  await fs.mkdir(templateDir(), { recursive: true });
  await fs.writeFile(backgroundPath(storedName), buffer, { mode: 0o640 });
  return {
    originalName, storedName, mimeType, width, height, size: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex')
  };
};

const removeBackground = async (storedName) => {
  if (storedName) await fs.rm(backgroundPath(storedName), { force: true });
};

// Design images are read once and kept (a handful of designs, a few hundred KB each).
const backgroundCache = new Map();
const readBackground = async (template) => {
  const key = template.background.storedName;
  if (!backgroundCache.has(key)) {
    if (backgroundCache.size > 30) backgroundCache.delete(backgroundCache.keys().next().value);
    backgroundCache.set(key, await fs.readFile(backgroundPath(key)));
  }
  return backgroundCache.get(key);
};

const fontFiles = {};
const loadFont = async (doc, key, cache) => {
  if (!cache[key]) {
    const font = FONTS[key] || FONTS.times;
    if (font.file) {
      fontFiles[font.file] ||= await fs.readFile(path.join(ASSETS, font.file));
      // pdf-lib places glyphs by plain advance width, so the font's ligatures and
      // contextual forms would print as overlapping or gapped letters; turn them off.
      cache[key] = await doc.embedFont(fontFiles[font.file], {
        subset: true,
        features: { liga: false, clig: false, dlig: false, calt: false, kern: false }
      });
    } else {
      cache[key] = await doc.embedFont(font.standard);
    }
  }
  return cache[key];
};

// The built-in PDF fonts only cover Latin-1; fold anything else (e.g. "ł") to the
// closest plain letter instead of failing the whole certificate.
const encodable = (font, text) => {
  try {
    font.encodeText(text);
    return text;
  } catch {
    return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e\xa0-\xff]/g, '');
  }
};

const hexColor = (hex) => {
  const value = Number.parseInt(String(hex).slice(1), 16) || 0;
  return rgb(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
};

// ---- Rendering ---------------------------------------------------------------

// Profile photos live on Cloudinary; ask for a JPG already cropped to the box (faces kept
// in frame) so it embeds cleanly. Other hosts are fetched as they are.
const photoUrlFor = (url, pixelWidth, pixelHeight) => (/res\.cloudinary\.com\/.+\/upload\//.test(url)
  ? url.replace('/upload/', `/upload/c_fill,g_face,w_${pixelWidth},h_${pixelHeight},f_jpg,q_85/`)
  : url);

const photoCache = new Map();
const fetchPhoto = async (url) => {
  if (photoCache.has(url)) return photoCache.get(url);
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`photo ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (photoCache.size > 50) photoCache.delete(photoCache.keys().next().value);
  photoCache.set(url, bytes);
  return bytes;
};

// The student's photo in the design's photo box; previews show a placeholder. A photo
// that can't be fetched is left out rather than failing the certificate.
const drawPhoto = async (doc, page, box, values, { width, height }) => {
  const w = (box.width / 100) * width;
  const h = (box.height / 100) * width;
  const x = box.x * width - w / 2;
  const y = height - box.y * height - h / 2;
  if (values.photoSample) {
    page.drawRectangle({ x, y, width: w, height: h, color: rgb(0.86, 0.88, 0.91) });
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const size = Math.min(w, h) / 7;
    const label = 'PHOTO';
    page.drawText(label, { x: x + (w - font.widthOfTextAtSize(label, size)) / 2, y: y + h / 2 - size / 3, size, font, color: rgb(0.45, 0.49, 0.55) });
    return;
  }
  if (!values.photoUrl) return;
  try {
    const bytes = await fetchPhoto(photoUrlFor(values.photoUrl, Math.round(w * 4), Math.round(h * 4)));
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
    const image = isPng ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    // Cover the box, keeping the photo's proportions (centred crop).
    const scale = Math.max(w / image.width, h / image.height);
    const drawW = image.width * scale;
    const drawH = image.height * scale;
    page.pushOperators(pushGraphicsState(), rectangle(x, y, w, h), clip(), endPath());
    page.drawImage(image, { x: x + (w - drawW) / 2, y: y + (h - drawH) / 2, width: drawW, height: drawH });
    page.pushOperators(popGraphicsState());
  } catch (error) {
    console.error(`Certificate photo skipped: ${error.message}`);
  }
};

// Returns PDF bytes. The page keeps the background's proportions with its longer side
// at A4 length (842pt), so field sizes given as % of width print the same everywhere.
const renderCertificate = async ({ template, layout = template, background, values, watermark, title }) => {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const image = template.background.mimeType === 'image/png' ? await doc.embedPng(background) : await doc.embedJpg(background);
  const scale = 842 / Math.max(image.width, image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  const page = doc.addPage([width, height]);
  page.drawImage(image, { x: 0, y: 0, width, height });

  const fonts = {};
  for (const field of layout.fields || []) {
    const font = await loadFont(doc, field.font, fonts);
    const text = encodable(font, fillText(field.text, values));
    if (!text) continue;
    // Words are drawn one at a time so fonts with narrow spaces (the script face's
    // swash capitals swallow its own space) can be given extra room between words.
    const words = text.split(/\s+/);
    const extraGap = FONTS[field.font]?.wordGap || 0;
    const measure = (atSize) => words.reduce((sum, word) => sum + font.widthOfTextAtSize(word, atSize), 0)
      + (words.length - 1) * (font.widthOfTextAtSize(' ', atSize) + extraGap * atSize);
    let size = (field.size / 100) * width;
    const maxWidth = ((field.maxWidth || 100) / 100) * width;
    if (measure(size) > maxWidth) size *= maxWidth / measure(size);
    const drawnWidth = measure(size);
    const anchorX = field.x * width;
    let x = field.align === 'left' ? anchorX : field.align === 'right' ? anchorX - drawnWidth : anchorX - drawnWidth / 2;
    // field.y marks the middle of the line; drop the baseline by about half a cap height.
    const y = height - field.y * height - size * 0.34;
    for (const word of words) {
      page.drawText(word, { x, y, size, font, color: hexColor(field.color) });
      x += font.widthOfTextAtSize(word, size) + font.widthOfTextAtSize(' ', size) + extraGap * size;
    }
  }

  if (layout.photo?.enabled) await drawPhoto(doc, page, layout.photo, values, { width, height });

  if (layout.qr?.enabled && values.qrUrl) {
    const qrPng = await QRCode.toBuffer(values.qrUrl, { type: 'png', margin: 1, width: 600, errorCorrectionLevel: 'M' });
    const qrImage = await doc.embedPng(qrPng);
    const side = (layout.qr.size / 100) * width;
    page.drawImage(qrImage, { x: layout.qr.x * width - side / 2, y: height - layout.qr.y * height - side / 2, width: side, height: side });
  }

  if (watermark) {
    const font = await loadFont(doc, 'helvetica-bold', fonts);
    const size = width / 16;
    const textWidth = font.widthOfTextAtSize(watermark, size);
    page.drawText(watermark, {
      x: width / 2 - (textWidth / 2) * Math.cos(Math.PI / 9),
      y: height / 2 - (textWidth / 2) * Math.sin(Math.PI / 9),
      size, font, color: rgb(0.8, 0.1, 0.1), opacity: 0.28, rotate: degrees(20)
    });
  }

  doc.setTitle(title || 'Arobisca certificate');
  doc.setAuthor('Arobisca Training Center');
  doc.setCreator('Arobisca Alumni Registry');
  doc.setProducer('Arobisca Alumni Registry');
  return doc.save();
};

// ---- Template lookup ---------------------------------------------------------

const refreshCoverage = async (CertificateTemplate, { force = false } = {}) => {
  if (!force && coverageAge() < 30 * 1000) return;
  const active = await CertificateTemplate.find({ active: true }).select('qualifications isDefault').lean();
  setCoverage({
    hasDefault: active.some(template => template.isDefault),
    qualifications: active.flatMap(template => template.qualifications || [])
  });
};

// A template that names the qualification wins over the default one.
const findTemplateFor = async (CertificateTemplate, qualification) =>
  (await CertificateTemplate.findOne({ active: true, qualifications: qualification }).sort({ updatedAt: -1 }))
  || CertificateTemplate.findOne({ active: true, isDefault: true }).sort({ updatedAt: -1 });

const createSampleTemplate = async (CertificateTemplate, { updatedBy, isDefault = false } = {}) => {
  const buffer = await fs.readFile(path.join(ASSETS, 'arobisca-sample-background.jpg'));
  const background = await saveBackground(buffer, 'image/jpeg', 'arobisca-sample-background.jpg');
  if (isDefault) await CertificateTemplate.updateMany({ isDefault: true }, { isDefault: false });
  const template = await CertificateTemplate.create({
    name: 'Arobisca Certificate of Completion (sample design)',
    qualifications: [],
    isDefault,
    background,
    ...SAMPLE_LAYOUT,
    updatedBy
  });
  await refreshCoverage(CertificateTemplate, { force: true });
  return template;
};

// The PDF for one credential, drawn from the design covering its qualification (or the
// given one). Returns null when no design covers it; a missing design file throws ENOENT.
// Anything not verified is stamped so it can never pass for the real certificate.
// Rendered PDFs are kept for repeat requests. The key changes whenever the credential,
// the profile or the design changes, so a stale certificate is never served.
const pdfCache = new Map();
const renderCredentialCertificate = async ({ credential, profile, template }) => {
  const CertificateTemplate = require('../models/certificateTemplate');
  const design = template || await findTemplateFor(CertificateTemplate, credential.qualification);
  if (!design) return null;
  const stamp = (doc) => new Date(doc.updatedAt || 0).getTime();
  // An unsaved layout being previewed in the editor is never cached.
  const key = template ? null : [credential.credentialId, credential.status, stamp(credential), stamp(profile), String(design._id), stamp(design)].join('|');
  if (key && pdfCache.has(key)) return pdfCache.get(key);
  const watermark = credential.status === 'verified' ? null : credential.status === 'revoked' ? 'REVOKED' : 'PREVIEW - NOT VERIFIED';
  const pdf = await renderCertificate({
    template: design,
    background: await readBackground(design),
    values: fieldValues(credential, profile),
    watermark,
    title: `${credential.qualification} - ${profile.firstName} ${profile.lastName}`
  });
  if (key) {
    if (pdfCache.size > 60) pdfCache.delete(pdfCache.keys().next().value);
    pdfCache.set(key, pdf);
  }
  return pdf;
};

// The certificate as data: design image plus the filled-in lines, positioned as on the PDF.
// Public pages draw this instantly in HTML and only fetch the PDF when it is opened.
const previewLayout = (design, values) => ({
  design: String(design._id),
  version: String(design.background.sha256 || '').slice(0, 12),
  width: design.background.width,
  height: design.background.height,
  lines: (design.fields || [])
    .map(field => ({ text: fillText(field.text, values), x: field.x, y: field.y, size: field.size, maxWidth: field.maxWidth, font: field.font, color: field.color, align: field.align }))
    .filter(line => line.text),
  photo: design.photo?.enabled && values.photoUrl
    ? { x: design.photo.x, y: design.photo.y, width: design.photo.width, height: design.photo.height, url: values.photoUrl }
    : null,
  qr: design.qr?.enabled && values.qrUrl ? { x: design.qr.x, y: design.qr.y, size: design.qr.size, url: values.qrUrl } : null
});

module.exports = {
  FONTS, PLACEHOLDERS, STARTER_LAYOUT, TEMPLATE_TYPES,
  createSampleTemplate, fieldValues, findTemplateFor, readBackground, readLayout, refreshCoverage,
  previewLayout, removeBackground, renderCertificate, renderCredentialCertificate, sampleValues, saveBackground
};

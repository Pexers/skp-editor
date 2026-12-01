'use strict';

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { SkpFile, EditError, SaveError } = require('./lib/skp');

const PORT = Number(process.env.PORT) || 8080;
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB) || 500;
const SESSION_TTL_MS = 60 * 60 * 1000;

// Uploaded models live in memory only; each session expires after an hour of inactivity.
const sessions = new Map();

function touch(id) {
  const s = sessions.get(id);
  if (!s) throw new EditError('This file is no longer loaded. Please import it again.');
  s.lastUsed = Date.now();
  return s;
}

setInterval(() => {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, s] of sessions) if (s.lastUsed < cutoff) sessions.delete(id);
}, 5 * 60 * 1000).unref();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_MB * 1024 * 1024 } });
const app = express();
app.disable('x-powered-by');
// `no-cache` makes browsers revalidate (cheap, via ETag) so a rebuilt UI is never served stale.
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

function sendAttachment(res, fileName, data, type) {
  res.type(type);
  res.set('Content-Disposition', `attachment; filename="${fileName.replace(/[^\w .()-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  res.send(data);
}

app.get('/healthz', (_req, res) => res.json({ ok: true }));

app.post('/api/files', upload.single('file'), wrap(async (req, res) => {
  if (!req.file) throw new EditError('Choose a .skp file to import.');
  const file = new SkpFile(req.file.buffer);
  const id = crypto.randomUUID();
  const name = path.basename(req.file.originalname || 'model.skp');
  sessions.set(id, { file, buffer: req.file.buffer, name, lastUsed: Date.now() });
  res.json({ id, name, ...(await file.overview()) });
}));

// Each save starts from the last verified buffer. The session is only updated
// after SkpFile.saveSafely has verified the new file, so a failure at any step
// keeps the previous good version.
app.post('/api/files/:id/save', upload.any(), wrap(async (req, res) => {
  const session = touch(req.params.id);
  let edits;
  try {
    edits = JSON.parse(req.body.edits || '{}');
  } catch {
    throw new EditError('Edits were not valid JSON.');
  }
  const images = {};
  for (const f of req.files || []) {
    const m = f.fieldname.match(/^image:(.+)$/);
    if (m) images[m[1]] = f.buffer;
  }
  const { file, buffer } = await SkpFile.saveSafely(session.buffer, edits, images);
  const previousSize = session.buffer.length;
  session.file = file;
  session.buffer = buffer;
  res.json({ size: buffer.length, previousSize, ...(await file.overview()) });
}));

app.get('/api/files/:id/materials/:mid/image', wrap(async (req, res) => {
  const { fileName, data } = touch(req.params.id).file.materialImage(req.params.mid);
  sendAttachment(res, fileName, data, /\.png$/i.test(fileName) ? 'png' : 'jpeg');
}));

app.get('/api/files/:id/download', wrap(async (req, res) => {
  const session = touch(req.params.id);
  sendAttachment(res, `${session.name.replace(/\.skp$/i, '')}-edited.skp`, session.buffer, 'application/octet-stream');
}));

app.use((err, _req, res, _next) => {
  if (err instanceof EditError) return res.status(400).json({ error: err.message });
  if (err instanceof SaveError) {
    console.error(err.message);
    return res.status(422).json({ error: err.message });
  }
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? `File is larger than ${MAX_FILE_MB} MB.` : err.message;
    return res.status(400).json({ error: msg });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong while processing the file.' });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`SKP Editor listening on http://localhost:${PORT}`));
}

module.exports = { app };

import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { v4 as uuid } from 'uuid';
import { fileURLToPath } from 'url';
import { dirname, join, extname } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { readFile } from 'fs/promises';
import db from './db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3001;

const uploadsDir = join(__dirname, 'uploads');
if (!existsSync(uploadsDir)) mkdirSync(uploadsDir, { recursive: true });

app.use(cors({ origin: process.env.FRONTEND_URL || 'http://localhost:5173', credentials: true }));
app.use(express.json({ limit: '10mb' }));
app.use('/uploads', express.static(uploadsDir));

const storage = multer.diskStorage({
  destination: uploadsDir,
  filename: (req, file, cb) => cb(null, `${uuid()}${extname(file.originalname)}`),
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = extname(file.originalname).toLowerCase();
    if (['.txt', '.md'].includes(ext)) cb(null, true);
    else cb(new Error('Only .txt and .md files are supported'));
  },
});

function requireUser(req, res, next) {
  const userId = req.headers['x-user-id'];
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const user = db.data.users.find(u => u.id === userId);
  if (!user) return res.status(401).json({ error: 'Invalid user' });
  req.user = user;
  next();
}

// ── Auth ──
app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  const user = db.data.users.find(u => u.email === email && u.password === password);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  const { password: _, ...safe } = user;
  res.json({ user: safe });
});

app.get('/api/users', requireUser, (req, res) => {
  res.json(db.data.users.filter(u => u.id !== req.user.id).map(({ password: _, ...u }) => u));
});

// ── Documents ──
app.get('/api/documents', requireUser, (req, res) => {
  const owned = db.data.documents
    .filter(d => d.owner_id === req.user.id)
    .map(d => enrichDoc(d, 'owner'))
    .sort((a, b) => b.updated_at - a.updated_at);

  const shared = db.data.shares
    .filter(s => s.shared_with_id === req.user.id)
    .map(s => {
      const doc = db.data.documents.find(d => d.id === s.document_id);
      return doc ? enrichDoc(doc, s.permission) : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.updated_at - a.updated_at);

  res.json({ owned, shared });
});

function enrichDoc(doc, role) {
  const owner = db.data.users.find(u => u.id === doc.owner_id);
  return { ...doc, owner_name: owner?.name || 'Unknown', role };
}

app.get('/api/documents/:id', requireUser, (req, res) => {
  const doc = db.data.documents.find(d => d.id === req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  const isOwner = doc.owner_id === req.user.id;
  const share = db.data.shares.find(s => s.document_id === req.params.id && s.shared_with_id === req.user.id);
  if (!isOwner && !share) return res.status(403).json({ error: 'Access denied' });

  const shares = db.data.shares
    .filter(s => s.document_id === req.params.id)
    .map(s => {
      const u = db.data.users.find(u => u.id === s.shared_with_id);
      return { ...s, name: u?.name, email: u?.email };
    });

  const attachments = db.data.attachments.filter(a => a.document_id === req.params.id);
  const owner = db.data.users.find(u => u.id === doc.owner_id);

  res.json({ ...doc, owner_name: owner?.name, role: isOwner ? 'owner' : share.permission, shares, attachments });
});

app.post('/api/documents', requireUser, async (req, res) => {
  const { title = 'Untitled Document', content = '' } = req.body;
  const doc = { id: uuid(), title, content, owner_id: req.user.id, created_at: Date.now(), updated_at: Date.now() };
  db.data.documents.push(doc);
  await db.write();
  res.status(201).json(doc);
});

app.patch('/api/documents/:id', requireUser, async (req, res) => {
  const idx = db.data.documents.findIndex(d => d.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Document not found' });
  const doc = db.data.documents[idx];

  const isOwner = doc.owner_id === req.user.id;
  const share = db.data.shares.find(s => s.document_id === req.params.id && s.shared_with_id === req.user.id && s.permission === 'edit');
  if (!isOwner && !share) return res.status(403).json({ error: 'No edit permission' });

  const { title, content } = req.body;
  if (title !== undefined) doc.title = title;
  if (content !== undefined) doc.content = content;
  doc.updated_at = Date.now();
  await db.write();
  res.json(doc);
});

app.delete('/api/documents/:id', requireUser, async (req, res) => {
  const doc = db.data.documents.find(d => d.id === req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  if (doc.owner_id !== req.user.id) return res.status(403).json({ error: 'Only owner can delete' });

  db.data.documents = db.data.documents.filter(d => d.id !== req.params.id);
  db.data.shares = db.data.shares.filter(s => s.document_id !== req.params.id);
  db.data.attachments = db.data.attachments.filter(a => a.document_id !== req.params.id);
  await db.write();
  res.json({ success: true });
});

// ── Sharing ──
app.post('/api/documents/:id/share', requireUser, async (req, res) => {
  const doc = db.data.documents.find(d => d.id === req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  if (doc.owner_id !== req.user.id) return res.status(403).json({ error: 'Only owner can share' });

  const { email, permission = 'edit' } = req.body;
  if (!email) return res.status(400).json({ error: 'Email required' });
  if (!['view', 'edit'].includes(permission)) return res.status(400).json({ error: 'Invalid permission' });

  const target = db.data.users.find(u => u.email === email);
  if (!target) return res.status(404).json({ error: 'No user with that email found' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'Cannot share with yourself' });

  const existing = db.data.shares.find(s => s.document_id === req.params.id && s.shared_with_id === target.id);
  if (existing) {
    existing.permission = permission;
  } else {
    db.data.shares.push({ id: uuid(), document_id: req.params.id, shared_with_id: target.id, permission, created_at: Date.now() });
  }
  await db.write();
  res.json({ success: true, sharedWith: { id: target.id, name: target.name, email: target.email, permission } });
});

app.delete('/api/documents/:id/share/:userId', requireUser, async (req, res) => {
  const doc = db.data.documents.find(d => d.id === req.params.id);
  if (!doc || doc.owner_id !== req.user.id) return res.status(403).json({ error: 'Not authorized' });
  db.data.shares = db.data.shares.filter(s => !(s.document_id === req.params.id && s.shared_with_id === req.params.userId));
  await db.write();
  res.json({ success: true });
});

// ── Upload ──
app.post('/api/documents/:id/upload', requireUser, upload.single('file'), async (req, res) => {
  try {
    const doc = db.data.documents.find(d => d.id === req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const isOwner = doc.owner_id === req.user.id;
    const share = db.data.shares.find(s => s.document_id === req.params.id && s.shared_with_id === req.user.id && s.permission === 'edit');
    if (!isOwner && !share) return res.status(403).json({ error: 'No edit permission' });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const text = await readFile(req.file.path, 'utf-8');
    const att = { id: uuid(), document_id: req.params.id, filename: req.file.filename, original_name: req.file.originalname, mime_type: req.file.mimetype, size: req.file.size, created_at: Date.now() };
    db.data.attachments.push(att);
    await db.write();
    res.json({ success: true, text, attachment: att });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/import', requireUser, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const text = await readFile(req.file.path, 'utf-8');
    const title = req.file.originalname.replace(/\.(txt|md)$/i, '') || 'Imported Document';

    const lines = text.split('\n').filter(l => l.trim());
    const paragraphs = lines.map(line => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line }],
    }));

    const content = JSON.stringify({ type: 'doc', content: paragraphs.length ? paragraphs : [{ type: 'paragraph' }] });
    const doc = { id: uuid(), title, content, owner_id: req.user.id, created_at: Date.now(), updated_at: Date.now() };
    db.data.documents.push(doc);
    await db.write();
    res.status(201).json(doc);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

app.listen(PORT, () => console.log(`DocFlow API running on port ${PORT}`));
export default app;

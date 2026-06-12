import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { v4 as uuid } from 'uuid';

const __dirname = dirname(fileURLToPath(import.meta.url));

const adapter = new JSONFile(join(__dirname, 'db.json'));
const db = new Low(adapter, {
  users: [],
  documents: [],
  shares: [],
  attachments: [],
});

await db.read();

// Seed demo users if empty
if (!db.data.users.length) {
  db.data.users = [
    { id: 'user-alice', email: 'alice@demo.com', name: 'Alice Chen', password: 'demo123' },
    { id: 'user-bob', email: 'bob@demo.com', name: 'Bob Martinez', password: 'demo123' },
    { id: 'user-carol', email: 'carol@demo.com', name: 'Carol Kim', password: 'demo123' },
  ];

  const welcomeContent = JSON.stringify({
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Welcome to DocFlow' }] },
      { type: 'paragraph', content: [
        { type: 'text', text: 'This is a collaborative document editor. Format text with ' },
        { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
        { type: 'text', text: ', ' },
        { type: 'text', text: 'italic', marks: [{ type: 'italic' }] },
        { type: 'text', text: ', and more.' },
      ]},
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Getting Started' }] },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Create a new document from the sidebar' }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Upload a .txt or .md file to import content' }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Share documents with others via the Share button' }] }] },
      ]},
    ],
  });

  db.data.documents = [{
    id: 'doc-welcome',
    title: 'Welcome to DocFlow',
    content: welcomeContent,
    owner_id: 'user-alice',
    created_at: Date.now(),
    updated_at: Date.now(),
  }];

  await db.write();
}

export default db;

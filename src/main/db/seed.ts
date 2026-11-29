import type { NotesRepository } from './notes-repository';
import type { SettingsRepository } from './settings-repository';

const SEEDED_KEY = 'seeded';

/**
 * PLACEHOLDER content shown on first launch, so the app isn't empty.
 * It only runs once per database so deleting all notes doesn't re-seed them.
 * Replace or remove it for your app.
 */
const welcomeNotes = [
  {
    title: 'Welcome to Acme Notes',
    body: 'This is a sample note. Edit it, pin it, or delete it.\n\nNotes are saved automatically to a local SQLite database, so the app works offline.',
  },
  {
    title: 'Keyboard shortcuts',
    body: 'Ctrl/Cmd + N: new note\nCtrl/Cmd + F: search notes\nCtrl/Cmd + ,: settings',
  },
  {
    title: 'Open from a link',
    body: 'Links like acme-notes://new?title=Groceries open the app and create a note.',
  },
];

export function seedWelcomeNotes(notes: NotesRepository, settings: SettingsRepository): void {
  if (settings.readValue(SEEDED_KEY) === true) {
    return;
  }

  if (notes.count() === 0) {
    for (const note of welcomeNotes.toReversed()) {
      notes.create(note);
    }
  }

  settings.writeValue(SEEDED_KEY, true);
}

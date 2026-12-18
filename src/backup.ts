// BACKUP on the SETTINGS screen: one JSON file with the player's high scores and settings, to carry them to another
// install or keep them safe. What goes in the file, how a file is read back and checked, and how its scores join the
// ones already kept. DOM-free (test/backup.ts checks it): src/app/saves.ts reads and writes the stored values, and
// src/app/backup-screen.ts is the screen's block.
import {
  hasHighTable, highTablesEqual, mergeHigh, mergeHighTable, parseHigh, validateHighTable, type HighTable,
} from './highscore.ts';
import { ALL_GAMES, type GameKind } from './machine.ts';
import { OPTIONS } from './settings.ts';

/** Every backup names the app and its format. A later app that changes the format raises the number, and this one
 *  then refuses the file instead of misreading it. */
export const BACKUP_APP = 'Pellet80';
export const BACKUP_FORMAT = 1;
/** The largest file IMPORT reads. A backup is a few KB. */
export const MAX_BACKUP_BYTES = 64 * 1024;

/** What a backup holds: each game's stored top score, the stored BEST-5 tables (Super Pac-Man and Pac & Pal), and
 *  the settings as the app stores them (src/settings.ts: saveSettings, with PAD's padExplicit flag). Not the games in
 *  progress, which restored again and again would let a game be retried, and not the ROMs. */
export interface BackupContents {
  highScores: Partial<Record<GameKind, number>>;
  personalBests?: Partial<Record<GameKind, number>>;
  highTables: Partial<Record<GameKind, HighTable>>;
  settings: Record<string, unknown>;
}

/** The block's words on the SETTINGS screen, and what it says after EXPORT and IMPORT. */
export const BACKUP_HEADING = 'BACKUP';
export const BACKUP_HELP =
  'A backup includes personal bests, high scores, initials and settings. ROMs and games in progress stay on this device.';
export const BACKUP_TEXT = {
  downloaded: 'Backup downloaded.',
  saved: 'Backup saved.',
  saveFailed: 'The backup could not be saved.',
  imported: 'Backup imported.',
  keptHigher: 'Scores that were higher on this phone were kept.',
  notBackup: 'This file is not a Pellet80 backup. Nothing was changed.',
  tooLarge: 'This file is too large to be a Pellet80 backup. Nothing was changed.',
  newer: 'This backup was made by a newer version of Pellet80. Update the app to import it. Nothing was changed.',
  unknownFormat: 'This backup has a version Pellet80 does not know. Nothing was changed.',
  damaged: 'This backup is damaged. Nothing was changed.',
  badScore: 'A high score in this backup is damaged. Nothing was changed.',
  badTable: 'A high score table in this backup is damaged. Nothing was changed.',
  badSetting: 'A setting in this backup has a value this version of Pellet80 does not know. Nothing was changed.',
  readFailed: 'The file could not be read. Nothing was changed.',
  storeFailed: 'The backup could not be stored on this phone. Nothing was changed.',
  partial: 'Storage failed during import. Some records may have changed. Keep your backup and retry.',
  inGame: 'A game is paused. Import a backup from the title screen. Nothing was changed.',
} as const;

/** The file's text: readable, with the app's name, the format, the version of the app that wrote it and when. */
export function backupText(c: BackupContents, appVersion: string, when: Date): string {
  const highScores: Record<string, number> = {};
  const highTables: Record<string, unknown> = {};
  for (const kind of ALL_GAMES) {
    highScores[kind] = c.highScores[kind] ?? 0;
    const t = c.highTables[kind];
    if (t) highTables[kind] = t.map(({ score, stage, name }) => ({ score, stage, name }));
  }
  const file = {
    app: BACKUP_APP, format: BACKUP_FORMAT, appVersion, saved: when.toISOString(),
    highScores, highTables, personalBests: c.personalBests, settings: c.settings,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The name the save picker or the download suggests: pellet80-backup-2026-12-07.json, by the local date. */
export function backupFileName(when: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `pellet80-backup-${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}.json`;
}

export type BackupRead = { ok: true; contents: BackupContents } | { ok: false; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const refuse = (message: string): BackupRead => ({ ok: false, message });

/** Read a backup's text. Every value goes through the check the app already applies to what it stores: a top score
 *  through parseHigh, a table through validateHighTable, a setting through the settings loader's list of options
 *  (src/settings.ts: OPTIONS, which parseSettings keeps a stored value by). One damaged value refuses the whole file,
 *  with the reason. What the app does not know is left out: other fields, games and settings a newer app may add, and
 *  a table for a game that keeps none here. A setting the file lacks is left out too, and IMPORT gives it its default,
 *  as the app does when it first loads an older version's settings. */
export function readBackup(text: string): BackupRead {
  if (text.length > MAX_BACKUP_BYTES) return refuse(BACKUP_TEXT.tooLarge);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return refuse(BACKUP_TEXT.notBackup);
  }
  if (!isRecord(raw) || raw.app !== BACKUP_APP) return refuse(BACKUP_TEXT.notBackup);
  const format = raw.format;
  if (format !== BACKUP_FORMAT) {
    const newer = typeof format === 'number' && Number.isInteger(format) && format > BACKUP_FORMAT;
    return refuse(newer ? BACKUP_TEXT.newer : BACKUP_TEXT.unknownFormat);
  }
  const { highScores, highTables, settings } = raw;
  if (!isRecord(highScores) || !isRecord(highTables) || !isRecord(settings)) return refuse(BACKUP_TEXT.damaged);

  const out: BackupContents = { highScores: {}, highTables: {}, settings: {} };
  if (raw.personalBests !== undefined) {
    if (!isRecord(raw.personalBests)) return refuse(BACKUP_TEXT.damaged);
    out.personalBests = {};
    for (const kind of ALL_GAMES) {
      if (!Object.hasOwn(raw.personalBests, kind)) continue;
      const v = raw.personalBests[kind];
      if (typeof v !== 'number' || parseHigh(String(v), kind) !== v) return refuse(BACKUP_TEXT.badScore);
      out.personalBests[kind] = v;
    }
  }
  for (const kind of ALL_GAMES) {
    if (!Object.hasOwn(highScores, kind)) continue;
    const v = highScores[kind];
    // parseHigh reads a damaged stored score as 0: a value it does not give back unchanged is damaged
    if (typeof v !== 'number' || parseHigh(String(v), kind) !== v) return refuse(BACKUP_TEXT.badScore);
    out.highScores[kind] = v;
  }
  for (const kind of ALL_GAMES) {
    if (!hasHighTable(kind) || !Object.hasOwn(highTables, kind)) continue;
    const table = validateHighTable(highTables[kind], kind);
    if (!table) return refuse(BACKUP_TEXT.badTable);
    out.highTables[kind] = table;
  }
  for (const key of Object.keys(OPTIONS) as (keyof typeof OPTIONS)[]) {
    if (!Object.hasOwn(settings, key)) continue;
    if (!(OPTIONS[key] as readonly unknown[]).includes(settings[key])) return refuse(BACKUP_TEXT.badSetting);
    out.settings[key] = settings[key];
  }
  if (Object.hasOwn(settings, 'padExplicit')) {
    if (typeof settings.padExplicit !== 'boolean') return refuse(BACKUP_TEXT.badSetting);
    out.settings.padExplicit = settings.padExplicit;
  }
  return { ok: true, contents: out };
}

/** The stored scores IMPORT joins a backup's to: each game's top score (0: none) and its BEST-5 table (null: none). */
export interface StoredScores {
  highScores: Partial<Record<GameKind, number>>;
  highTables: Partial<Record<GameKind, HighTable | null>>;
}

/** What IMPORT stores: only the scores and tables that change. */
export interface BackupMerge {
  highScores: Partial<Record<GameKind, number>>;
  highTables: Partial<Record<GameKind, HighTable>>;
  /** A score or table already stored was higher than the file's and stays. */
  keptHigher: boolean;
}

/** Join a backup's scores to the stored ones, by the rules SAVE HIGH SCORE stores by, so that none goes down. A top
 *  score: the higher of the two (mergeHigh). A table: mergeHighTable, the stored one first. The file's table replaces
 *  the stored one when, rank by rank, none of its five scores is lower than the stored score of that rank; otherwise
 *  the stored table stays, all five entries. Never a mix of the two. */
export function mergeBackup(stored: StoredScores, file: BackupContents): BackupMerge {
  const out: BackupMerge = { highScores: {}, highTables: {}, keptHigher: false };
  for (const kind of ALL_GAMES) {
    const v = file.highScores[kind];
    if (v === undefined) continue;
    const now = stored.highScores[kind] ?? 0;
    const next = mergeHigh(now, v);
    if (next !== now) out.highScores[kind] = next;
    if (v < now) out.keptHigher = true;
  }
  for (const kind of ALL_GAMES) {
    const table = file.highTables[kind];
    if (!table) continue;
    const now = stored.highTables[kind] ?? null;
    const next = mergeHighTable(now, table);
    if (!highTablesEqual(now, next)) out.highTables[kind] = next;
    if (now && next === now && !highTablesEqual(now, table)) out.keptHigher = true;
  }
  return out;
}

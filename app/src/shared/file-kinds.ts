/**
 * How the in-app file viewer shows a file, from its name alone. The iPhone app keeps the same table
 * (ios/Sources/…/FileKind.swift), so a file looks the same on both.
 *
 * - markdown, csv, json, code, text: read as text (first 2 MB) and shown in the app.
 * - html: read as text too, and shown as the page in a locked-down frame (scripts run, nothing local is reachable).
 * - image, pdf: shown from the file itself.
 * - external: the app can't show it, so it offers Open in another app.
 * A name we don't know is tried as text; if it turns out to be binary, it is shown as external.
 */
export type FileKind = 'html' | 'markdown' | 'csv' | 'json' | 'code' | 'text' | 'image' | 'pdf' | 'external';

/** Plain-English kind label for artifacts shown in the chat and artifact window. */
export const KIND_WORD: Record<string, string> = { html: 'Page', markdown: 'Document', image: 'Picture', pdf: 'PDF' };

const BY_EXT: Record<string, FileKind> = {
  html: 'html', htm: 'html', xhtml: 'html',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  csv: 'csv', tsv: 'csv',
  json: 'json', jsonc: 'json', geojson: 'json',
  txt: 'text', log: 'text', text: 'text',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image',
  pdf: 'pdf',
};

// Files that are code: coloured when the Review highlighter knows the language, plain monospace otherwise.
const CODE = new Set(
  ('ts tsx mts cts js jsx mjs cjs css scss less html htm xml vue svelte plist py rb go rs java kt kts swift dart lua ' +
    'c h cc cpp cxx hpp hh m mm cs php sh bash zsh fish yml yaml toml ini cfg conf env sql graphql gql mk gradle r jl ex exs erl hs scala clj tf')
    .split(' '),
);
const CODE_NAMES = new Set(['dockerfile', 'containerfile', 'makefile', 'gnumakefile', 'gemfile', 'rakefile', 'podfile', '.env', '.gitignore', '.zshrc', '.bashrc']);

// Known binary formats the app can't show. Opened with the Mac's own app (and shared on the phone).
const EXTERNAL = new Set(
  ('zip gz tgz bz2 xz 7z rar tar dmg pkg app exe iso doc docx xls xlsx ppt pptx key pages numbers odt ods odp rtf epub ' +
    'mp3 m4a wav aac flac ogg mp4 mov m4v avi mkv webm heic heif tif tiff bmp ico psd ai sketch fig ttf otf woff woff2 sqlite db bin wasm')
    .split(' '),
);

// Opening one of these with the system's handler (Finder's "open", File Explorer) runs it, installs it, mounts it or
// follows it somewhere, instead of showing it.
const RUNS = new Set(
  (
    // Scripts and programs.
    'command tool sh bash zsh csh ksh fish app scpt scptd workflow action terminal prefpane jar jnlp appimage run desktop py pyw pyc pyz rb pl ' +
    'exe bat cmd com ps1 psm1 vbs vbe js jse wsf wsh hta scr pif cpl reg msc chm scf settingcontent-ms diagcab application appref-ms xll wll ' +
    // Installers, disk images, settings and certificates.
    'pkg mpkg dmg iso img cdr sparseimage vhd vhdx deb rpm flatpakref msi msp mst appx appxbundle msix msixbundle appinstaller vsix ' +
    'mobileconfig configprofile provisionprofile shortcut wflow networkconnect internetconnect cer crt der p12 pfx theme themepack deskthemepack ' +
    // Shortcuts that lead somewhere else.
    'lnk url webloc inetloc fileloc ftploc afploc smbloc vncloc mailloc library-ms search-ms rdp iqy'
  ).split(' '),
);
// Folders macOS treats as one thing that runs, installs or mounts when opened.
const RUNS_AS_FOLDER = new Set('app pkg mpkg workflow action scptd prefpane service bundle plugin kext saver osax playground sparsebundle'.split(' '));

/**
 * Would the system's "open" run this instead of showing it? True for a script, program, installer or shortcut by its
 * name, an .app folder, and a file marked executable whose name isn't a kind of document we know. The Mac and
 * Windows app shows these in Finder or File Explorer instead of opening them, so a link in a file or a reply can't
 * start a program. Documents, pictures, PDFs, text and code open as before.
 */
export function runsWhenOpened(name: string, is: { executable?: boolean; folder?: boolean } = {}): boolean {
  // Windows drops dots and spaces at the end of a name: "setup.exe." is setup.exe.
  const base = name.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase().replace(/[. ]+$/, '') || '';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1) : '';
  if (is.folder) return RUNS_AS_FOLDER.has(ext);
  if (RUNS.has(ext)) return true;
  return !!is.executable && !(BY_EXT[ext] || CODE.has(ext) || EXTERNAL.has(ext));
}

export function fileKind(name: string): FileKind {
  const base = name.split('/').pop()!.toLowerCase();
  if (CODE_NAMES.has(base)) return 'code';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1) : '';
  if (BY_EXT[ext]) return BY_EXT[ext];
  if (CODE.has(ext)) return 'code';
  if (EXTERNAL.has(ext)) return 'external';
  return 'text';
}

/** Read as text (true) or shown from the file itself (false). */
export const isTextKind = (k: FileKind) => k === 'html' || k === 'markdown' || k === 'csv' || k === 'json' || k === 'code' || k === 'text';

/** The most a text file shows. Past this the viewer says it is cut short. */
export const TEXT_LIMIT = 2 * 1024 * 1024;

/** The MIME type for an image or PDF served to the viewer. */
export function rawMime(name: string): string | null {
  const ext = name.toLowerCase().split('.').pop();
  return (
    ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf' } as Record<string, string>)[ext || ''] || null
  );
}

/** A file's text as the viewer reads it. */
export interface FileText {
  text: string;
  size: number;
  /** Only the first TEXT_LIMIT bytes are in text. */
  truncated: boolean;
  /** It isn't text after all (it has NUL bytes). text is empty. */
  binary: boolean;
}

/** CSV or TSV as a table. Quoted fields with commas, quotes and line breaks are read properly. */
export function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell), rows.push(row), (row = []), (cell = '');
    } else cell += ch;
  }
  if (cell !== '' || row.length) row.push(cell), rows.push(row);
  return rows;
}

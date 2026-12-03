// Runs before every test file. On Windows a folder can't be removed while a program that was just stopped is
// still letting go of it (EBUSY), so the tests' own clean-up (fs.rmSync of their temp folders) tries a few times.
import fs from 'node:fs';

if (process.platform === 'win32') {
  const rm = fs.rmSync;
  fs.rmSync = ((p: fs.PathLike, o?: fs.RmOptions) => rm(p, o?.recursive ? { maxRetries: 10, retryDelay: 100, ...o } : o)) as typeof fs.rmSync;
}

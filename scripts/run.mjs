import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';

// On Windows a terminal can report the folder as "c:\" or "C:\". Vitest treats those as two folders
// and loads itself twice, so always start tools from the one true spelling.
const [tool, ...args] = process.argv.slice(2);
const cwd = realpathSync.native(process.cwd()).replace(/^[a-z]:/, d => d.toUpperCase());
process.chdir(cwd);
spawn(process.execPath, [`node_modules/${tool}`, ...args], { cwd, stdio: 'inherit', env: { ...process.env, INIT_CWD: cwd, PWD: cwd } }).on('exit', c => process.exit(c ?? 1));

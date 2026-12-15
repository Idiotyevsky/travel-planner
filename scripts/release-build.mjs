import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { join, resolve } from 'node:path';

const inputs = [
  'src', 'public', 'server', 'scripts', 'src-tauri/src', 'src-tauri/capabilities', 'src-tauri/icons',
  'index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts',
  'src-tauri/build.rs', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/tauri.conf.json',
];
const lockfiles = ['package-lock.json', 'src-tauri/Cargo.lock'];
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function listInputs(path) {
  const entry = await lstat(path);
  if (entry.isFile()) return [path];
  if (!entry.isDirectory()) throw new Error(`无法登记构建来源，文件类型不受支持（${path}）。`);
  const names = await readdir(path);
  return (await Promise.all(names.map(name => listInputs(`${path}/${name}`)))).flat();
}

/** Identify the actual working files, including local changes without a Git commit. */
export async function sourceIdentity() {
  const paths = (await Promise.all(inputs.map(listInputs))).flat().sort();
  const files = await Promise.all(paths.map(async path => [path, sha256(await readFile(path))]));
  const hashes = new Map(files);
  return { hash: sha256(JSON.stringify(files)), files: files.length,
    lockfiles: Object.fromEntries(lockfiles.map(path => [path, hashes.get(path)])) };
}

export const cargoTarget = env => resolve(env.CARGO_TARGET_DIR || 'src-tauri/target');
export const buildProofName = 'shitu-build.json';

export function buildEnvironment(env) {
  const version = executable => execFileSync(executable, ['--version'], { env, encoding: 'utf8', windowsHide: true }).trim();
  return { platform: process.platform, architecture: process.arch, osRelease: release(), node: process.version,
    rust: version('rustc'), cargo: version('cargo') };
}

export async function recordBuild(directory, source, environment) {
  if (source.hash !== (await sourceIdentity()).hash) throw new Error('构建期间项目文件发生变化，请重新构建后再归档。');
  const program = await readFile(join(directory, 'shitu.exe'));
  if (!program.subarray(0, 2).equals(Buffer.from('MZ'))) throw new Error('构建未生成 Windows 程序。');
  await writeFile(join(directory, buildProofName), JSON.stringify({ recordedAt: new Date().toISOString(), source, environment,
    program: { bytes: program.length, sha256: sha256(program) } }, null, 2));
}

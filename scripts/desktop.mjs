import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, join, dirname, delimiter } from 'node:path';
import { spawn } from 'node:child_process';
import { buildEnvironment, cargoTarget, recordBuild, sha256, sourceIdentity } from './release-build.mjs';

const env = { ...process.env };
const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') || 'Path';
const originalPath = env[pathKey] || '';
delete env[pathKey];
env.Path = [dirname(process.execPath), originalPath].join(delimiter);
const cargoHome = resolve('.toolchain/cargo');
if (existsSync(join(cargoHome, 'bin/cargo.exe'))) {
  env.CARGO_HOME = cargoHome;
  env.RUSTUP_HOME = resolve('.toolchain/rustup');
  env.Path = [join(cargoHome, 'bin'), env.Path].join(delimiter);
}
const args = process.argv.slice(2);
const build = process.platform === 'win32' && args[0] === 'build';
const targetArg = args.find(argument => argument.startsWith('--target=') || argument.startsWith('-t='));
const targetIndex = args.findIndex(argument => argument === '--target' || argument === '-t');
const target = targetIndex < 0 ? targetArg?.slice(targetArg.indexOf('=') + 1) : args[targetIndex + 1];
const profile = args.some(argument => argument === '--debug' || argument === '-d') ? 'debug' : 'release';
const targetDirectory = target ? join(cargoTarget(env), target, profile) : join(cargoTarget(env), profile);
const source = build ? await sourceIdentity() : undefined;
const environment = build ? { ...buildEnvironment(env), target, profile,
  tauriCli: JSON.parse(await readFile('node_modules/@tauri-apps/cli/package.json', 'utf8')).version } : undefined;
if (environment) {
  const config = args.flatMap((arg, index) => arg === '--config' || arg === '-c' ? [args[index + 1]]
    : arg.startsWith('--config=') ? [arg.slice('--config='.length)] : []);
  environment.configurations = await Promise.all(config.filter(Boolean).map(async value => sha256(value.trim().startsWith('{') ? value : await readFile(value))));
}
const executable = resolve('node_modules/@tauri-apps/cli/tauri.js');
const child = spawn(process.execPath, [executable, ...args], { env, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', async code => {
  process.exitCode = code ?? 1;
  if (code === 0 && source) {
    try { await recordBuild(targetDirectory, source, environment); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
});

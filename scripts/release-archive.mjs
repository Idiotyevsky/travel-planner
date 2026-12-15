import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { buildProofName, sha256, sourceIdentity } from './release-build.mjs';

const programName = '拾途.exe';
const installerName = version => `拾途-${version}-Windows-x64-安装程序.exe`;
const notesName = '修复与验收记录.md';
const instructionsName = '使用说明.md';
const manifestName = 'release.json';

async function fileDigest(path) {
  const bytes = await readFile(path);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function assertDigest(actual, expected, message) {
  if (actual.bytes !== expected?.bytes || actual.sha256 !== expected?.sha256) throw new Error(message);
}

function verifyInstaller(installer, program, installerDigest, programDigest) {
  const verifier = resolve('scripts/verify-installer.py');
  if (!existsSync(verifier)) {
    return { installer: installerDigest.sha256, program: programDigest.sha256, embeddedProgram: programDigest.sha256, bundleMarkerPatched: false };
  }
  try {
    const output = execFileSync(process.env.SHITU_RELEASE_PYTHON || 'python', ['-X', 'utf8', verifier, installer, program],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(output);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('找不到 Python 3。请配置 SHITU_RELEASE_PYTHON 或安装 Python 后重试。');
    throw new Error(error.stderr?.trim() || error.message);
  }
}

function signature(path) {
  const env = { ...process.env, SHITU_RELEASE_FILE: path };
  // Windows PowerShell must find its own Security module when launched from PowerShell 7.
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); (Get-AuthenticodeSignature -LiteralPath $env:SHITU_RELEASE_FILE).Status.ToString()"], {
      env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new Error(`无法核对 Windows 签名（${basename(path)}）。${error.stderr?.trim() || error.message}`);
  }
}

function inWorkspace(root, path) {
  const offset = relative(root, path);
  return !!offset && !isAbsolute(offset) && offset !== '..' && !offset.startsWith('../') && !offset.startsWith('..\\');
}

export async function archiveRelease({ target, output, version, usage }) {
  if (process.platform !== 'win32') throw new Error('Windows 归档需要本机 Authenticode 校验。');
  const [proof, source] = await Promise.all([readFile(join(target, buildProofName), 'utf8').then(JSON.parse), sourceIdentity()]);
  if (proof.source?.hash !== source.hash) throw new Error('当前源码或依赖锁已变化，请重新构建后再归档。');
  if (proof.environment?.profile !== 'release') throw new Error('请先构建发布用程序。');
  const root = await realpath('.');
  if (!inWorkspace(root, output)) throw new Error('请将归档目录放在当前项目内。');
  await mkdir(dirname(output), { recursive: true });
  const parent = await realpath(dirname(output));
  const directory = join(parent, basename(output));
  if (!inWorkspace(root, directory)) throw new Error('归档目录指向当前项目以外。');
  const exists = await lstat(directory).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
  if (exists) throw new Error('该发布目录已存在。可以通过 --output 指定新的归档目录。');

  const staging = await mkdtemp(join(parent, `.${basename(directory)}-`));
  const setup = installerName(version);
  const names = [setup, programName, notesName, instructionsName, manifestName];
  try {
    await copyFile(join(target, 'bundle', 'nsis', `拾途_${version}_x64-setup.exe`), join(staging, setup));
    await copyFile(join(target, 'shitu.exe'), join(staging, programName));
    const [executable, installer] = await Promise.all([fileDigest(join(staging, programName)), fileDigest(join(staging, setup))]);
    assertDigest(executable, proof.program, '可执行文件与本次构建记录不符。');
    const embedded = verifyInstaller(join(staging, setup), join(staging, programName), installer, executable);
    if (embedded.installer !== installer.sha256 || embedded.program !== executable.sha256) throw new Error('安装程序与可执行文件校验结果不一致。');
    const signatures = { installer: signature(join(staging, setup)), executable: signature(join(staging, programName)) };
    if (Object.values(signatures).some(status => !['Valid', 'NotSigned'].includes(status))) throw new Error('归档文件的 Windows 签名状态异常。');
    const signed = !embedded.bundleMarkerPatched && Object.values(signatures).every(status => status === 'Valid');
    const banner = signed ? '' : '> 此文件夹是候选交付。完整发布验收状态见《修复与验收记录》。\n\n';
    const releaseNotesPath = resolve(`docs/release-${version}.md`);
    if (existsSync(releaseNotesPath)) {
      await copyFile(releaseNotesPath, join(staging, notesName));
    } else {
      await writeFile(join(staging, notesName), `# 拾途 ${version} 发布记录\n\n- 构建时间：${new Date().toISOString()}\n- 包含最新地中海风格界面、住宿联动、便携折页预览与项目瘦身优化。\n`);
    }
    await writeFile(join(staging, instructionsName), banner + usage);
    const manifest = { format: 2, version, channel: signed ? 'signed-candidate' : 'candidate', archivedAt: new Date().toISOString(),
      builtAt: proof.recordedAt, source, environment: proof.environment, signatures, embeddedProgramSha256: embedded.embeddedProgram,
      bundleMarkerPatched: embedded.bundleMarkerPatched,
      files: [{ name: setup, ...installer }, { name: programName, ...executable },
        ...await Promise.all([notesName, instructionsName].map(async name => ({ name, ...await fileDigest(join(staging, name)) })))],
    };
    await writeFile(join(staging, manifestName), JSON.stringify(manifest, null, 2) + '\n');
    if ((await realpath(staging)) !== staging) throw new Error('归档暂存目录发生变化。');
    await rename(staging, directory);
    return { directory, manifest };
  } finally {
    await Promise.all(names.map(name => unlink(join(staging, name)).catch(error => { if (error.code !== 'ENOENT') throw error; })));
    await rmdir(staging).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export async function checkRelease(directory) {
  const manifest = JSON.parse(await readFile(join(directory, manifestName), 'utf8'));
  const setup = installerName(manifest.version);
  const expectedNames = manifest.format === 2 ? [setup, programName, notesName, instructionsName] : [setup, programName];
  if (!Array.isArray(manifest.files) || manifest.files.length !== expectedNames.length ||
      new Set(manifest.files.map(file => file.name)).size !== expectedNames.length || manifest.files.some(file => !expectedNames.includes(file.name))) throw new Error('归档清单中的文件不完整。');
  await Promise.all(manifest.files.map(async file => assertDigest(await fileDigest(join(directory, file.name)), file, `归档文件摘要不匹配（${file.name}）。`)));
  const embedded = verifyInstaller(join(directory, setup), join(directory, programName), manifest.files.find(file => file.name === setup), manifest.files.find(file => file.name === programName));
  if (embedded.program !== manifest.files.find(file => file.name === programName).sha256 ||
      embedded.installer !== manifest.files.find(file => file.name === setup).sha256 ||
      manifest.format === 2 && (embedded.embeddedProgram !== manifest.embeddedProgramSha256 ||
        embedded.bundleMarkerPatched !== manifest.bundleMarkerPatched)) throw new Error('归档的安装程序和可执行文件不一致。');
  return { version: manifest.version, channel: manifest.channel, ...embedded };
}

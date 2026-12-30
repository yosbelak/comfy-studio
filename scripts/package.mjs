// Assembles release/ComfyUI-Studio (a ComfyUI custom node that serves dist/ at /studio/) and zips it.
// Run through `npm run package`, which builds dist/ first.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const pyVersion = readFileSync(path.join(root, 'package', 'pyproject.toml'), 'utf8').match(/^version = "(.+)"/m)?.[1];
if (pyVersion !== version) throw new Error(`package.json is ${version} but package/pyproject.toml is ${pyVersion}; bump both.`);
if (!existsSync(path.join(root, 'dist', 'index.html'))) throw new Error('dist/ is missing: run `npm run build` first.');

const releaseDir = path.join(root, 'release');
const out = path.join(releaseDir, 'ComfyUI-Studio');
const zip = path.join(releaseDir, `ComfyUI-Studio-v${version}.zip`);
rmSync(out, { recursive: true, force: true });
rmSync(zip, { force: true });

cpSync(path.join(root, 'package'), out, { recursive: true, filter: (src) => !src.includes('__pycache__') });
cpSync(path.join(root, 'dist'), path.join(out, 'dist'), { recursive: true });

// Windows 10+ ships bsdtar, which writes zip with -a (call it by path: Git Bash's GNU tar can't); elsewhere use zip
const zipName = path.basename(zip);
if (process.platform === 'win32') {
  execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-cf', zipName, 'ComfyUI-Studio'], { cwd: releaseDir, stdio: 'inherit' });
} else {
  execFileSync('zip', ['-qr', zipName, 'ComfyUI-Studio'], { cwd: releaseDir, stdio: 'inherit' });
}
console.log(`Packaged ${path.relative(root, zip)}`);

// Mirror into sibling ../ComfyUI/custom_nodes/ComfyUI-Studio when present (preserving Syncthing .stfolder / .stignore)
const localNode = path.resolve(root, '..', 'ComfyUI', 'custom_nodes', 'ComfyUI-Studio');
if (existsSync(localNode)) {
  rmSync(path.join(localNode, 'dist'), { recursive: true, force: true });
  cpSync(out, localNode, { recursive: true });
  console.log(`Synced build to ${localNode}`);
}

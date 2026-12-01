// Copies the browser dependencies from node_modules into public/vendor, so the
// site is plain static files with no bundler. Run after `npm ci`.
import { cpSync, rmSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const vendor = new URL('public/vendor/', root);
const skip = /\.(d\.ts|map|md)$/;

const copy = (from, to) => cpSync(new URL(`node_modules/${from}`, root), new URL(to, vendor), {
  recursive: true,
  filter: (path) => !skip.test(path),
});

rmSync(vendor, { recursive: true, force: true });
copy('fflate/esm/browser.js', 'fflate.js');
copy('fflate/LICENSE', 'fflate.LICENSE');
// Each codec loads its .wasm file from next to its own script.
copy('@jsquash/jpeg', 'jsquash/jpeg');
copy('@jsquash/png', 'jsquash/png');

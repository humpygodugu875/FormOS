import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceWasmDir = resolve(rootDir, 'node_modules/@mediapipe/tasks-vision/wasm');
const targetWasmDir = resolve(rootDir, 'public/wasm');

if (!existsSync(sourceWasmDir)) {
  console.error(`[sync-mediapipe-wasm] Missing source directory: ${sourceWasmDir}`);
  process.exit(1);
}

mkdirSync(targetWasmDir, { recursive: true });
cpSync(sourceWasmDir, targetWasmDir, { recursive: true, force: true });
console.log(`[sync-mediapipe-wasm] Synced MediaPipe WASM assets to ${targetWasmDir}`);

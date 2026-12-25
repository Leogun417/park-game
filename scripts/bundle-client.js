'use strict';

/**
 * 零运行时依赖的前端 ES Module 打包脚本（复用 devDependencies 中的 typescript）：
 * 将 public/app.js 及其引用的全部 public/generated/*.js 打包为单文件 public/generated/app.bundle.js，
 * 把首屏 24 个串行/瀑布流 JS 请求压为 1 个请求（配合 gzip 后仅约 35 KB）。
 */

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const ENTRY_FILE = path.join(PUBLIC_DIR, 'app.js');
const OUT_FILE = path.join(PUBLIC_DIR, 'generated', 'app.bundle.js');

function toModuleId(absPath) {
  return '/' + path.relative(PUBLIC_DIR, absPath).replace(/\\/g, '/');
}

const modules = new Map();

function collect(absPath) {
  const normalized = path.normalize(absPath);
  const id = toModuleId(normalized);
  if (modules.has(id)) return;
  const source = fs.readFileSync(normalized, 'utf8');
  const pre = ts.preProcessFile(source, true, true);
  modules.set(id, null);

  for (const imp of pre.importedFiles) {
    if (!imp.fileName.startsWith('.')) {
      throw new Error(`前端模块禁止非相对路径导入：${id} -> ${imp.fileName}`);
    }
    const depPath = path.resolve(path.dirname(normalized), imp.fileName);
    collect(depPath);
  }

  const transpiled = ts.transpileModule(source, {
    fileName: id,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      strict: false,
      esModuleInterop: false
    }
  }).outputText;

  modules.set(id, transpiled);
}

collect(ENTRY_FILE);

const parts = [
  '(function(){',
  '"use strict";',
  'const __modules={};'
];

for (const [id, code] of modules) {
  parts.push(`__modules[${JSON.stringify(id)}]=function(exports,require,module){\n${code}\n};`);
}

parts.push(
  'const __cache={};',
  'function __require(fromDir,rel){',
  '  const id=new URL(rel,"http://b"+fromDir).pathname;',
  '  if(__cache[id])return __cache[id].exports;',
  '  const fn=__modules[id];',
  '  if(!fn)throw new Error("Missing bundled module: "+id);',
  '  const mod=__cache[id]={exports:{}};',
  '  const dir=id.slice(0,id.lastIndexOf("/")+1);',
  '  fn(mod.exports,r=>__require(dir,r),mod);',
  '  return mod.exports;',
  '}',
  '__require("/","/app.js");',
  '})();'
);

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, parts.join('\n'), 'utf8');
console.log(`已打包 ${modules.size} 个前端模块 -> ${path.relative(ROOT, OUT_FILE)} (${fs.statSync(OUT_FILE).size} bytes)`);

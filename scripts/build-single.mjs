// 把 src/ 與 public/ 合併成一個檔案 dist/worker.js。
// 部署用這個檔案；也可以整份複製，貼到 Cloudflare Workers 後台的程式碼編輯器。
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const MODULES = ['parser.js', 'rules.js', 'ai.js', 'schema.js', 'crawler.js'];
const PAGES = ['index.html', 'app.js', 'style.css', 'check.html', 'check.js'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

// 單一檔案裡所有東西放在同一層，所以拿掉 import 和 export（export default 保留）
const strip = (code) => code.replace(/^import [^\n]*\n/gm, '').replace(/^export (?!default)/gm, '');

const staticFiles = Object.fromEntries(
  PAGES.map((p) => [`/${p}`, { type: TYPES[path.extname(p)], body: read(`public/${p}`) }]),
);

let out = read('scripts/header.txt');
for (const m of MODULES) out += `// ==================== ${m} ====================\n${strip(read(`src/${m}`))}\n`;
out += `// ==================== 網頁（index.html / app.js / style.css）====================\nconst STATIC_FILES = ${JSON.stringify(staticFiles, null, 1)};\n\n`;
out += `// ==================== index.js ====================\n${strip(read('src/index.js'))}`;

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/worker.js'), out);
console.log(`dist/worker.js 已產生（${(out.length / 1024).toFixed(1)} KB）`);

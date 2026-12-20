const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'release', 'out']);
const SKIP_EXTS = new Set(['.png', '.ico', '.jpg', '.jpeg', '.webp', '.exe', '.dll', '.asar']);

const FORBIDDEN_FILENAMES = [
  /^credentials(\..*)?\.json$/i,
  /^client_secret.*\.json$/i,
  /^auth\.json$/i,
  /^\.env(\..*)?$/i,
];

const SECRET_PATTERNS = [
  { name: 'Google OAuth Client Secret', regex: /GOCSPX-[A-Za-z0-9_-]{20,}/ },
  { name: 'Google OAuth Access Token', regex: /ya29\.[A-Za-z0-9_-]{20,}/ },
  { name: 'Google OAuth Refresh Token', regex: /1\/\/[0-9A-Za-z_-]{30,}/ },
  { name: 'Private Key Block', regex: /-----BEGIN (RSA |EC )?PRIVATE KEY-----/ },
];

const issues = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full);

    if (entry.isDirectory()) {
      walk(full);
      continue;
    }

    for (const pat of FORBIDDEN_FILENAMES) {
      if (pat.test(entry.name)) {
        issues.push(`Forbidden secret file present in repo: ${rel}`);
      }
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (SKIP_EXTS.has(ext)) continue;

    // Don't scan this script's own regex literal definitions
    if (rel === path.join('scripts', 'security-audit.js')) continue;

    let content = '';
    try {
      content = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }

    for (const rule of SECRET_PATTERNS) {
      if (rule.regex.test(content)) {
        issues.push(`Potential ${rule.name} detected in ${rel}`);
      }
    }
  }
}

walk(ROOT);

// Verify critical Electron hardening flags remain enabled
const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
const requiredMainChecks = [
  ['contextIsolation: true', /contextIsolation:\s*true/],
  ['nodeIntegration: false', /nodeIntegration:\s*false/],
  ['sandbox: true', /sandbox:\s*true/],
  ['will-navigate guard', /on\(['"]will-navigate['"]/],
  ['permission handler deny', /setPermissionRequestHandler/],
  ['IPC sender validation', /assertTrustedSender/],
];
for (const [label, regex] of requiredMainChecks) {
  if (!regex.test(mainSrc)) {
    issues.push(`Missing Electron security control in src/main/main.js: ${label}`);
  }
}

// Verify CSP meta tag exists in renderer HTML
const htmlSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
if (!/http-equiv=["']Content-Security-Policy["']/i.test(htmlSrc)) {
  issues.push('Missing Content-Security-Policy meta tag in src/renderer/index.html');
}

// Verify .gitignore protects credentials
const gitignorePath = path.join(ROOT, '.gitignore');
if (!fs.existsSync(gitignorePath)) {
  issues.push('Missing .gitignore file');
} else {
  const gi = fs.readFileSync(gitignorePath, 'utf8');
  for (const requiredEntry of ['node_modules/', 'credentials.json', 'auth.json']) {
    if (!gi.includes(requiredEntry)) {
      issues.push(`.gitignore missing required entry: ${requiredEntry}`);
    }
  }
}

if (issues.length > 0) {
  console.error('SECURITY AUDIT FAILED:');
  for (const msg of issues) {
    console.error(`  - ${msg}`);
  }
  process.exit(1);
}

console.log('SECURITY_AUDIT_OK: No secrets detected and all Electron hardening checks passed.');

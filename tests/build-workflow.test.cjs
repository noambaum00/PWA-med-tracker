const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Android SDK setup overrides the obsolete tools package default', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'build-apk.yml'), 'utf8');
  assert.match(workflow, /uses: android-actions\/setup-android@v3\s+with:\s+packages: platform-tools\s*\n/);
});

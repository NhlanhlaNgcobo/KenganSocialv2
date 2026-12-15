import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UploadRegistry } from '../../src/services/upload-registry.js';

test('uploads still register after the OS empties the temp folder under a running server', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-test-'));
    try {
        const root = path.join(base, 'registry');
        const media = path.join(base, 'clip.mp4');
        fs.writeFileSync(media, 'x');
        const registry = new UploadRegistry(root, base);
        fs.rmSync(root, { recursive: true, force: true });
        registry.store('upload_1', media, 'owner');
        assert.equal(registry.get('upload_1', 'owner'), fs.realpathSync(media));
        assert.equal(registry.get('upload_1', 'someone-else'), null, 'still owner-scoped');
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});

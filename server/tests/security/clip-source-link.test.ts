import test from 'node:test';
import assert from 'node:assert/strict';

process.env.TOKEN_ENCRYPTION_KEY ||= 'test-only-key-0123456789abcdef0123456789';

test('clip source links: valid for that project only, until they expire, and not as a media link', async () => {
    const { signClipSourceUrl, validClipSourceSignature, validMediaSignature } = await import('../../src/services/media-links.js');
    const id = '0b9c2a4e-1f2d-4c3b-9a8e-123456789abc';
    const url = new URL(signClipSourceUrl(id, 60));
    const expires = url.searchParams.get('expires');
    const signature = url.searchParams.get('signature');
    assert.ok(url.pathname.endsWith(`/clip-source/${id}`));
    assert.equal(validClipSourceSignature(id, expires, signature), true);
    assert.equal(validClipSourceSignature('0b9c2a4e-1f2d-4c3b-9a8e-123456789abd', expires, signature), false, 'another project');
    assert.equal(validClipSourceSignature(id, String(Number(expires) + 60), signature), false, 'longer expiry');
    assert.equal(validClipSourceSignature(id, expires, signature, (Number(expires) + 1) * 1000), false, 'expired');
    assert.equal(validClipSourceSignature('../etc/passwd', expires, signature), false, 'not a project id');
    assert.equal(validMediaSignature(id, expires, signature), false, 'not usable as a media-v1 link');
});

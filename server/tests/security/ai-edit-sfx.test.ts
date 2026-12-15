import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'net';
import '../../src/config/firebase.js';
import { getAuth as firebaseAuth } from 'firebase-admin/auth';
import { db } from '../../src/utils/firestore';

const listen = async (app: express.Express) => {
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};
const close = async (server: import('http').Server) => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
};

test('sound effects: kinds are validated, the engine flag rolls back, and only WAVs from the video service are passed on', async () => {
    // Stand-in video service: a WAV for whoosh, a failure for pop, junk for impact.
    let pythonCalls = 0;
    const python = express();
    python.get('/sfx/:kind', (req, res) => {
        pythonCalls++;
        if (req.params.kind === 'whoosh') return res.type('audio/wav').send(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(60)]));
        if (req.params.kind === 'impact') return res.type('text/html').send('<html>not audio</html>');
        res.status(503).json({ error: 'SFX_ENGINE_OFF' });
    });
    const py = await listen(python);
    process.env.PYTHON_API_URL = py.base;
    delete process.env.AI_EDIT_SFX_ENGINE;
    const { default: aiEdit } = await import('../../src/routes/ai-edit');

    const auth = firebaseAuth();
    const verify = auth.verifyIdToken;
    const collection = db.collection;
    (auth as any).verifyIdToken = async (uid: string) => ({ uid });
    const workspace = { ownerId: 'owner', plan: 'creator', subscriptionStatus: 'active' };
    (db as any).collection = () => ({
        doc: (id: string) => ({
            id,
            get: async () => ({ id, exists: id === 'mine', data: () => workspace }),
            collection: () => ({ doc: () => ({ get: async () => ({ exists: false }) }) }),
        }),
        where: () => ({ limit: () => ({ get: async () => ({ empty: true, docs: [] }) }) }),
    });
    const app = express();
    app.use('/api/ai-edit', aiEdit);
    const api = await listen(app);
    const get = (kind: string, uid = 'owner') => fetch(`${api.base}/api/ai-edit/sfx/${kind}`, { headers: { Authorization: `Bearer ${uid}`, 'x-workspace-id': 'mine' } });

    try {
        assert.equal((await get('whoosh', 'stranger')).status, 403, 'outside the workspace');
        assert.equal((await get('laser')).status, 404);
        assert.equal((await get('..%2F..%2Fhealth')).status, 404);
        assert.equal(pythonCalls, 0, 'invalid kinds never reach the video service');

        const ok = await get('whoosh');
        assert.equal(ok.status, 200);
        assert.equal(ok.headers.get('content-type'), 'audio/wav');
        assert.equal(Buffer.from(await ok.arrayBuffer()).subarray(0, 4).toString(), 'RIFF');
        await get('whoosh');
        assert.equal(pythonCalls, 1, 'second request comes from the cache');

        assert.equal((await get('pop')).status, 503, 'engine off on the video service');
        assert.equal((await get('impact')).status, 503, 'non-WAV answers are not passed on');

        process.env.AI_EDIT_SFX_ENGINE = 'builtin';
        assert.equal((await get('whoosh')).status, 503, 'rollback flag turns the engine off');
    } finally {
        delete process.env.AI_EDIT_SFX_ENGINE;
        auth.verifyIdToken = verify;
        db.collection = collection;
        await close(api.server);
        await close(py.server);
    }
});

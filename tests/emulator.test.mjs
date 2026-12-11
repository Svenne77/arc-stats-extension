import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { adminDb, adminAuth, emulatorApi, fixtureId, makeGeneration, makeUser, projectId, refreshUser, request } from './fixtures.mjs';

test('Firebase Auth, Hosting, Functions and Firestore reputation', { timeout: 100_000 }, async t => {
  const [owner, voter, other, moderator, unverified] = await Promise.all([
    makeUser('Owner fixture'), makeUser('Voter fixture'), makeUser('Other fixture'),
    makeUser('Moderator fixture', { moderator: true }), makeUser('Unverified fixture', { verified: false }),
  ]);
  const target = owner.id;
  const body = { target, type: 'positive', reasons: ['friendly', 'communication'] };
  const call = async (endpoint, payload, user, status = 200) => {
    const result = await request(endpoint, payload, user);
    assert.equal(result.status, status, `${endpoint}: ${JSON.stringify(result.data)}`);
    return result.data;
  };

  await t.test('verified sessions persist through refresh and are bound to active accounts', async () => {
    assert.equal((await call('session', {}, voter)).id, voter.id);
    await call('session', {}, unverified, 401);
    await call('session', {}, null, 401);
    const refreshed = await refreshUser(voter);
    assert.equal((await call('session', {}, { idToken: refreshed.id_token })).id, voter.id);
    assert.equal((await call('leetify', { target })).state, 'unconfigured');
    assert.equal((await call('steam', { target })).state, 'unconfigured');
    assert.equal((await call('faceit', { target })).state, 'unconfigured');
  });

  await t.test('OpenID starts with Steam and rejects unverified exchanges', async () => {
    const challenge = makeGeneration();
    const extensionId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const start = await call('steam/start', { expectedId: voter.id, challenge, extensionId });
    const url = new URL(start.authorizationUrl);
    assert.equal(url.origin + url.pathname, 'https://steamcommunity.com/openid/login');
    assert.equal(url.searchParams.get('openid.return_to'),
      `https://demo-arc-stats.web.app/api/steam/callback?state=${start.state}`);
    const callback = await fetch(`${emulatorApi}/steam/callback?state=${start.state}`);
    assert.equal(callback.status, 401);
    await call('steam/exchange', { state: start.state, verifier: makeGeneration() }, null, 401);
  });

  await t.test('invalid reasons, self voting and client-provided authorship fail', async () => {
    await call('vote', body, owner, 403);
    await call('vote', body, null, 401);
    await call('vote', { ...body, reasons: ['toxic'] }, voter, 400);
    await call('vote', { ...body, voterId: other.id }, voter, 400);
    await call('vote', { ...body, positive: 300 }, voter, 400);
  });

  await t.test('concurrent votes and duplicate requests keep unique records and consistent totals', async () => {
    await Promise.all([
      call('vote', body, voter), call('vote', body, voter),
      call('vote', { target, type: 'negative', reasons: ['toxic'] }, other),
    ]);
    const summary = await call('summary', { target });
    assert.deepEqual([summary.positive, summary.negative, summary.total], [1, 1, 2]);
    assert.deepEqual(summary.positiveReasons, { communication: 1, friendly: 1 });
    assert.deepEqual(summary.negativeReasons, { toxic: 1 });
    assert.equal('items' in summary, false);
    assert.equal((await call('existing-vote', { target }, voter)).vote.voterId, voter.id);
    const entries = await call('feedback', { target, filter: 'negative' }, owner);
    assert.equal(entries.items.length, 1);
    assert.equal(entries.items[0].name, other.name);
    await call('feedback', { target }, voter, 403);
    await call('feedback', { target }, null, 401);
  });

  await t.test('extension usage counts distinct viewing accounts and removes deleted accounts', async () => {
    const account = await makeUser('Usage deletion fixture');
    const before = await call('public-stats', {});
    await call('record-usage', { target: account.id }, null, 400);
    await Promise.all([
      call('record-usage', { viewer: account.id }),
      call('record-usage', { viewer: account.id }),
    ]);
    assert.deepEqual(await call('public-stats', {}), { ...before, uniqueUsers: before.uniqueUsers + 1 });
    const marker = adminDb.collection('extensionUsers').doc(createHash('sha256')
      .update('arc-extension-user:' + account.id).digest('base64url'));
    assert.deepEqual(Object.keys((await marker.get()).data()), ['firstSeenAt']);
    await call('delete-account', {}, account, 202);
    for (let attempt = 0; attempt < 30 && (await marker.get()).exists; attempt++) await delay(250);
    assert.equal((await marker.get()).exists, false);
    assert.deepEqual(await call('public-stats', {}), before);
  });

  await t.test('Firestore rules permit only public summary and aggregate gets', async () => {
    const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
    const testEnv = await initializeTestEnvironment({ projectId, firestore: { host: '127.0.0.1', port: 8080, rules } });
    try {
      for (const context of [testEnv.unauthenticatedContext(), testEnv.authenticatedContext(owner.id),
        testEnv.authenticatedContext(voter.id), testEnv.authenticatedContext(moderator.id, { arcModerator: true })]) {
        const firestore = context.firestore();
        await assertSucceeds(getDoc(doc(firestore, 'reputations', target)));
        await assertFails(getDoc(doc(firestore, 'reputations', target, 'votes', voter.id)));
        await assertFails(getDoc(doc(firestore, 'users', voter.id)));
        await assertFails(getDoc(doc(firestore, 'extensionUsers', createHash('sha256')
          .update('arc-extension-user:' + voter.id).digest('base64url'))));
        await assertSucceeds(getDoc(doc(firestore, 'publicStats', 'usage')));
        await assertFails(setDoc(doc(firestore, 'publicStats', 'usage'), { uniqueUsers: 999 }));
        await assertFails(setDoc(doc(firestore, 'reputations', target), { total: 999 }));
        await assertFails(setDoc(doc(firestore, 'reputations', target, 'votes', voter.id), { type: 'positive' }));
      }
    } finally {
      await testEnv.cleanup();
    }
  });

  await t.test('report, review, edit and remove update the existing vote atomically', async () => {
    await call('report', { target, voter: other.id }, voter, 403);
    await call('report', { target, voter: other.id }, owner);
    await call('report', { target, voter: other.id }, owner);
    await call('moderation', {}, voter, 403);
    const report = (await call('moderation', {}, moderator)).items.find(item => item.targetId === target);
    assert.equal(report.vote.type, 'negative');
    await call('resolve-report', { reportId: report.id, action: 'remove' }, moderator);
    assert.equal((await call('summary', { target })).total, 1);
    const edit = await call('vote', { target, type: 'negative', reasons: ['noMic'] }, voter);
    assert.deepEqual([edit.summary.positive, edit.summary.negative, edit.summary.total], [0, 1, 1]);
    assert.deepEqual(edit.summary.positiveReasons, {});
    await call('remove-vote', { target }, voter);
    await call('remove-vote', { target }, voter);
    assert.equal((await call('summary', { target })).total, 0);
  });

  await t.test('private feedback is paginated with a stable cursor', async () => {
    const authors = await Promise.all(Array.from({ length: 14 }, (_, i) => makeUser(`Author fixture ${i + 1}`)));
    for (let i = 0; i < authors.length; i += 4) {
      await Promise.all(authors.slice(i, i + 4).map(author => call('vote', body, author)));
    }
    const page = await call('feedback', { target, filter: 'positive' }, owner);
    assert.equal(page.items.length, 12);
    assert.ok(page.cursor);
    const next = await call('feedback', { target, filter: 'positive', cursor: page.cursor }, owner);
    assert.equal(next.items.length, 2);
    assert.equal(new Set([...page.items, ...next.items].map(entry => entry.voterId)).size, 14);
    assert.equal(next.cursor, null);
  });

  await t.test('write limits apply across target profiles', async () => {
    const spammer = await makeUser('Rate-limit fixture');
    for (let i = 0; i < 8; i++) await call('vote', { ...body, target: fixtureId() }, spammer);
    await call('vote', { ...body, target: fixtureId() }, spammer, 429);
  });

  await t.test('public profile controls, Premium, and private bookmarks are scoped to Steam identities', async () => {
    assert.equal((await call('profile-extras', { target })).badge, 'member');
    await call('profile-settings', { target }, null, 401);
    await call('save-profile-settings', { target, settings: { openForTrading: true } }, null, 401);
    await call('save-profile-settings', { settings: { arcPremium: true } }, owner, 400);
    await call('save-profile-settings', { settings: { showStats: false } }, owner, 400);
    await call('save-profile-settings', { settings: { discord: 'a..b' } }, owner, 400);
    await call('save-profile-settings', { settings: {
      discord: '@Test_User', openForTrading: true, lookingForTeammates: true, showInventory: false,
    } }, owner);
    await adminDb.collection('users').doc(owner.id).update({ arcPremium: true });
    const visible = await call('profile-extras', { target });
    assert.equal(visible.discord, 'test_user');
    assert.equal(visible.openForTrading, true);
    assert.equal(visible.lookingForTeammates, true);
    assert.equal(visible.badge, 'premium');
    assert.equal((await call('inventory', { target })).state, 'hidden');
    assert.equal('generation' in visible, false);
    await call('save-profile-settings', { target, settings: { discord: 'different' } }, voter);
    assert.equal((await call('profile-extras', { target })).discord, 'test_user');
    await call('save-profile-settings', { settings: { showDiscord: false } }, owner);
    assert.equal((await call('profile-extras', { target })).discord, '');
    assert.equal((await call('profile-settings', {}, owner)).settings.discord, 'test_user');
    await call('set-bookmark', { target, saved: true, name: 'Owner bookmark' }, voter);
    await call('set-bookmark', { target, saved: true, name: 'Owner bookmark' }, voter);
    assert.deepEqual((await call('bookmarks', {}, voter)).items, [{ id: target, name: 'Owner bookmark' }]);
    assert.deepEqual((await call('bookmarks', {}, other)).items, []);
    await call('bookmarks', {}, null, 401);
    await call('set-bookmark', { bookmarkTarget: target, saved: false }, voter);
    assert.equal((await call('bookmark-status', { target }, voter)).saved, false);
  });

  await t.test('account deletion removes incoming and outgoing feedback', async () => {
    const subject = await makeUser('Deletion fixture');
    await call('vote', body, subject);
    await call('vote', { ...body, target: subject.id }, voter);
    await call('set-bookmark', { target, name: 'Deletion test bookmark', saved: true }, subject);
    await adminDb.collection('faceitElo').doc(subject.id).set({ points: [{ at: Date.now(), elo: 2000 }] });
    await call('delete-account', {}, subject, 202);
    const ref = adminDb.collection('users').doc(subject.id);
    for (let attempt = 0; attempt < 60 && (await ref.get()).exists; attempt++) await delay(500);
    assert.equal((await ref.get()).exists, false);
    assert.equal((await ref.collection('bookmarks').doc(target).get()).exists, false);
    assert.equal((await adminDb.collection('faceitElo').doc(subject.id).get()).exists, false);
    await assert.rejects(adminAuth.getUser(subject.id), error => error.code === 'auth/user-not-found');
    assert.equal((await call('summary', { target })).total, 14);
    assert.equal((await call('summary', { target: subject.id })).total, 0);
  });

  await t.test('provider adapters keep zeros, handle privacy and outages, and cache upstream rate limits', async sub => {
    process.env.GCLOUD_PROJECT = projectId;
    process.env.STEAM_API_KEY = 'test-fixture';
    process.env.LEETIFY_API_KEY = 'test-fixture';
    process.env.FACEIT_API_KEY = 'test-fixture';
    const { provider } = await import('../functions/providers.js');
    let responses = 0;
    const ok = data => Response.json(data);
    const id = fixtureId();
    const privateId = fixtureId();
    const limited = fixtureId();
    const activeFaceit = fixtureId();
    const leetifyRequests = [];
    const upstream = sub.mock.method(globalThis, 'fetch', async (input, request) => {
      responses++;
      const { hostname, pathname, searchParams } = new URL(input);
      if (hostname === 'api-public.cs-prod.leetify.com') {
        leetifyRequests.push([pathname, request.headers]);
        const player = searchParams.get('steam64_id');
        if (player === limited) return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
        if (player === privateId) return ok({ steam64_id: player, privacy_mode: 'private' });
        if (pathname === '/v3/profile') return ok({
          steam64_id: player, privacy_mode: 'public', stats: { reaction_time_ms: 540.1, preaim: 11.27 }, rating: { aim: 0 },
          total_matches: 1, winrate: 0, ranks: { premier: 0 }, recent_matches: [],
        });
        return ok([
          { stats: [{ steam64_id: player, total_kills: 2, total_deaths: 4, dpr: 0, total_hs_kills: 1, shots_fired: 160, shots_hit_foe: 24 }] },
          { stats: [{ steam64_id: player, total_kills: 8, total_deaths: 0, total_hs_kills: 1, shots_fired: 40, shots_hit_foe: 16 }] },
        ]);
      }
      if (hostname === 'api.steampowered.com') {
        if (pathname.includes('GetOwnedGames')) return ok({ response: { games: [{ appid: 730, playtime_forever: 0 }] } });
        if (pathname.includes('GetRecentlyPlayedGames')) return ok({ response: { games: [{ appid: 730, playtime_2weeks: 0 }] } });
        if (pathname.includes('GetPlayerSummaries')) return ok({ response: { players: [{ steamid: id, communityvisibilitystate: 3, timecreated: 1072291152 }] } });
        return ok({ playerstats: { stats: [{ name: 'total_kills', value: 0 }, { name: 'total_matches_played', value: 0 }] } });
      }
      if (searchParams.get('game_player_id') === activeFaceit) return ok({
        player_id: 'faceit-fixture-player', nickname: 'Fixture FACEIT', games: { cs2: { skill_level: 5, faceit_elo: 1170 } },
      });
      if (pathname.endsWith('/games/cs2/stats')) return ok({ items: [] });
      if (pathname.endsWith('/stats/cs2')) return ok({ lifetime: {
        'Utility Damage per Round': '6.88', 'Total 1v1 Wins': '42', 'Total 1v1 Count': '100',
        'Total 1v2 Wins': '34', 'Total 1v2 Count': '101', '1v2 Win Rate': '0.34',
      } });
      if (searchParams.get('game_player_id') === privateId) return new Response(null, { status: 404 });
      return new Response(null, { status: 503 });
    });
    try {
      const steam = await provider('steam', id);
      assert.deepEqual(Object.fromEntries(steam.metrics), {
        'Total playtime': '0 h', 'Last 2 weeks': '0 h', 'Recorded matches': 0, 'Account registration date': 'Dec 24, 2003',
      });
      assert.equal(steam.cs2, undefined);
      assert.deepEqual(upstream.mock.calls.map(call => new URL(call.arguments[0]).hostname), Array(4).fill('api.steampowered.com'));
      const leetify = await provider('leetify', id);
      assert.equal(Object.fromEntries(leetify.metrics)['Recent ADR'], 0);
      assert.deepEqual(leetify.metrics.slice(-5), [
        ['Time to damage', '540 ms'], ['Preaim', '11.3°'], ['Recent HS%', '20.0%'],
        ['Recent accuracy', '20.0%'], ['KAST', 'Unavailable'],
      ]);
      assert.deepEqual(leetifyRequests, [
        ['/v3/profile', { _leetify_key: 'test-fixture' }],
        ['/v3/profile/matches', { _leetify_key: 'test-fixture' }],
      ]);
      const previous = responses;
      assert.deepEqual(await provider('leetify', id), leetify);
      assert.equal(responses, previous);
      assert.equal((await provider('leetify', privateId)).state, 'private');
      assert.equal((await provider('faceit', privateId)).state, 'missing');
      assert.equal((await provider('faceit', id)).state, 'unavailable');
      const faceit = await provider('faceit', activeFaceit);
      assert.equal(faceit.noRecentMatches, true);
      assert.deepEqual(Object.fromEntries(faceit.metrics), {
        'UDR (utility damage per round)': 6.88, 'Clutch 1v1': '42.0%', 'Clutch 1v2': '33.7%',
      });
      assert.equal((await provider('leetify', limited)).state, 'rate_limited');
      const afterLimit = responses;
      assert.equal((await provider('leetify', fixtureId())).state, 'rate_limited');
      assert.equal(responses, afterLimit);
    } finally {
      upstream.mock.restore();
    }
  });

  await t.test('Elo history uses provider dates and peaks from before ARC observations', async sub => {
    const { eloHistory } = await import('../functions/elo-history.js');
    const id = fixtureId();
    const { faceitRecentStart } = await import('../functions/shared.js');
    const start = faceitRecentStart();
    const recent = new Date(start).toISOString().slice(0, 10);
    process.env.FACEIT_ANALYSER_API_KEY = 'disabled';
    assert.deepEqual(await eloHistory(id), { state: 'unconfigured', points: [] });
    process.env.FACEIT_ANALYSER_API_KEY = 'test-fixture';
    const upstream = sub.mock.method(globalThis, 'fetch', async input => {
      const { origin, pathname, searchParams } = new URL(input);
      assert.equal(origin, 'https://faceitanalyser.com');
      assert.equal(pathname, `/api/graph/${id}/cs2`);
      assert.deepEqual([...searchParams], [['key', 'test-fixture']]);
      return Response.json({ graph_data: { elo: {
        dates: ['2023-10-01', '2023-09-29', '2023-10-01', '2023-09-30', recent, recent, recent],
        // `max` is intentionally wrong. Peak Elo must be derived from the
        // dated observations, not provider chart metadata.
        values: [1480, 1230, 1460, null, 1505, 1477, 1527], indexes: [3, 1, 2, 0, 4, 5, 6], max: 9999,
      } } });
    });
    try {
      const result = await eloHistory(id);
      assert.equal(result.peak, 1527);
      assert.deepEqual(result.change14, { gained: 75, lost: 28, lastAt: start, lastElo: 1527 });
      assert.deepEqual(result.points.map(point => point.elo), [1230, 1460, 1480, 1505, 1477, 1527]);
      assert.equal(result.points[0].at, Date.parse('2023-09-29'));
      assert.deepEqual(result.daily, [
        { at: Date.parse('2023-09-29'), elo: 1230 },
        { at: Date.parse('2023-10-01'), elo: 1480 },
        { at: start, elo: 1527 },
      ]);
      assert.deepEqual(await eloHistory(id), result);
      assert.equal(upstream.mock.callCount(), 1);
    } finally { upstream.mock.restore(); }
  });

  await t.test('the sponsor feed returns only safe ad fields or a placeholder', async () => {
    const ref = adminDb.doc('publicConfig/sponsor');
    await ref.set({ active: false });
    assert.deepEqual(await call('sponsor', {}), { ad: null });
    const ad = { active: true, demo: true, title: 'Demo Sponsor', description: 'Example copy',
      buttonLabel: 'Learn more', buttonUrl: 'https://example.com/', adminNotes: 'Internal' };
    await ref.set({ ...ad, buttonUrl: 'javascript:alert(1)' });
    assert.deepEqual(await call('sponsor', {}), { ad: null });
    await ref.set(ad);
    assert.deepEqual((await call('sponsor', {})).ad, { title: ad.title, description: ad.description,
      buttonLabel: ad.buttonLabel, buttonUrl: ad.buttonUrl, logoUrl: null, demo: true });
  });

  await t.test('verified memberships get sequential IDs and consume a code once', async () => {
    const first = await makeUser('Member number fixture 1');
    const second = await makeUser('Member number fixture 2');
    const ids = await Promise.all([call('membership', {}, first), call('membership', {}, second)]);
    assert.deepEqual(ids.map(member => member.id).sort(), ['#0001', '#0002']);
    assert.ok(ids.every(member => member.beta && Number.isFinite(member.joinedAt)));
    const code = 'fixture-code-7d86d453';
    const hash = createHash('sha256').update(code).digest('base64url');
    const voucher = adminDb.collection('supporterCodes').doc(hash);
    await voucher.set({ active: true });
    await call('redeem-supporter', { code }, null, 401);
    const results = await Promise.all([request('redeem-supporter', { code }, first), request('redeem-supporter', { code }, second)]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 404]);
    assert.equal((await voucher.get()).exists, false);
    const winner = [first, second][results.findIndex(result => result.status === 200)];
    assert.equal((await call('profile-extras', { target: winner.id })).badge, 'premium');
    assert.equal((await call('profile-extras', { target: winner.id })).beta, true);
    assert.equal((await call('public-stats', {})).profilesAnalyzed, 1);
  });

  await t.test('public Steam inventory is paginated and valued with the CSFloat price list', async sub => {
    process.env.ARC_STEAM_INVENTORY_DAILY_REQUEST_LIMIT = '300';
    const { inventory } = await import('../functions/inventory.js');
    const target = fixtureId();
    const privateId = fixtureId();
    const emptyId = fixtureId();
    const partialId = fixtureId();
    const outageId = fixtureId();
    const priceRequests = [];
    let pagesRequested = 0;
    const upstream = sub.mock.method(globalThis, 'fetch', async (input, request) => {
      const { hostname, pathname, searchParams } = new URL(input);
      if (hostname === 'csfloat.com') {
        priceRequests.push({ pathname, method: request.method ?? 'GET', headers: request.headers });
        if (priceRequests.length === 1) return Response.json({}, { status: 503 });
        return Response.json([
          { market_hash_name: 'Knife', min_price: 11000, quantity: 3 },
          { market_hash_name: 'Knife', min_price: 10500, quantity: 1 },
          { market_hash_name: 'Case', min_price: 55, quantity: 250 },
          { market_hash_name: 'Unpriced badge', min_price: 600, quantity: 0 },
        ]);
      }
      pagesRequested++;
      const targetId = pathname.split('/')[2];
      if (targetId === privateId) {
        return Response.json({ error: 'You do not have permission to view this inventory' }, { status: 403 });
      }
      if (targetId === emptyId) return Response.json({ success: 1, total_inventory_count: 0 });
      if (targetId === outageId) return Response.json({
        success: 1, total_inventory_count: 2,
        assets: [{ assetid: '23', classid: '8', instanceid: '0', amount: '2' }],
        descriptions: [{ classid: '8', instanceid: '0', market_hash_name: 'Fresh case' }],
      });
      if (searchParams.get('start_assetid')) {
        if (targetId === partialId) return Response.json({}, { status: 503 });
        return Response.json({
          success: 1, total_inventory_count: 6,
          assets: [
            { assetid: '22', classid: '4', instanceid: '7', amount: '1' },
            { assetid: '23', classid: '5', instanceid: '0', amount: '2' },
          ],
          descriptions: [
            { classid: '4', instanceid: '7', market_hash_name: 'Knife' },
            { classid: '5', instanceid: '0', market_hash_name: 'Unpriced badge' },
          ],
        });
      }
      return Response.json({
        success: 1, total_inventory_count: 6, more_items: 1, last_assetid: '21',
        assets: [{ assetid: '21', classid: '4', instanceid: '0', amount: '3' }],
        descriptions: [{ classid: '4', instanceid: '0', market_hash_name: 'Case' }],
      });
    });
    try {
      const outage = await inventory(outageId);
      assert.equal(outage.state, 'price_unavailable');
      assert.equal(outage.count, 2);
      assert.equal(outage.totalCents, null);
      const value = await inventory(target);
      assert.equal(value.state, 'ok');
      assert.equal(value.count, 6);
      assert.equal(value.incomplete, false);
      assert.equal(value.pricedCount, 4);
      assert.equal(value.totalCents, 10665);
      assert.deepEqual(value.top.map(row => [row.name, row.quantity]), [['Knife', 1], ['Case', 3]]);
      assert.deepEqual(await inventory(target), value);
      assert.deepEqual(priceRequests, Array.from({ length: 2 }, () => ({
        pathname: '/api/v1/listings/price-list', method: 'GET', headers: undefined,
      })));
      assert.equal(pagesRequested, 3);
      assert.equal((await inventory(emptyId)).totalCents, 0);
      assert.equal((await inventory(privateId)).state, 'private');
      const partial = await inventory(partialId);
      assert.equal(partial.incomplete, true);
      assert.equal(partial.count, 6);
      assert.equal(partial.loadedCount, 3);
      assert.equal(partial.totalCents, 165);
      assert.equal(priceRequests.length, 2);
    } finally {
      upstream.mock.restore();
    }
  });
});

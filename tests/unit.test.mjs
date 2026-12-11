import test from 'node:test';
import assert from 'node:assert/strict';
import { applyVote, isSteamId, validReasons, safeHttps } from '../functions/shared.js';
import { profileRoute } from '../src/steam.js';

process.env.GCLOUD_PROJECT = 'demo-arc-stats';
const { assertionFields, OPENID, NS } = await import('../functions/openid.js');
const id = '76561198000001001';

test('Steam identifiers remain strings and routes are profile roots only', () => {
  assert.equal(isSteamId(id), true);
  assert.equal(isSteamId(Number(id)), false);
  assert.equal(isSteamId('76561197960265728'), false);
  assert.equal(isSteamId('76561202255233024'), false);
  assert.equal(profileRoute.test(`/profiles/${id}/`), true);
  assert.equal(profileRoute.test('/id/test-player'), true);
  assert.equal(profileRoute.test('/id/test-player/inventory'), false);
  assert.equal(safeHttps('https://steamcommunity.com.evil.example/profile', ['steamcommunity.com']), null);
});

test('reasons use the updated fixed catalog', () => {
  assert.equal(validReasons('positive', ['teamplayer', 'friendly', 'attitude']), true);
  for (const choices of [[], ['friendly', 'friendly'], ['toxic'], ['supportive'], ['__proto__'], ['friendly', 'attitude', 'playAgain', 'gameSense']]) {
    assert.equal(validReasons('positive', choices), false);
  }
});

test('aggregation replaces earlier reasons and deletes zero buckets', () => {
  const first = { type: 'positive', reasons: ['friendly', 'playAgain'] };
  const updated = { type: 'negative', reasons: ['noMic'] };
  const inserted = applyVote(id, null, null, first);
  assert.deepEqual(inserted.positiveReasons, { friendly: 1, playAgain: 1 });
  const edited = applyVote(id, inserted, first, updated);
  assert.deepEqual([edited.positive, edited.negative, edited.total], [0, 1, 1]);
  assert.deepEqual(edited.positiveReasons, {});
  assert.deepEqual(edited.negativeReasons, { noMic: 1 });
  const removed = applyVote(id, edited, updated, null);
  assert.equal(removed.total, 0);
  assert.deepEqual(removed.negativeReasons, {});
});

test('Steam assertions are bound to account, callback, signed fields and expiry', () => {
  const returnTo = 'https://arc.example/api/steam/callback?state=test';
  const expectedId = id;
  const claim = `https://steamcommunity.com/openid/id/${expectedId}`;
  const now = Date.now();
  const fields = {
    'openid.ns': NS, 'openid.mode': 'id_res', 'openid.op_endpoint': OPENID,
    'openid.return_to': returnTo, 'openid.claimed_id': claim, 'openid.identity': claim,
    'openid.response_nonce': new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Ztest'),
    'openid.assoc_handle': 'handle', 'openid.sig': 'signature',
    'openid.signed': 'op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
  };
  const flow = { returnTo, expectedId };
  assert.equal(assertionFields(fields, flow, now).params.get('openid.mode'), 'check_authentication');
  for (const patch of [
    { 'openid.identity': `${claim}9` }, { 'openid.return_to': returnTo + 'different' },
    { 'openid.op_endpoint': 'https://another.example/openid' }, { 'openid.signed': 'identity' },
    { 'openid.claimed_id': [claim, claim] }, { 'openid.response_nonce': '2000-01-01T00:00:00Ztest' },
  ]) {
    assert.throws(() => assertionFields({ ...fields, ...patch }, flow, now), /steam_verification_mismatch/);
  }
});

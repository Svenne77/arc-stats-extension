import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { onRequest } from 'firebase-functions/v2/https';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions';
import { beginOpenId, exchangeOpenId, finishOpenId } from './openid.js';
import {
  changeVote, deleteAccount, existingVote, feedback, listReports, report, requestDeletion, resolveReport, summary,
} from './reputation.js';
import {
  eloHistoryKey, extensionProxyKey, faceitKey, getAccount, HttpError, identity, leetifyKey, requireId, steamKey,
} from './platform.js';
import { provider } from './providers.js';
import { eloHistory } from './elo-history.js';
import { inventory, inventoryPrices } from './inventory.js';
import { activeSponsor } from './sponsor.js';
export { arcSupporterCheckout } from './supporter-checkout.js';
import { membership, redeemSupporter } from './membership.js';
import { publicUsage, recordExtensionUse } from './extension-usage.js';
import { bookmarkStatus, listBookmarks, profileExtras, profileSettings, saveProfileSettings, setBookmark } from './profile-tools.js';

function verifiedClientIp(req) {
  const timestamp = req.get('x-arc-proxy-timestamp');
  const signature = req.get('x-arc-proxy-signature');
  const clientIp = req.get('x-arc-client-ip');
  if (!timestamp && !signature && !clientIp) return null;

  if (process.env.FUNCTIONS_EMULATOR === 'true') return clientIp ?? req.ip;
  const timestampNumber = Number(timestamp);
  if (!/^\d{13}$/.test(timestamp ?? '') || Math.abs(Date.now() - timestampNumber) > 120_000 ||
      !/^[a-f\d]{64}$/i.test(signature ?? '') ||
      !(clientIp === 'unknown' || isIP(clientIp ?? '') !== 0)) {
    throw new HttpError(401, 'invalid_proxy_signature');
  }

  const bodyHash = createHash('sha256').update(req.rawBody ?? Buffer.alloc(0)).digest('hex');
  const message = [req.method, req.path, timestamp, bodyHash, clientIp].join('\n');
  const expected = createHmac('sha256', extensionProxyKey.value()).update(message).digest();
  const actual = Buffer.from(signature, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new HttpError(401, 'invalid_proxy_signature');
  }
  return clientIp;
}

export const arc = onRequest({
  region: 'europe-west1', maxInstances: 8, timeoutSeconds: 30,
  secrets: [steamKey, leetifyKey, faceitKey, eloHistoryKey, extensionProxyKey],
}, async (req, res) => {
  const path = req.path.replace(/^\/api\//, '/');
  const isCallback = path === '/steam/callback';
  res.set({
    'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  });
  try {
    const clientIp = isCallback && req.method === 'GET' ? null : verifiedClientIp(req) ?? req.ip;
    if (isCallback && req.method === 'GET') {
      res.redirect(303, await finishOpenId(req.query));
      return;
    }
    if (req.method !== 'POST' || !req.is('application/json')) throw new HttpError(405, 'method_not_allowed');
    const maxBody = path === '/inventory-prices' ? 1_000_000 : 4096;
    if (req.rawBody?.length > maxBody || req.body === null || typeof req.body !== 'object' ||
        Array.isArray(req.body)) throw new HttpError(400, 'invalid_request');
    const body = req.body;
    if (path === '/public-stats') return res.json(await publicUsage());
    if (path === '/record-usage') return res.json(await recordExtensionUse(requireId(body.viewer), clientIp));
    if (path === '/steam/start') return res.json(await beginOpenId(body, clientIp));
    if (path === '/steam/exchange') return res.json(await exchangeOpenId(body));
    if (path === '/summary') return res.json(await summary(requireId(body.target)));
    if (path === '/sponsor') return res.json(await activeSponsor());
    if (path === '/profile-extras') return res.json(await profileExtras(requireId(body.target)));
    if (path === '/inventory') return res.json(await inventory(requireId(body.target)));
    if (path === '/inventory-prices') return res.json(await inventoryPrices(requireId(body.target), body.items, clientIp));
    if (path === '/faceit-history') return res.json(await eloHistory(requireId(body.target)));
    if (['/steam', '/leetify', '/faceit'].includes(path)) {
      return res.json(await provider(path.slice(1), requireId(body.target)));
    }
    const knownPrivate = ['/session', '/existing-vote', '/vote', '/remove-vote', '/feedback', '/report',
      '/moderation', '/resolve-report', '/delete-account', '/profile-settings', '/save-profile-settings',
      '/bookmark-status', '/set-bookmark', '/bookmarks', '/membership', '/redeem-supporter'];
    if (!knownPrivate.includes(path)) throw new HttpError(404, 'not_found');
    const viewer = await identity(req);
    if (path === '/membership') return res.json(await membership(viewer));
    if (path === '/redeem-supporter') return res.json(await redeemSupporter(viewer, body.code));
    if (path === '/session') {
      await getAccount(viewer);
      return res.json({ id: viewer.id, moderator: viewer.moderator });
    }
    if (path === '/delete-account') return res.status(202).json(await requestDeletion(viewer));
    if (path === '/profile-settings') return res.json(await profileSettings(viewer));
    if (path === '/save-profile-settings') return res.json(await saveProfileSettings(viewer, body.settings));
    if (path === '/bookmarks') return res.json(await listBookmarks(viewer));
    if (path === '/bookmark-status') return res.json(await bookmarkStatus(viewer, requireId(body.target)));
    if (path === '/set-bookmark') return res.json(await setBookmark(viewer, body));
    if (path === '/moderation') return res.json(await listReports(viewer));
    if (path === '/resolve-report') return res.json(await resolveReport(body.reportId, body.action, viewer));
    const { target: id, ...input } = body;
    const target = requireId(id);
    if (path === '/existing-vote') return res.json(await existingVote(target, viewer));
    if (path === '/vote' || path === '/remove-vote') {
      return res.json(await changeVote(target, viewer, input, path === '/remove-vote'));
    }
    if (path === '/feedback') return res.json(await feedback(target, viewer, body.filter ?? 'all', body.cursor));
    return res.json(await report(target, body.voter, viewer));
  } catch (error) {
    const known = error instanceof HttpError;
    if (!known) logger.error('ARC request failed', { operation: path.split('/').slice(0, 3).join('/'), code: error.code ?? error.name });
    const status = known ? error.status : 503;
    if (isCallback) {
      res.status(status).type('text').send('Steam verification could not be completed. Close this window and return to the Steam profile.');
    } else {
      res.status(status).json({ error: known ? error.code : 'temporarily_unavailable' });
    }
  }
});

export const eraseAccount = onDocumentCreated({
  document: 'deletionJobs/{id}', region: 'europe-west1', retry: true, timeoutSeconds: 540,
}, event => deleteAccount(event.params.id, event.data.data()));

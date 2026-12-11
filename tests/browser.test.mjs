import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { adminDb, fixtureId, makeUser, request } from './fixtures.mjs';

const steam = 'https://steamcommunity.com';
const out = resolve('test-results');
const extensionPath = resolve('dist/emulator');
const webApi = 'http://localhost:5000/api';

const buttonLook = node => {
  const css = getComputedStyle(node);
  return [css.backgroundColor, css.backgroundImage, css.borderRadius, css.backdropFilter,
    css.fontFamily, css.fontSize, css.fontWeight, css.lineHeight, css.color, css.padding];
};

async function browser(t) {
  const profile = await mkdtemp(join(tmpdir(), 'arc-stats-browser-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, viewport: { width: 1200, height: 900 },
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  t.after(async () => {
    await context.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
  await mkdir(out, { recursive: true });
  return { context, worker };
}

function fixtureProfile({ active, target, vanity, theme = 'DefaultTheme', layout = 'native' }) {
  const contrast = theme === 'GameProfileTheme' ? 'transparent' : 'rgba(43,45,68,.93)';
  const warm = theme === 'GameProfileTheme' ? 'transparent' : 'rgba(115,173,184,.247)';
  const slot = layout === 'private' ? '<div class="profile_private_info">Private profile</div>'
    : `<div class="profile_leftcol">${layout === 'native' ? '<div class="profile_customization_area">' +
      '<div class="profile_customization"><div class="profile_customization_header">Favorite Game</div></div>' +
      '<div class="profile_customization"><div class="profile_customization_header">Item Showcase</div></div></div>'
      : '<div class="profile_comment_area">Comments</div>'}</div>`;
  const url = `${steam}/${vanity ? 'id/' + vanity : 'profiles/' + target}`;
  return `<!doctype html><meta charset="utf-8"><title>Steam fixture</title><style>
    body { font: 14px Arial, sans-serif; background: #08090d; color: #ddd; }
    .profile_page { --color-showcase-header: ${contrast}; --gradient-showcase-header-left: ${warm};
      --gradient-background: ${contrast}; max-width: 652px; margin: auto; }
    .profile_customization { background: rgba(0,0,0,.3); backdrop-filter: blur(20px); margin-bottom: 12px; }
    .profile_customization_header { color: white; padding: 10px; min-height: 20px;
      background: linear-gradient(90deg, var(--gradient-showcase-header-left), var(--color-showcase-header) 90%); }
    .persona_name { width: min(430px, 100%); overflow: hidden; white-space: nowrap; font-size: 24px; padding-block: 4px; }
    </style>
    <div id="global_header">${active ? `<span id="account_pulldown">${active.name}</span>` : '<a href="/login">Sign in</a>'}</div>
    <div class="profile_page ${theme}"><div class="profile_header"><div class="persona_name"><span class="actual_persona_name">Fixture player</span></div></div>${slot}</div>
    <script>var g_steamID = "${active?.id ?? ''}";
    var g_rgProfileData = ${JSON.stringify({ url, steamid: target, personaname: 'Fixture target' })};</script>`;
}

function captureEmulator(context) {
  const responses = [];
  context.on('response', response => {
    if (response.url().startsWith(webApi)) responses.push([new URL(response.url()).pathname, response.status()]);
  });
  return responses;
}

test('unpacked MV3 extension with synthetic Steam accounts and the Firebase emulators', { timeout: 90_000 }, async t => {
  const accounts = await Promise.all([makeUser('Browser fixture owner'), makeUser('Browser fixture voter')]);
  const [owner, voter] = accounts;
  const target = owner.id;
  const sponsorConfig = adminDb.doc('publicConfig/sponsor');
  await sponsorConfig.set({ active: true, demo: true, title: 'Demo Sponsor', description: 'Try ARC Stats',
    buttonLabel: 'Learn more', buttonUrl: 'https://example.com/' });
  const { context, worker } = await browser(t);
  const responses = captureEmulator(context);
  const errors = [];
  const verificationStarts = [];
  const usageViewers = [];
  context.on('request', request => {
    if (request.url() === webApi + '/record-usage') usageViewers.push(request.postDataJSON().viewer);
  });
  let active = voter;
  const now = Date.now();
  const listings = [
    ['Knife fixture', 26000, 1], ['Rifle fixture', 9525, 1], ['Pistol fixture', 4000, 1],
    ['Sticker fixture', 1700, 2], ['Case fixture', 125, 1], ['Unpriced fixture', null, 2],
  ];
  await context.addCookies([{ name: 'browserTest', value: 'ignored', url: steam }]);
  await context.route(`${webApi}/steam/start`, route => {
    verificationStarts.push(route.request().postDataJSON().expectedId);
    return route.fulfill({ json: { authorizationUrl: `${steam}/openid/login`, state: 'fixture' } });
  });
  await context.route(`${webApi}/{inventory,inventory-prices,faceit,faceit-history,steam,leetify}`, route => {
    if (route.request().postDataJSON().target !== target) return route.continue();
    const operation = new URL(route.request().url()).pathname.split('/').at(-1);
    if (operation === 'inventory-prices') {
      assert.deepEqual(route.request().postDataJSON().items, listings.map(([name]) => name));
      return route.fulfill({ json: { state: 'ok',
        prices: listings.filter(([, cents]) => cents !== null).map(([name, cents]) => [name, cents]),
      } });
    }
    return route.fulfill({ json: {
      inventory: { state: 'rate_limited' },
      steam: { state: 'ok', metrics: [['Total playtime', '123 h']], cs2: {
        level: 18, xp: 3388, xpToNext: 1612, xpPerLevel: 5000, premierRating: 16200,
        commendations: { friendly: 12, teacher: 0, leader: null },
      } },
      leetify: { state: 'ok', metrics: [['Premier Rating', 15000]], competitive: [['mirage', 10]], wingman: 12,
        link: 'https://leetify.com/app/profile/' + target },
      faceit: { state: 'ok', name: 'Fixture FACEIT', level: 8, elo: 1640, link: 'https://www.faceit.com/en/players/FixtureFACEIT',
        progress: { current: 1640, from: 1531, next: 1751 }, metrics: [['Matches', 39], ['UDR (utility damage per round)', 6.88], ['Clutch 1v1', '42%'], ['Clutch 1v2', '34%']] },
      'faceit-history': { state: 'ok', peak: 2010,
        change14: { gained: 75, lost: 28, lastElo: 1640, lastAt: now }, daily: [1510, 1550, 2010, 1580, 1640].map((elo, index) => ({
        elo, at: new Date(now).setUTCHours(0, 0, 0, 0) - [30, 15, 4, 2, 0][index] * 86_400_000,
      })) },
    }[operation] });
  });
  await adminDb.collection('users').doc(owner.id).update({ arcPremium: true, memberNumber: 1 });
  await context.route(`${steam}/**`, async route => {
    const url = new URL(route.request().url());
    if (url.pathname === `/inventory/${target}/730/2`) {
      assert.equal((await route.request().allHeaders()).cookie, undefined);
      return route.fulfill({ json: {
        success: 1, total_inventory_count: 8,
        assets: listings.map(([, , quantity], idx) => ({ assetid: String(idx), classid: String(idx), amount: String(quantity) })),
        descriptions: listings.map(([name], idx) => ({ classid: String(idx), market_hash_name: name })),
      } });
    }
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: fixtureProfile({ active, target }) });
    }
    if (url.pathname === '/id/browser-fixture') {
      return route.fulfill({ contentType: 'text/html', body: fixtureProfile({ active, target, vanity: 'browser-fixture', theme: 'GameProfileTheme' }) });
    }
    if (url.pathname === `/id/without-showcases`) {
      return route.fulfill({ contentType: 'text/html', body: fixtureProfile({ active, target, vanity: 'without-showcases', layout: 'empty' }) });
    }
    if (url.pathname === `/profiles/${target}/private-fixture`) return route.fulfill({ body: 'Unrelated Steam subpage' });
    if (url.pathname.startsWith('/profiles/')) {
      const id = url.pathname.split('/')[2];
      return route.fulfill({ contentType: 'text/html', body: fixtureProfile({
        active, target: id, layout: target === id ? 'native' : 'private',
      }) });
    }
    return route.fulfill({ status: 404, body: '' });
  });

  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const arc = page.locator('#arc-stats');
  const positive = page.getByRole('button', { name: /Positive reputation,/ });
  const negative = page.getByRole('button', { name: /Negative reputation,/ });
  const seedSession = account => worker.evaluate(({ id, idToken, refreshToken }) =>
    chrome.storage.local.set({ arcVerifiedSession: { id, token: idToken, refresh: refreshToken, expires: Date.now() + 4000 } }),
  { id: account.id, idToken: account.idToken, refreshToken: account.refreshToken });
  const usageRecorded = context.waitForEvent('response', response => response.url() === webApi + '/record-usage' && response.ok());
  await Promise.all([
    page.waitForResponse(response => response.url() === `${steam}/`),
    page.goto(`${steam}/profiles/${target}`),
  ]);
  await usageRecorded;
  assert.deepEqual(usageViewers, [voter.id]);
  assert.notEqual(voter.id, target);
  await arc.waitFor();
  await positive.getByText('0').waitFor();
  const sponsor = page.getByRole('region', { name: 'Arc Sponsor' });
  await sponsor.getByRole('heading', { name: 'Demo Sponsor' }).waitFor();
  const sponsorAction = sponsor.getByRole('link', { name: 'Visit Arc Stats' });
  assert.equal(await sponsorAction.getAttribute('href'), 'https://arcstatistics.xyz/');
  await sponsor.getByText('Try Arc Stats', { exact: true }).waitFor();
  const headerButton = arc.locator('.arc-voting .arc-steam-button');
  const reference = await headerButton.evaluate(buttonLook);
  assert.equal(reference[1], 'none');
  assert.deepEqual(await sponsorAction.evaluate(buttonLook), reference);
  assert.equal(await arc.evaluate(node => node.nextElementSibling?.id), 'arc-sponsor');
  assert.equal(await page.locator('.profile_customization_area > :first-child').getAttribute('id'), 'arc-stats');
  assert.equal(await arc.count(), 1);
  await arc.evaluate(node => node.remove());
  await arc.waitFor();
  assert.equal(await arc.count(), 1);
  assert.equal(await page.getByRole('tab', { name: 'Leetify' }).getAttribute('aria-selected'), 'true');
  await page.getByText('Wingman', { exact: true }).waitFor();
  for (const [tab, panel] of [['CS2 Stats', 'steam'], ['FACEIT', 'faceit'], ['Reputation', 'reputation']]) {
    await page.getByRole('tab', { name: tab }).click();
    assert.equal(await page.locator(`#arc-panel-${panel}`).isVisible(), true);
  }
  await seedSession(voter);
  const toolbar = page.locator('#arc-profile-tools');
  const faceitBadge = toolbar.getByRole('link', { name: /FACEIT level 8/ });
  await faceitBadge.waitFor();
  assert.equal(await faceitBadge.textContent(), '8');
  const faceitStyle = await faceitBadge.evaluate(node => {
    const badge = getComputedStyle(node);
    const ring = getComputedStyle(node, '::after');
    return { width: badge.width, height: badge.height, radius: badge.borderRadius, progress: ring.backgroundImage };
  });
  assert.equal(faceitStyle.width, faceitStyle.height);
  assert.equal(faceitStyle.radius, '50%');
  assert.match(faceitStyle.progress, /conic-gradient/);
  await faceitBadge.hover();
  const levelDetails = toolbar.getByRole('region', { name: 'FACEIT level details' });
  await levelDetails.getByText('Current level', { exact: true }).waitFor();
  assert.deepEqual((await levelDetails.locator('dd').allTextContents()).map(value => value.replace(/\D/g, '')), ['8', '1640', '111']);
  await page.keyboard.press('Escape');
  await levelDetails.waitFor({ state: 'hidden' });
  await toolbar.getByRole('button', { name: 'Beta', exact: true }).focus();
  const betaDetails = toolbar.getByRole('region', { name: 'Beta member' });
  await betaDetails.getByText('This user was one of the first 100 Arc Stats users.').waitFor();
  await page.keyboard.press('Escape');
  await betaDetails.waitFor({ state: 'hidden' });
  const supporterLogo = toolbar.getByRole('img', { name: 'ARC Supporter' });
  assert.match(await supporterLogo.getAttribute('src'), /\/arc-badge\.png$/);
  const supporterBox = toolbar.locator('.arc-member');
  assert.match(await supporterBox.getAttribute('class'), /arc-member-supporter/);
  const supporterBackground = await supporterBox.evaluate(node => getComputedStyle(node).backgroundColor);
  await supporterBox.hover();
  const memberDetails = toolbar.getByRole('region', { name: 'Arc Stats member' });
  await memberDetails.getByText('This user has Arc Stats installed.').waitFor();
  await page.keyboard.press('Escape');
  await memberDetails.waitFor({ state: 'hidden' });
  const inventory = toolbar.getByRole('button', { name: /Inventory.*430/ });
  await inventory.hover();
  const inventoryDetails = toolbar.getByRole('region', { name: 'CS2 inventory details' });
  await inventoryDetails.getByText('Knife fixture').waitFor();
  assert.equal(await inventoryDetails.locator('ol li').count(), 5);
  assert.equal(await inventoryDetails.getByText('8 items').count(), 1);
  await inventoryDetails.getByRole('link', { name: 'CSFloat' }).waitFor();
  assert.equal(await inventoryDetails.evaluate(node => getComputedStyle(node).borderRadius), '13px');
  await page.keyboard.press('Escape');
  await inventoryDetails.waitFor({ state: 'hidden' });
  await page.getByRole('tab', { name: 'CS2 Stats' }).click();
  const cs2 = page.getByRole('tabpanel', { name: 'CS2 Stats' });
  await cs2.getByText('Total playtime', { exact: true }).waitFor();
  assert.equal(await cs2.getByText(/CS2 profile rank|Commendations|Premier Rating/).count(), 0);
  assert.equal(await cs2.getByRole('link', { name: 'View on Leetify' }).count(), 0);
  assert.equal(await cs2.getByText('Wingman', { exact: true }).count(), 0);
  await page.getByRole('tab', { name: 'FACEIT' }).click();
  for (const window of ['All time', '30 matches', '5 matches']) {
    const control = page.getByRole('button', { name: window, exact: true });
    assert.deepEqual(await control.evaluate(buttonLook), reference);
  }
  assert.deepEqual(await page.getByRole('link', { name: 'View on FACEIT' }).evaluate(buttonLook), reference);
  const faceit = page.getByRole('tabpanel', { name: 'FACEIT' });
  for (const label of ['Matches', 'UDR (utility damage per round)', 'Clutch 1v1', 'Clutch 1v2']) {
    await faceit.getByText(label, { exact: true }).waitFor();
  }
  await faceit.getByRole('progressbar', { name: 'Progress towards next FACEIT level', exact: true }).waitFor();
  const peak = faceit.getByText(/^Peak Elo:/);
  await peak.waitFor();
  await faceit.getByText('14d +47 Elo (+75 / -28)', { exact: true }).waitFor();
  assert.equal((await peak.textContent()).replace(/[^\d]/g, ''), '2010');
  const chart = faceit.locator('.arc-elo-chart');
  await chart.getByRole('heading', { name: 'Daily FACEIT Elo' }).waitFor();
  const day = chart.getByRole('slider', { name: 'Daily FACEIT Elo date' });
  assert.equal(await day.getAttribute('aria-valuemax'), '4');
  assert.match(await day.getAttribute('aria-valuetext'), /1,640 Elo · \+60 vs previous recorded day/);
  const currentLevel = chart.getByRole('img', { name: /Selected day FACEIT level/ });
  const nextLevel = chart.getByRole('img', { name: /Next FACEIT level/ });
  assert.equal(await currentLevel.getAttribute('alt'), 'Selected day FACEIT level 8');
  assert.equal(await nextLevel.getAttribute('alt'), 'Next FACEIT level 9');
  await chart.getByText('111 Elo to level 9', { exact: true }).waitFor();
  const levelProgress = chart.getByRole('progressbar', { name: 'FACEIT level progress on selected day' });
  assert.equal(await chart.locator('input[type="range"]').count(), 0);
  assert.equal(await chart.getByRole('progressbar').count(), 1);
  assert.equal(await levelProgress.getAttribute('value'), '109');
  for (const [image, level] of [[currentLevel, 8], [nextLevel, 9]]) {
    assert.ok((await image.getAttribute('src')).endsWith('/faceit-level-' + level + '.png'));
    await image.evaluate(node => node.decode());
    const badge = await image.boundingBox();
    const bar = await levelProgress.boundingBox();
    assert.ok(Math.abs((badge.y + badge.height / 2) - (bar.y + bar.height / 2)) < 1);
  }
  await day.press('ArrowLeft');
  assert.match(await day.getAttribute('aria-valuetext'), /1,580 Elo · -430 vs previous recorded day/);
  await day.press('ArrowLeft');
  assert.equal(await currentLevel.getAttribute('alt'), 'Selected day FACEIT level 10');
  assert.equal(await levelProgress.getAttribute('value'), '1');
  await nextLevel.waitFor({ state: 'hidden' });
  await chart.getByText('Maximum FACEIT level', { exact: true }).waitFor();
  await day.press('Home');
  assert.match(await day.getAttribute('aria-valuetext'), /1,510 Elo$/);
  assert.equal(await currentLevel.getAttribute('alt'), 'Selected day FACEIT level 7');
  assert.equal(await nextLevel.getAttribute('alt'), 'Next FACEIT level 8');
  await chart.getByText('21 Elo to level 8', { exact: true }).waitFor();
  await day.press('End');
  await chart.screenshot({ path: join(out, 'fixture-daily-faceit-elo.png') });
  await inventory.hover();
  await page.screenshot({ path: join(out, 'fixture-profile-tools.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await toolbar.getByRole('button', { name: 'Bookmark profile', exact: true }).click();
  await toolbar.getByRole('button', { name: 'Remove profile bookmark', exact: true }).waitFor();
  assert.equal((await request('bookmarks', {}, voter)).data.items[0].id, target);
  assert.equal(await toolbar.getByRole('button', { name: 'ARC profile settings' }).count(), 0);
  await positive.click();
  assert.equal(await page.getByRole('button', { name: 'Positive', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Friendly', exact: true }).click();
  await page.getByRole('button', { name: 'Great teamplayer', exact: true }).click();
  await page.getByRole('button', { name: 'Calm under pressure', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Reliable player', exact: true }).isEnabled(), false);
  await page.getByRole('button', { name: 'Submit feedback' }).click();
  await page.getByRole('button', { name: 'Positive reputation, 1 vote' }).waitFor();
  await negative.click();
  await page.getByRole('button', { name: 'No microphone', exact: true }).click();
  await page.getByRole('button', { name: 'Update feedback' }).click();
  await page.getByRole('button', { name: 'Negative reputation, 1 vote' }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Negative reputation, 1 vote' }).waitFor();
  await negative.click();
  await page.getByRole('button', { name: 'Remove vote', exact: true }).click();
  await page.getByRole('button', { name: 'Negative reputation, 0 votes' }).waitFor();

  await request('vote', { target, type: 'positive', reasons: ['friendly'] }, voter);
  active = owner;
  await page.goto(`${steam}/id/browser-fixture`);
  const own = arc.getByRole('button', { name: 'My reputation', exact: true }).first();
  await own.waitFor();
  await page.waitForFunction(() => document.querySelector('#arc-stats .arc-voting .arc-count').textContent === '1');
  assert.equal(await positive.isEnabled(), false);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(500);
  assert.equal(await worker.evaluate(async () => Boolean((await chrome.storage.local.get('arcVerifiedSession')).arcVerifiedSession)), false);
  await request('save-profile-settings', { settings: { discord: 'private.fixture', showDiscord: false } }, owner);
  const settings = toolbar.getByRole('button', { name: 'ARC profile settings' });
  await settings.click();
  const preferences = page.getByRole('dialog', { name: 'ARC profile settings' });
  await preferences.getByText('Saving public settings uses your current Steam session.').waitFor();
  const settingsStyle = await preferences.evaluate(async node => {
    const [font] = await document.fonts.load('14px "ARC Teachers"');
    return { font: font?.status, radius: getComputedStyle(node).borderRadius };
  });
  assert.deepEqual(settingsStyle, { font: 'loaded', radius: '17px' });
  const discord = preferences.getByRole('textbox', { name: 'Discord username' });
  assert.equal(await discord.inputValue(), '');
  const saveSettings = preferences.getByRole('button', { name: 'Save settings' });
  await saveSettings.click();
  await preferences.getByText('No changes to save.').waitFor();
  assert.deepEqual(verificationStarts, []);
  await worker.evaluate(() => {
    globalThis.fixtureAuthAttempts = [];
    chrome.identity.launchWebAuthFlow = async options => {
      globalThis.fixtureAuthAttempts.push(options.interactive);
      throw new Error('Steam requires confirmation');
    };
  });
  await preferences.getByRole('checkbox', { name: 'Open for Trading' }).check();
  await preferences.getByRole('checkbox', { name: 'Looking for teammates' }).check();
  await saveSettings.click();
  await preferences.getByText('Steam did not verify this session automatically. This action is unavailable for this session.').waitFor();
  assert.deepEqual(verificationStarts, [target]);
  assert.deepEqual(await worker.evaluate(() => globalThis.fixtureAuthAttempts), [false]);
  await seedSession(owner);
  await saveSettings.click();
  await preferences.getByText('Profile settings saved.').waitFor();
  assert.deepEqual(verificationStarts, [target]);
  assert.equal(await discord.inputValue(), 'private.fixture');
  await discord.fill('arc.fixture');
  await preferences.getByRole('checkbox', { name: 'Show my Discord username' }).check();
  await saveSettings.click();
  await preferences.getByText('Profile settings saved.').waitFor();
  await request('set-bookmark', { target: voter.id, name: 'Bookmark fixture', saved: true }, owner);
  await page.screenshot({ path: join(out, 'fixture-profile-settings.png') });
  await preferences.getByRole('button', { name: 'Bookmarks' }).click();
  const savedLink = preferences.getByRole('link', { name: 'Bookmark fixture' });
  assert.equal(await savedLink.getAttribute('href'), `${steam}/profiles/${voter.id}`);
  await preferences.getByRole('button', { name: 'Remove bookmark for Bookmark fixture' }).click();
  await preferences.getByText('You have no bookmarks.').waitFor();
  await preferences.getByRole('button', { name: 'Profile', exact: true }).click();
  assert.equal(await preferences.getByRole('checkbox', { name: 'Show FACEIT level beside my name' }).count(), 0);
  assert.equal(await preferences.getByRole('checkbox', { name: 'Show my ARC badge' }).count(), 0);
  await preferences.getByRole('checkbox', { name: 'Show my CS2 inventory value' }).uncheck();
  await preferences.getByRole('button', { name: 'Save settings' }).click();
  await preferences.getByText('Profile settings saved.').waitFor();
  await preferences.getByRole('button', { name: 'Close profile settings' }).click();
  await preferences.waitFor({ state: 'hidden' });
  assert.equal(await toolbar.getByRole('link', { name: /FACEIT level 8/ }).count(), 1);
  assert.equal(await inventory.isVisible(), false);
  await toolbar.getByText('@arc.fixture').waitFor();
  await toolbar.getByText('Open for Trading').waitFor();
  await toolbar.getByText('Looking for teammates').waitFor();
  await page.getByRole('tab', { name: 'FACEIT' }).click();
  const gameFaceit = page.getByRole('tabpanel', { name: 'FACEIT' });
  const gameReference = await headerButton.evaluate(buttonLook);
  assert.deepEqual(await gameFaceit.getByRole('button', { name: 'All time' }).evaluate(buttonLook), gameReference);
  assert.deepEqual(await gameFaceit.getByRole('link', { name: 'View on FACEIT' }).evaluate(buttonLook), gameReference);
  await arc.screenshot({ path: join(out, 'fixture-game-faceit-buttons.png') });
  await page.getByRole('button', { name: '5 matches', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: '5 matches', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: '30 matches', exact: true }).click();
  await sponsor.waitFor({ state: 'hidden' });
  await page.getByText(/^Peak Elo:/).waitFor();
  await page.getByRole('tab', { name: 'Reputation' }).click();
  const ownInPanel = page.getByRole('tabpanel', { name: 'Reputation' }).getByRole('button', { name: 'My reputation' });
  assert.deepEqual(await ownInPanel.evaluate(buttonLook), gameReference);
  await ownInPanel.click();
  const modal = page.getByRole('dialog', { name: 'My reputation' });
  await modal.getByText('Browser fixture voter').waitFor();
  const author = modal.getByRole('link', { name: 'Browser fixture voter' });
  assert.equal(await author.getAttribute('href'), `${steam}/profiles/${voter.id}`);
  assert.equal(await author.getAttribute('target'), '_blank');
  await modal.getByRole('button', { name: 'Negative', exact: true }).click();
  await modal.getByText('No feedback matches this filter.').waitFor();
  await modal.getByRole('button', { name: 'Positive', exact: true }).click();
  await author.waitFor();
  await modal.getByRole('button', { name: 'Report feedback' }).click();
  await modal.getByRole('button', { name: 'Reported' }).waitFor();
  const gameGlass = await modal.evaluate(node => getComputedStyle(node).backgroundImage);
  await page.screenshot({ path: join(out, 'fixture-game-profile-modal.png') });
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  assert.equal(await ownInPanel.evaluate(node => node === document.activeElement), true);

  await page.goto(`${steam}/profiles/${target}`);
  await own.click();
  await modal.getByText('Browser fixture voter').waitFor();
  assert.notEqual(await modal.evaluate(node => getComputedStyle(node).backgroundImage), gameGlass);
  await page.screenshot({ path: join(out, 'fixture-default-profile-modal.png') });
  await page.mouse.click(15, 15);
  await modal.waitFor({ state: 'hidden' });
  await own.click();
  await modal.getByRole('button', { name: 'Close my reputation' }).click();
  await modal.waitFor({ state: 'hidden' });

  active = null;
  await adminDb.collection('users').doc(owner.id).update({ arcPremium: false });
  await sponsorConfig.update({ active: false });
  await page.reload();
  await sponsor.getByText('This could be your ad.').waitFor();
  const freeLogo = toolbar.getByRole('img', { name: 'ARC member' });
  assert.match(await freeLogo.getAttribute('src'), /\/arc-badge\.png$/);
  const freeBackground = await toolbar.locator('.arc-member').evaluate(node => getComputedStyle(node).backgroundColor);
  assert.notEqual(freeBackground, supporterBackground);
  await positive.waitFor();
  assert.equal(await positive.isEnabled(), false);
  assert.equal(await own.isVisible(), false);
  await toolbar.getByText('@arc.fixture').waitFor();
  await page.waitForTimeout(500);
  assert.equal(await worker.evaluate(async () => Boolean((await chrome.storage.local.get('arcVerifiedSession')).arcVerifiedSession)), false);
  await page.goto(`${steam}/id/without-showcases`);
  await arc.waitFor();
  assert.equal(await page.locator('.profile_leftcol > :first-child').getAttribute('id'), 'arc-stats');
  await page.setViewportSize({ width: 380, height: 700 });
  assert.equal(await arc.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
  await page.goto(`${steam}/profiles/${fixtureId()}`);
  await arc.waitFor();
  assert.equal(await arc.evaluate(node => node.nextElementSibling.nextElementSibling.className), 'profile_private_info');
  await page.goto(`${steam}/profiles/${target}/private-fixture`);
  assert.equal(await arc.count(), 0);
  assert.deepEqual(errors, []);
  assert.ok(responses.some(([path, status]) => path === '/api/vote' && status === 200));
  assert.ok(responses.some(([path, status]) => path === '/api/feedback' && status === 200));
});

const liveTargets = process.env.ARC_TEST_STEAM_URLS?.split(',').map(value => value.trim()) ?? [];
test('unpacked extension on two live public Steam profiles', {
  timeout: 70_000, skip: liveTargets.length !== 2,
}, async t => {
  const { context } = await browser(t);
  await context.route(webApi + '/sponsor', route => route.fulfill({ json: { ad: {
    demo: true, title: 'Arc Stats demo sponsor', description: 'Steam profile preview',
  } } }));
  await context.route(webApi + '/faceit', route => route.fulfill({ json: {
    state: 'ok', name: 'FACEIT preview', level: 5, elo: 1068,
    link: 'https://www.faceit.com/en/players/example',
    metrics: [['Matches', 87], ['Win rate', '54.0%']],
  } }));
  const themes = await Promise.all(liveTargets.map(async (url, index) => {
    const name = ['default', 'game'][index];
    assert.equal(new URL(url).origin, steam);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const arc = page.locator('#arc-stats');
    await arc.waitFor({ timeout: 25_000 });
    const toolbar = page.locator('.persona_name > #arc-profile-tools');
    const inventoryControl = toolbar.getByRole('button', { name: /Inventory/ });
    await inventoryControl.waitFor();
    assert.equal(await toolbar.count(), 1);
    await inventoryControl.focus();
    const liveInventory = toolbar.getByRole('region', { name: 'CS2 inventory details' });
    await liveInventory.waitFor();
    const dialogBox = await liveInventory.boundingBox();
    const rowBox = await page.locator('.persona_name:has(> #arc-profile-tools)').boundingBox();
    assert.ok(dialogBox.y + dialogBox.height > rowBox.y + rowBox.height);
    await page.keyboard.press('Escape');
    await liveInventory.waitFor({ state: 'hidden' });
    await page.locator('.persona_name:has(> #arc-profile-tools)').screenshot({
      path: join(out, `live-${name}-profile-tools.png`), animations: 'disabled',
    });
    const geometry = await arc.evaluate(node => {
      const header = node.querySelector('.profile_customization_header');
      const sponsor = node.nextElementSibling;
      const native = sponsor.nextElementSibling;
      return {
        bg: getComputedStyle(header).backgroundImage, nativeBg: getComputedStyle(native.querySelector('.profile_customization_header')).backgroundImage,
        sponsorBg: getComputedStyle(sponsor.querySelector('.profile_customization_header')).backgroundImage,
        width: node.getBoundingClientRect().width, nativeWidth: native.getBoundingClientRect().width,
        theme: node.closest('.profile_page').className,
      };
    });
    assert.equal(geometry.bg, geometry.nativeBg);
    assert.equal(geometry.sponsorBg, geometry.nativeBg);
    assert.equal(geometry.width, geometry.nativeWidth);
    assert.notEqual(geometry.bg, 'none');
    const crop = await arc.boundingBox();
    const clip = { ...crop, height: crop.height + 70 };
    await page.screenshot({ path: join(out, `live-${name}-before.png`), clip, style: '#arc-stats, #arc-sponsor { display: none !important }' });
    await page.screenshot({ path: join(out, `live-${name}-theme.png`), clip });
    await page.getByRole('tab', { name: 'Reputation' }).click();
    await page.getByText('No reputation feedback yet.').waitFor({ timeout: 10_000 });
    assert.equal(await page.getByRole('button', { name: /Positive reputation,/ }).isEnabled(), false);
    assert.equal(await arc.count(), 1);
    assert.deepEqual(errors.filter(error => /arc-stats|content\.js|background\.js/i.test(error)), []);
    const sponsor = page.getByRole('region', { name: 'Arc Sponsor' });
    const visit = sponsor.getByRole('link', { name: 'Visit Arc Stats' });
    await visit.waitFor();
    const reference = arc.locator('.arc-voting .arc-steam-button');
    const look = await reference.evaluate(buttonLook);
    const visitLook = await visit.evaluate(buttonLook);
    assert.deepEqual(visitLook, look);
    await page.getByRole('tab', { name: 'FACEIT' }).click();
    assert.deepEqual(await arc.getByRole('button', { name: 'All time' }).evaluate(buttonLook), visitLook);
    assert.deepEqual(await arc.getByRole('link', { name: 'View on FACEIT' }).evaluate(buttonLook), visitLook);
    await arc.screenshot({
      path: join(out, 'live-' + name + '-faceit-buttons.png'),
      style: '#arc-stats .arc-voting .arc-steam-button { display: inline-block !important }',
    });
    await sponsor.screenshot({ path: join(out, 'live-' + name + '-sponsor-button.png') });
    const badge = await inventoryControl.evaluate(node => getComputedStyle(node).backgroundImage);
    assert.match(badge, /linear-gradient/);
    return { header: geometry.bg, badge };
  }));
  assert.notEqual(themes[0].header, themes[1].header, 'The native header gradients should differ.');
  assert.notEqual(themes[0].badge, themes[1].badge, 'Arc Stats badge colors should follow the profile theme.');
});

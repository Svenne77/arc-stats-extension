import { isSteamId, steamAvatar, steamProfile, STEAM_ORIGIN } from '../functions/shared.js';

export const profileRoute = /^\/(?:profiles\/(\d{17})|id\/([^/]+))\/?$/;
const scripts = root => [...root.querySelectorAll('script:not([src])')];
const viewerId = /\bg_steamID\s*=\s*['"]?(\d{17})['"]?/;
const profileData = /\bg_rgProfileData\s*=\s*(\{[^\r\n]*\})\s*;/;

function identity(id, name, avatar) {
  return isSteamId(id) ? { id, name: name?.trim() || '', avatar: steamAvatar(avatar), url: steamProfile(id) } : null;
}

export function viewerFromDom(root) {
  const account = root.querySelector('#global_header #account_pulldown, #header #account_pulldown, #global_actions #account_pulldown');
  const avatar = root.querySelector('#global_header a.user_avatar img, #header a.user_avatar img, #global_actions a.user_avatar img');
  for (const script of scripts(root)) {
    const id = viewerId.exec(script.textContent)?.[1];
    if (id) {
      const name = account?.textContent || avatar?.getAttribute('alt') || avatar?.getAttribute('title') || '';
      return identity(id, name, avatar?.getAttribute('src'));
    }
  }
  if (!account) return null;
  const path = avatar?.closest('a')?.getAttribute('href');
  const id = path?.match(/\/profiles\/(\d{17})\/?$/)?.[1];
  return identity(id, account.textContent, avatar?.getAttribute('src'));
}

export function targetFromDom(root, pathname) {
  const route = profileRoute.exec(pathname);
  if (!route || !root.querySelector('.profile_page, .profile_header, .profile_private_info')) return null;
  if (route[1]) return isSteamId(route[1]) ? route[1] : null;
  for (const script of scripts(root)) {
    const match = profileData.exec(script.textContent);
    if (!match) continue;
    try {
      const { steamid, url } = JSON.parse(match[1]);
      if (new URL(url, STEAM_ORIGIN).pathname.replace(/\/$/, '').toLowerCase() === pathname.replace(/\/$/, '').toLowerCase() &&
          isSteamId(steamid)) return steamid;
    } catch {
      continue;
    }
  }
  return null;
}

export async function resolveVanity(pathname, signal) {
  if (!profileRoute.exec(pathname)?.[2]) return null;
  const response = await fetch(`${pathname.replace(/\/$/, '')}/?xml=1`, {
    credentials: 'omit', cache: 'no-store', signal, referrerPolicy: 'no-referrer',
  });
  if (!response.ok || new URL(response.url).origin !== STEAM_ORIGIN) return null;
  const root = new DOMParser().parseFromString(await response.text(), 'text/xml');
  const id = root.querySelector('profile > steamID64')?.textContent;
  return isSteamId(id) ? id : null;
}

export async function liveViewer() {
  try {
    const response = await fetch('/', {
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(6000), referrerPolicy: 'no-referrer',
    });
    if (!response.ok || new URL(response.url).origin !== STEAM_ORIGIN) return {};
    const html = new DOMParser().parseFromString(await response.text(), 'text/html');
    const viewer = viewerFromDom(html);
    if (viewer) return { viewer };
    if (html.querySelector('#global_header a[href*="/login"]') &&
        !html.querySelector('#global_header #account_pulldown')) return { signedOut: true };
    return {};
  } catch {
    return {};
  }
}

export function insertionPoint(root) {
  const left = root.querySelector('.profile_leftcol');
  if (left) {
    const native = left.querySelector(':scope > .profile_customization_area > .profile_customization:not(#arc-stats, #arc-sponsor), :scope > .profile_customization:not(#arc-stats, #arc-sponsor)');
    if (native) return { parent: native.parentElement, before: native };
    const before = [...left.children].find(child => !child.matches('#arc-stats, #arc-sponsor')) ?? null;
    return { parent: left, before };
  }
  const privateInfo = root.querySelector('.profile_private_info');
  if (privateInfo) return { parent: privateInfo.parentElement, before: privateInfo, privateLayout: true };
  return null;
}

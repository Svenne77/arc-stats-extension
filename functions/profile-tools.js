import { db, getAccount, HttpError, readLimit, requireId, stamp, userDoc, validateAccount } from './platform.js';
import { isSupporter } from './membership.js';

export const profileDefaults = Object.freeze({
  showFaceit: true,
  showInventory: true,
  showDiscord: true,
  showArcBadge: true,
  openForTrading: false,
  lookingForTeammates: false,
  discord: '',
});
const maxBookmarks = 200;
const bookmarks = id => userDoc(id).collection('bookmarks');
const settingsFor = user => ({ ...profileDefaults, ...user?.profileSettings, showFaceit: true, showArcBadge: true });

function publicFields(user) {
  const { showFaceit, showInventory, showDiscord, openForTrading, lookingForTeammates, discord } = settingsFor(user);
  return {
    showFaceit, showInventory, openForTrading, lookingForTeammates,
    discord: showDiscord ? discord : '',
    badge: user?.generation ? (isSupporter(user) ? 'premium' : 'member') : null,
    beta: Boolean(user?.generation && user.memberNumber > 0 && user.memberNumber <= 100),
  };
}

export async function profileExtras(id) {
  const user = (await userDoc(id).get()).data();
  return publicFields(user?.deleting ? null : user);
}

export async function profileSettings(viewer) {
  return { settings: settingsFor(await getAccount(viewer)) };
}

export async function saveProfileSettings(viewer, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !Object.hasOwn(profileDefaults, key))) {
    throw new HttpError(400, 'invalid_profile_settings');
  }
  const settings = { ...input };
  // Older extensions may still submit these fields.
  delete settings.showFaceit;
  delete settings.showArcBadge;
  for (const key of Object.keys(settings)) {
    if (key === 'discord') {
      if (typeof settings.discord !== 'string') throw new HttpError(400, 'invalid_discord');
      const handle = settings.discord.trim().replace(/^@/, '').toLowerCase();
      if (handle && (!/^[a-z0-9_.]{2,32}$/.test(handle) || handle.includes('..'))) {
        throw new HttpError(400, 'invalid_discord');
      }
      settings.discord = handle;
    } else if (typeof settings[key] !== 'boolean') {
      throw new HttpError(400, 'invalid_profile_settings');
    }
  }
  return db.runTransaction(async tx => {
    const user = await getAccount(viewer, tx);
    const before = settingsFor(user);
    if (Object.entries(settings).every(([key, value]) => before[key] === value)) {
      return { settings: before, public: publicFields(user) };
    }
    const limit = await readLimit(tx, viewer.id, 'profile', 60_000, 12);
    const next = { ...before, ...settings };
    tx.set(limit.ref, limit.data);
    tx.update(userDoc(viewer.id), { profileSettings: next });
    return { settings: next, public: publicFields({ ...user, profileSettings: next }) };
  });
}

export async function bookmarkStatus(viewer, id) {
  await getAccount(viewer);
  return { saved: (await bookmarks(viewer.id).doc(id).get()).exists };
}

export async function setBookmark(viewer, body) {
  const id = requireId(body.bookmarkTarget ?? body.target);
  if (id === viewer.id) throw new HttpError(400, 'self_bookmark');
  if (typeof body.saved !== 'boolean' || (body.saved && typeof body.name !== 'string')) {
    throw new HttpError(400, 'invalid_bookmark');
  }
  const name = body.saved ? [...body.name.trim()].slice(0, 100).join('') || id : '';
  const ref = bookmarks(viewer.id).doc(id);
  return db.runTransaction(async tx => {
    const [user, previous] = await tx.getAll(userDoc(viewer.id), ref);
    const account = validateAccount(user.data(), viewer);
    if (body.saved === previous.exists) return { saved: body.saved };
    const count = account.bookmarksCount ?? 0;
    if (body.saved && count >= maxBookmarks) throw new HttpError(409, 'bookmark_limit');
    const limit = await readLimit(tx, viewer.id, 'bookmarks', 60_000, 20);
    if (body.saved) tx.create(ref, { name, savedAt: stamp() });
    else tx.delete(ref);
    tx.update(userDoc(viewer.id), { bookmarksCount: Math.max(0, count + (body.saved ? 1 : -1)) });
    tx.set(limit.ref, limit.data);
    return { saved: body.saved };
  });
}

export async function listBookmarks(viewer) {
  await getAccount(viewer);
  const { docs } = await bookmarks(viewer.id).orderBy('savedAt', 'desc').limit(maxBookmarks).get();
  return { items: docs.map(doc => ({ id: doc.id, name: doc.get('name') })) };
}

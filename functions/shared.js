export const STEAM_ORIGIN = 'https://steamcommunity.com';

export function isSteamId(value) {
  return typeof value === 'string' && /^7656\d{13}$/.test(value) &&
    BigInt(value) > 76561197960265728n && BigInt(value) <= 76561202255233023n;
}

export const steamProfile = id => `${STEAM_ORIGIN}/profiles/${id}`;

export const FACEIT_ELO_THRESHOLDS = [100, 501, 751, 901, 1051, 1201, 1351, 1531, 1751, 2001];

export const faceitRecentStart = (now = Date.now()) => new Date(now).setUTCHours(0, 0, 0, 0) - 13 * 86_400_000;

export const REASONS = {
  positive: {
    teamplayer: 'Great teamplayer',
    communication: 'Good communication',
    friendly: 'Friendly',
    sportsmanship: 'Good sportsmanship',
    helpful: 'Helpful teammate',
    leadership: 'Strong leadership',
    reliable: 'Reliable player',
    calm: 'Calm under pressure',
    gameSense: 'Good game sense',
    attitude: 'Positive attitude',
    playAgain: 'Would play with again',
  },
  negative: {
    toxic: 'Toxic behavior',
    noMic: 'No microphone',
    poorCommunication: 'Poor communication',
    poorTeamwork: 'Poor teamwork',
    griefing: 'Griefing',
    leaving: 'AFK / Leaving',
    unsportsmanlike: 'Unsportsmanlike behavior',
    complaining: 'Excessive complaining',
    disruptive: 'Disruptive behavior',
    uncooperative: 'Refuses to cooperate',
    negativeAttitude: 'Negative attitude',
    avoid: 'Would avoid playing with again',
  },
};

export const isVoteType = type => type === 'positive' || type === 'negative';

export function validReasons(type, reasons) {
  return isVoteType(type) && Array.isArray(reasons) && reasons.length > 0 &&
    reasons.length <= 3 && new Set(reasons).size === reasons.length &&
    reasons.every(reason => typeof reason === 'string' && Object.hasOwn(REASONS[type], reason));
}

export function emptySummary(targetId) {
  return { targetId, positive: 0, negative: 0, total: 0, positiveReasons: {}, negativeReasons: {} };
}

export function applyVote(targetId, summary, before, after) {
  const next = {
    ...emptySummary(targetId),
    ...summary,
    positiveReasons: { ...summary?.positiveReasons },
    negativeReasons: { ...summary?.negativeReasons },
  };
  for (const [vote, adjustment] of [[before, -1], [after, 1]]) {
    if (!vote) continue;
    next[vote.type] += adjustment;
    const counts = next[`${vote.type}Reasons`];
    for (const reason of vote.reasons) {
      const count = (counts[reason] ?? 0) + adjustment;
      if (count < 0) throw new Error('Invalid stored reputation reason count');
      if (count === 0) delete counts[reason];
      else counts[reason] = count;
    }
  }
  if (next.positive < 0 || next.negative < 0) throw new Error('Invalid stored reputation total');
  next.total = next.positive + next.negative;
  return next;
}

export function safeHttps(value, hosts) {
  if (typeof value !== 'string' || value.length > 1000) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        (!hosts || hosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`)))) return url.href;
  } catch {
    return null;
  }
  return null;
}

export const steamAvatar = url => safeHttps(url, ['steamstatic.com', 'steamusercontent.com']);

// Records live in a public GitHub repository. A small relay accepts finished
// laps, and a GitHub Action re-drives each one before it is ranked.
export const COURSE_ID = 'kaist-splits-v8';
export const GAME = 'kaistcart2';
export const REPLAY_VERSION = 4;
export const RELAY_ORIGIN = 'https://kaistcart-relay.changgeonkang.workers.dev';
export const BOARD_FALLBACK = 'https://raw.githubusercontent.com/ChanggeonKang/kaistcart-records/main/boards/' + GAME + '.json';

export function recordDevice(nav = globalThis.navigator) {
  const ua = nav?.userAgent || '';
  if (nav?.userAgentData?.mobile || nav?.userAgentData?.platform === 'Android'
    || /\b(?:Android|iPhone|iPad|iPod|Mobile)\b/i.test(ua)) return 'mobile';
  // iPadOS can request desktop Safari pages with a Mac user agent.
  const mac = nav?.platform === 'MacIntel' || ua.includes('Macintosh');
  return mac && nav.maxTouchPoints > 1 ? 'mobile' : 'desktop';
}

// Everyone's best cumulative time at each checkpoint, without the driver's own.
export function standingsAgainst(gates, name) {
  const own = String(name).toLowerCase();
  return (gates || []).map(gate => {
    const others = gate.filter(entry => entry[0].toLowerCase() !== own);
    return {top: others.slice(0, 10).map(([n, timeMs]) => ({name: n, timeMs})), timesMs: others.map(entry => entry[1])};
  });
}

// Laps waiting for verification rank straight away, marked as pending. One
// that beats the driver's own verified time stands in for it meanwhile.
export function withPending(entries, pending) {
  const best = new Map(), key = entry => entry.name.toLowerCase();
  const all = [...entries, ...pending.map(({name, timeMs, device, verification = 'pending'}) => ({name, timeMs, device, verification}))];
  for (const entry of all.sort((a, b) => a.timeMs - b.timeMs)) if (!best.has(key(entry))) best.set(key(entry), entry);
  return [...best.values()].slice(0, 30).map((entry, i) => ({...entry, rank: i + 1}));
}

async function encode(value) {
  let bytes = new TextEncoder().encode(JSON.stringify(value));
  if (globalThis.CompressionStream) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

export function createRecordsClient(origin = RELAY_ORIGIN, fetcher = (...args) => fetch(...args), fallback = BOARD_FALLBACK) {
  async function request(url, body) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetcher(url, {
        method: body ? 'POST' : 'GET', credentials: 'omit', signal: controller.signal,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      let data;
      try { data = await response.json(); } catch { throw new Error('The records server returned an invalid response. Please try again shortly.'); }
      if (!response.ok) {
        const error = new Error(data.error?.message || 'Could not connect to the records server.');
        error.retryable = response.status >= 500 || [408, 425, 429].includes(response.status);
        throw error;
      }
      return data;
    } catch (error) {
      if (error.name === 'AbortError' || error instanceof TypeError) throw new Error('Could not connect to the records server. Check your connection and try again.');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  const mine = new Map(); // laps from this page; newer than the relay's briefly cached lists
  async function board() {
    // The leaderboard stays readable from GitHub even when the relay is down.
    try { return await request(origin + '/board/' + GAME); }
    catch (error) { try { return await request(fallback); } catch { throw error; } }
  }
  return {
    list: async against => {
      const raw = await board();
      const waiting = new Map([...(raw.pending || []).map(lap => [lap.runId, lap]), ...mine]);
      const data = {...raw, entries: withPending(raw.entries, [...waiting.values()].filter(Boolean))};
      return against ? {...data, checkpointStandings: standingsAgainst(data.gates, against)} : data;
    },
    start: async name => {
      const device = recordDevice();
      const [session, data] = await Promise.all([request(origin + '/start', {game: GAME}), board()]);
      return {...session, name, device, leader: data.leader,
        ...(device === 'desktop' ? {checkpointStandings: standingsAgainst(data.gates, name)} : {})};
    },
    submit: async (session, inputs, states, timeMs) => {
      const data = await request(origin + '/submit', {token: session.token, name: session.name, device: session.device, timeMs,
      payload: await encode({course: COURSE_ID, replayVersion: REPLAY_VERSION, name: session.name, device: session.device, inputs, states})});
      mine.set(session.runId, {runId: session.runId, name: session.name, device: session.device, timeMs});
      return data;
    },
    result: async session => {
      const data = await request(origin + '/result/' + session.runId);
      if (data.status === 'finished') mine.set(session.runId, {...data.run, verification: 'replay'});
      if (data.status === 'invalid') mine.set(session.runId, null);
      return data;
    },
  };
}

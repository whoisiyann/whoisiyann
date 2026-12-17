#!/usr/bin/env node
// profile/fetch.mjs
// Reads the contribution calendar, all-time contribution stats, language
// breakdown and commit/PR/issue totals for config.username from the GitHub
// GraphQL API (needs GITHUB_TOKEN) and saves it to profile/data/github.json.
// Without a token it prints a note and exits 0 so render.mjs can fall back to
// sample data.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.join(HERE, 'config.json');
const DATA_DIR = path.join(HERE, 'data');
const DATA_FILE = path.join(DATA_DIR, 'github.json');

const token = (process.env.GITHUB_TOKEN || '').trim();
if (!token) {
  console.log('fetch: GITHUB_TOKEN is not set — skipping fetch. render.mjs will use sample data.');
  process.exit(0);
}

const config = JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8'));
const username = String(config.username || '').trim();
if (!username) {
  console.error('fetch: config.username is empty.');
  process.exit(1);
}

const QUERY_CURRENT = `
  query ContributionCalendar($login: String!) {
    user(login: $login) {
      createdAt
      contributionsCollection {
        totalCommitContributions
        totalPullRequestContributions
        totalIssueContributions
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
              weekday
            }
          }
        }
      }
    }
  }
`;

const QUERY_YEAR = `
  query ContributionYear($login: String!, $from: DateTime!, $to: DateTime!) {
    user(login: $login) {
      contributionsCollection(from: $from, to: $to) {
        totalCommitContributions
        totalPullRequestContributions
        totalIssueContributions
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
              weekday
            }
          }
        }
      }
    }
  }
`;

const QUERY_LANGUAGES = `
  query TopLanguages($login: String!) {
    user(login: $login) {
      repositories(ownerAffiliations: OWNER, isFork: false, first: 100) {
        nodes {
          languages(first: 100, orderBy: { field: SIZE, direction: DESC }) {
            edges {
              size
              node {
                name
                color
              }
            }
          }
        }
      }
    }
  }
`;

async function graphql(query, variables, label) {
  let response;
  try {
    response = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': `${username}-profile-cards`,
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    console.error(`fetch: GitHub GraphQL request failed (${label}): ${error.message}`);
    process.exit(1);
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    console.error(`fetch: GitHub GraphQL returned HTTP ${response.status} (${label}). ${body.slice(0, 300)}`);
    process.exit(1);
  }

  const payload = await response.json();
  if (Array.isArray(payload.errors) && payload.errors.length) {
    console.error(`fetch: GitHub GraphQL error (${label}): ${payload.errors.map((e) => e.message).join('; ')}`);
    process.exit(1);
  }
  return payload?.data || {};
}

function mapWeeks(calendar) {
  return (calendar?.weeks || []).map((week) => ({
    days: (week.contributionDays || []).map((day) => ({
      date: day.date,
      count: Number(day.contributionCount) || 0,
      weekday: Number(day.weekday) || 0,
    })),
  }));
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayTime = (iso) => Date.parse(`${iso}T00:00:00Z`);

// Current streak: consecutive contribution days ending today (or yesterday if
// today has no contributions yet). Longest streak: longest run over all days.
function computeStreaks(dayMap, todayIso) {
  const days = [...dayMap.values()]
    .filter((d) => d.date <= todayIso)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  let best = { length: 0, start: null, end: null };
  let runStart = -1;
  for (let i = 0; i < days.length; i++) {
    const cur = days[i];
    const prev = i > 0 ? days[i - 1] : null;
    const consecutive = prev && dayTime(cur.date) - dayTime(prev.date) === DAY_MS;
    if (cur.count > 0) {
      if (runStart < 0 || !consecutive) runStart = i;
      const length = i - runStart + 1;
      if (length >= best.length) {
        best = { length, start: days[runStart].date, end: cur.date };
      }
    } else {
      runStart = -1;
    }
  }

  let idx = days.findIndex((d) => d.date === todayIso);
  if (idx < 0) idx = days.length - 1;
  if (idx >= 0 && days[idx].count <= 0) {
    const isToday = days[idx].date === todayIso;
    if (isToday && idx > 0 && days[idx - 1].count > 0 && dayTime(days[idx].date) - dayTime(days[idx - 1].date) === DAY_MS) {
      idx -= 1;
    } else {
      idx = -1;
    }
  }
  let current = { length: 0, start: null, end: null };
  if (idx >= 0) {
    let startIdx = idx;
    while (
      startIdx > 0 &&
      days[startIdx - 1].count > 0 &&
      dayTime(days[startIdx].date) - dayTime(days[startIdx - 1].date) === DAY_MS
    ) {
      startIdx -= 1;
    }
    current = { length: idx - startIdx + 1, start: days[startIdx].date, end: days[idx].date };
  }

  return { current, longest: best };
}

// --- current contribution calendar (trailing year) + account metadata ---
const currentData = await graphql(QUERY_CURRENT, { login: username }, 'current calendar');
const user = currentData.user;
if (!user) {
  console.error(`fetch: user "${username}" was not found.`);
  process.exit(1);
}
const calendar = user.contributionsCollection?.contributionCalendar;
if (!calendar || !Array.isArray(calendar.weeks) || calendar.weeks.length === 0) {
  console.error(`fetch: no contribution calendar returned for "${username}".`);
  process.exit(1);
}

// Keep only what the cards need, in a stable shape, so the file (and the
// rendered cards) only change when the calendar actually changes.
const weeks = mapWeeks(calendar);
const total = weeks.reduce(
  (sum, week) => sum + week.days.reduce((weekSum, day) => weekSum + day.count, 0),
  0,
);
const totalContributions = Number.isFinite(Number(calendar.totalContributions))
  ? Number(calendar.totalContributions)
  : total;

// --- all-time stats: query contributionsCollection year by year ---
const todayIso = new Date().toISOString().slice(0, 10);
const createdYear = Number(String(user.createdAt || '').slice(0, 4)) || new Date().getUTCFullYear();
const currentYear = new Date().getUTCFullYear();
const allDays = new Map();
let commits = 0;
let prs = 0;
let issues = 0;

for (let year = createdYear; year <= currentYear; year++) {
  const from = `${year}-01-01T00:00:00Z`;
  const to = `${year}-12-31T23:59:59Z`;
  const yearData = await graphql(QUERY_YEAR, { login: username, from, to }, `year ${year}`);
  const collection = yearData.user?.contributionsCollection;
  if (!collection) continue;
  commits += Number(collection.totalCommitContributions) || 0;
  prs += Number(collection.totalPullRequestContributions) || 0;
  issues += Number(collection.totalIssueContributions) || 0;
  for (const week of collection.contributionCalendar?.weeks || []) {
    for (const day of week.contributionDays || []) {
      if (!day?.date || day.date > todayIso) continue;
      allDays.set(day.date, { date: day.date, count: Number(day.contributionCount) || 0 });
    }
  }
}

const allTimeContributions = [...allDays.values()].reduce((sum, day) => sum + day.count, 0);
const streaks = computeStreaks(allDays, todayIso);

// --- top languages: owned, non-fork repositories, aggregated by bytes ---
const langData = await graphql(QUERY_LANGUAGES, { login: username }, 'top languages');
const repoNodes = langData.user?.repositories?.nodes || [];
const sizes = new Map();
const colors = new Map();
for (const repo of repoNodes) {
  for (const edge of repo?.languages?.edges || []) {
    const name = edge?.node?.name;
    if (!name) continue;
    const size = Number(edge.size) || 0;
    if (size <= 0) continue;
    sizes.set(name, (sizes.get(name) || 0) + size);
    if (!colors.has(name) && edge.node.color) colors.set(name, edge.node.color);
  }
}
const totalBytes = [...sizes.values()].reduce((sum, size) => sum + size, 0);
const languages = [...sizes.entries()]
  .sort((a, b) => b[1] - a[1])
  .slice(0, 9)
  .map(([name, size]) => ({
    name,
    color: colors.get(name) || '#8B8B8B',
    percent: totalBytes > 0 ? Math.round((size / totalBytes) * 1000) / 10 : 0,
  }));

const stats = {
  commits,
  prs,
  issues,
  allTimeContributions,
  currentStreak: streaks.current,
  longestStreak: streaks.longest,
};

// One week per line keeps diffs readable.
const meta = JSON.stringify(
  {
    source: 'github-graphql',
    username,
    totalContributions,
    stats,
    languages,
  },
  null,
  2,
);
const body = meta.replace(
  /\n}$/,
  [
    ',',
    '  "weeks": [',
    weeks.map((week) => `    ${JSON.stringify(week)}`).join(',\n'),
    '  ]',
    '}',
    '',
  ].join('\n'),
);

await fs.mkdir(DATA_DIR, { recursive: true });
await fs.writeFile(DATA_FILE, body, 'utf8');
console.log(
  `fetch: saved ${totalContributions} contributions across ${weeks.length} weeks, ${allTimeContributions} all-time, ${languages.length} languages to profile/data/github.json`,
);
